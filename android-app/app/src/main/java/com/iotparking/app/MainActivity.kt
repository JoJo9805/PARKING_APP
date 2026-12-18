package com.iotparking.app

import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.core.os.LocaleListCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.lifecycleScope
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import com.iotparking.app.core.data.datasource.PreferencesDataStore
import com.iotparking.app.core.data.repository.CloudFunctionRepository
import com.iotparking.app.core.designsystem.theme.ParkingAppTheme
import com.iotparking.app.core.i18n.LocalAppLocale
import com.iotparking.app.core.i18n.trLocale
import com.iotparking.app.core.notification.ConfirmExitWorker
import com.iotparking.app.core.notification.OngoingSessionNotifier
import com.iotparking.app.core.security.BiometricAuthHelper
import com.iotparking.app.core.security.LocalBiometricEnabled
import com.iotparking.app.navigation.AppNavHost
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : AppCompatActivity() {

    @Inject
    lateinit var preferencesDataStore: PreferencesDataStore

    @Inject
    lateinit var cloudFunctionRepository: CloudFunctionRepository

    @Inject
    lateinit var ongoingSessionNotifier: OngoingSessionNotifier

    private val pendingSessionId = MutableStateFlow<String?>(null)
    private var pendingBiometricExitSessionId: String? = null

    private fun handleNavigationIntent(intent: Intent?) {
        if (intent?.getStringExtra("navigate_to") == "active_session") {
            val sessionId = intent.getStringExtra("session_id")?.takeIf { it.isNotBlank() }
            if (sessionId != null) {
                pendingSessionId.value = sessionId
            }
        }
        val bioSessionId = intent?.getStringExtra("biometric_confirm_exit_session_id")
            ?.takeIf { it.isNotBlank() }
        if (bioSessionId != null) {
            intent.removeExtra("biometric_confirm_exit_session_id")
            pendingBiometricExitSessionId = bioSessionId
        }
    }

    private fun enqueueConfirmExit(sessionId: String) {
        val inputData = Data.Builder()
            .putString(ConfirmExitWorker.KEY_SESSION_ID, sessionId)
            .build()
        val request = OneTimeWorkRequestBuilder<ConfirmExitWorker>()
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .setInputData(inputData)
            .build()
        WorkManager.getInstance(this).enqueueUniqueWork(
            "confirm_exit_$sessionId",
            ExistingWorkPolicy.REPLACE,
            request
        )
        lifecycleScope.launch {
            val locale = preferencesDataStore.locale.first()
            Toast.makeText(
                this@MainActivity,
                trLocale(locale, "Đã xác thực — đang gửi lệnh mở Cổng RA...", "Verified — sending exit gate command..."),
                Toast.LENGTH_SHORT
            ).show()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        handleNavigationIntent(intent)

        // Đồng bộ thời gian & ngôn ngữ với cấu hình đã lưu khi khởi động app
        lifecycleScope.launch {
            val savedLocale = preferencesDataStore.locale.first()
            if (AppCompatDelegate.getApplicationLocales().toLanguageTags() != savedLocale) {
                withContext(Dispatchers.Main) {
                    AppCompatDelegate.setApplicationLocales(LocaleListCompat.forLanguageTags(savedLocale))
                }
            }
            cloudFunctionRepository.syncServerTime()
        }

        // Đối soát Ongoing notification chống kẹt
        lifecycleScope.launch {
            ongoingSessionNotifier.reconcile()
        }

        setContent {
            val themeMode by preferencesDataStore.themeMode.collectAsState(initial = "SYSTEM")
            val appLocale by preferencesDataStore.locale.collectAsState(initial = "vi")
            val biometricEnabled by preferencesDataStore.biometricEnabled.collectAsState(initial = true)
            val pendingTargetSessionId by pendingSessionId.collectAsState()
            val isDarkTheme = when (themeMode) {
                "DARK" -> true
                "LIGHT" -> false
                else -> isSystemInDarkTheme()
            }

            CompositionLocalProvider(
                LocalBiometricEnabled provides biometricEnabled,
                LocalAppLocale provides appLocale
            ) {
                ParkingAppTheme(darkTheme = isDarkTheme) {
                    Surface(
                        modifier = Modifier.fillMaxSize(),
                        color = MaterialTheme.colorScheme.background
                    ) {
                        AppNavHost(
                            pendingSessionId = pendingTargetSessionId,
                            onPendingSessionConsumed = { pendingSessionId.value = null }
                        )
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleNavigationIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        val bioExitSessionId = pendingBiometricExitSessionId
        if (bioExitSessionId != null) {
            pendingBiometricExitSessionId = null
            window.decorView.post {
                lifecycleScope.launch {
                    val locale = preferencesDataStore.locale.first()
                    BiometricAuthHelper.authenticate(
                        context = this@MainActivity,
                        title = trLocale(locale, "Xác nhận mở Cổng RA", "Confirm Exit Gate"),
                        subtitle = trLocale(
                            locale,
                            "Quét vân tay hoặc khuôn mặt để gửi lệnh mở barie",
                            "Verify fingerprint or face to open the exit barrier"
                        ),
                        onSuccess = { enqueueConfirmExit(bioExitSessionId) },
                        onError = { msg ->
                            Toast.makeText(this@MainActivity, msg, Toast.LENGTH_LONG).show()
                        }
                    )
                }
            }
        }
        // Đồng bộ lại server time khi quay lại foreground
        lifecycleScope.launch {
            cloudFunctionRepository.syncServerTime()
            ongoingSessionNotifier.reconcile()
        }
    }
}

