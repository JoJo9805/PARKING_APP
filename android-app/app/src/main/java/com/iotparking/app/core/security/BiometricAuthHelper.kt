package com.iotparking.app.core.security

import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.compose.runtime.compositionLocalOf
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity

/**
 * Trạng thái bật/tắt bảo mật sinh trắc học hiện hành trong Compose tree.
 */
val LocalBiometricEnabled = compositionLocalOf { true }

/**
 * Tiện ích xác thực sinh trắc học (Vân tay / Khuôn mặt / PIN-Hình vẽ thiết bị)
 * dùng cho các thao tác nhạy cảm: mở Cổng RA từ xa, đặt cọc giữ chỗ, quản lý thẻ.
 */
object BiometricAuthHelper {

    private tailrec fun Context.findFragmentActivity(): FragmentActivity? = when (this) {
        is FragmentActivity -> this
        is ContextWrapper -> baseContext.findFragmentActivity()
        else -> null
    }

    fun canAuthenticate(context: Context): Int {
        val manager = BiometricManager.from(context)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            manager.canAuthenticate(BIOMETRIC_STRONG or BIOMETRIC_WEAK or DEVICE_CREDENTIAL)
        } else {
            manager.canAuthenticate(BIOMETRIC_WEAK)
        }
    }

    fun authenticate(
        context: Context,
        title: String,
        subtitle: String,
        onSuccess: () -> Unit,
        onError: (String) -> Unit,
        onCancel: () -> Unit = {}
    ) {
        val activity = context.findFragmentActivity()
        if (activity == null) {
            onError("Không thể mở hộp thoại xác thực sinh trắc học.")
            return
        }

        if (canAuthenticate(activity) != BiometricManager.BIOMETRIC_SUCCESS) {
            onError(
                "Thiết bị chưa cài đặt vân tay, khuôn mặt hoặc khóa màn hình. " +
                    "Vui lòng thiết lập trong Cài đặt máy hoặc tắt 'Bảo mật sinh trắc học' trong ứng dụng."
            )
            return
        }

        val promptBuilder = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setSubtitle(subtitle)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            promptBuilder.setAllowedAuthenticators(
                BIOMETRIC_STRONG or BIOMETRIC_WEAK or DEVICE_CREDENTIAL
            )
        } else {
            promptBuilder
                .setAllowedAuthenticators(BIOMETRIC_WEAK)
                .setNegativeButtonText("Hủy")
        }

        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                super.onAuthenticationSucceeded(result)
                onSuccess()
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                super.onAuthenticationError(errorCode, errString)
                when (errorCode) {
                    BiometricPrompt.ERROR_USER_CANCELED,
                    BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                    BiometricPrompt.ERROR_CANCELED -> onCancel()
                    else -> onError(errString.toString())
                }
            }
        }

        BiometricPrompt(
            activity,
            ContextCompat.getMainExecutor(activity),
            callback
        ).authenticate(promptBuilder.build())
    }

    fun authenticateOrRun(
        context: Context,
        enabled: Boolean,
        title: String,
        subtitle: String,
        onSuccess: () -> Unit,
        onError: (String) -> Unit,
        onCancel: () -> Unit = {}
    ) {
        if (!enabled) {
            onSuccess()
            return
        }
        authenticate(
            context = context,
            title = title,
            subtitle = subtitle,
            onSuccess = onSuccess,
            onError = onError,
            onCancel = onCancel
        )
    }
}
