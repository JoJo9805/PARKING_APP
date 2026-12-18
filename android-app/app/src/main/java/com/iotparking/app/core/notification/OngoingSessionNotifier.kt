package com.iotparking.app.core.notification

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.content.getSystemService
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import com.google.firebase.auth.FirebaseAuth
import com.iotparking.app.MainActivity
import com.iotparking.app.R
import com.iotparking.app.core.data.datasource.PreferencesDataStore
import com.iotparking.app.core.data.repository.ParkingApiClient
import com.iotparking.app.core.data.repository.booleanValue
import com.iotparking.app.core.data.repository.intValue
import com.iotparking.app.core.data.repository.longValue
import com.iotparking.app.core.data.repository.nullableLong
import com.iotparking.app.core.data.repository.stringValue
import com.iotparking.app.core.data.repository.urlPathSegment
import com.iotparking.app.core.domain.FeeCalculator
import com.iotparking.app.core.domain.TimeOffsetProvider
import com.iotparking.app.core.i18n.trLocale
import com.iotparking.app.widget.ParkingWidgetStateHelper
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.text.NumberFormat
import java.util.Locale
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Quản lý thông báo phiên đỗ xe đang hoạt động với Chronometer đếm thời gian
 * và đồng bộ trạng thái ra Home Screen Widget (Glance).
 */
@Singleton
class OngoingSessionNotifier @Inject constructor(
    @ApplicationContext private val context: Context,
    private val dataStore: DataStore<Preferences>,
    private val api: ParkingApiClient,
    private val auth: FirebaseAuth,
    private val timeOffsetProvider: TimeOffsetProvider
) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val manager: NotificationManager? = context.getSystemService()
    private val syncMutex = Mutex()
    private var showJob: Job? = null
    private var exitCountdownJob: Job? = null
    private var currentActiveSessionId: String? = null
    private val closedSessionIds = mutableSetOf<String>()

    companion object {
        const val NOTIFICATION_ID = 9001
        const val EXIT_WAITING_NOTIFICATION_ID = 9002
        private const val EXIT_WAITING_TIMEOUT_MS = 5 * 60 * 1000L
        val KEY_DISMISSED_SESSION = stringPreferencesKey("dismissed_ongoing_session_id")
        val KEY_LAST_EXIT_WAITING_ALERT = stringPreferencesKey("last_exit_waiting_alert_key")
    }

    fun isWaitingAtExitGate(
        waitingFlag: Boolean,
        waitingAtMs: Long?,
        serverNowMs: Long
    ): Boolean {
        if (!waitingFlag) return false
        val at = waitingAtMs ?: return true
        return (serverNowMs - at) <= EXIT_WAITING_TIMEOUT_MS
    }

    private fun formatDuration(elapsedMs: Long, locale: String = "vi"): String {
        val totalMinutes = (elapsedMs / 60_000L).coerceAtLeast(0L)
        return when {
            totalMinutes < 1L -> trLocale(locale, "< 1 phút", "< 1 min")
            totalMinutes < 60L -> trLocale(locale, "$totalMinutes phút", "$totalMinutes min")
            else -> trLocale(locale, "${totalMinutes / 60L}g ${totalMinutes % 60L}p", "${totalMinutes / 60L}h ${totalMinutes % 60L}m")
        }
    }

    private suspend fun currentLocale(): String =
        dataStore.data.map { it[PreferencesDataStore.KEY_LOCALE] ?: "vi" }.first()

    private fun formatVnd(amount: Long): String {
        val nf = NumberFormat.getNumberInstance(Locale("vi", "VN"))
        return "${nf.format(amount)}đ"
    }

    private fun formatCountdown(remainingSec: Long): String {
        val safeSec = remainingSec.coerceAtLeast(0L)
        return String.format(Locale.US, "%02d:%02d", safeSec / 60L, safeSec % 60L)
    }

    fun stopExitCountdown() {
        exitCountdownJob?.cancel()
        exitCountdownJob = null
    }

    fun markSessionClosed(sessionId: String?) {
        if (!sessionId.isNullOrBlank()) {
            synchronized(closedSessionIds) {
                closedSessionIds.add(sessionId)
            }
        }
        showJob?.cancel()
        showJob = null
        stopExitCountdown()
    }

    private suspend fun isBiometricEnabled(): Boolean =
        dataStore.data.map { it[PreferencesDataStore.KEY_BIOMETRIC_ENABLED] ?: true }.first()

    private fun buildConfirmExitPendingIntent(
        requestCode: Int,
        sessionId: String,
        biometricEnabled: Boolean,
        source: String
    ): PendingIntent {
        return if (biometricEnabled) {
            val intent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                data = Uri.parse("iotparking://$source/biometric_exit/$sessionId")
                putExtra("navigate_to", "active_session")
                putExtra("session_id", sessionId)
                putExtra("biometric_confirm_exit_session_id", sessionId)
            }
            PendingIntent.getActivity(
                context,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        } else {
            val intent = Intent(context, ActionReceiver::class.java).apply {
                action = ActionReceiver.ACTION_CONFIRM_EXIT
                data = Uri.parse("iotparking://$source/confirm_exit/$sessionId")
                putExtra(ActionReceiver.EXTRA_SESSION_ID, sessionId)
            }
            PendingIntent.getBroadcast(
                context,
                requestCode,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
    }

    private fun startExitCountdownLoop(
        sessionId: String,
        lotName: String,
        plateDisplay: String,
        exitRequestExpiresAt: Long
    ) {
        stopExitCountdown()
        exitCountdownJob = scope.launch {
            while (isActive) {
                delay(5_000L)
                var expired = false
                syncMutex.withLock {
                    val isClosed = synchronized(closedSessionIds) { sessionId in closedSessionIds }
                    if (!isActive || currentActiveSessionId != sessionId || isClosed) {
                        return@launch
                    }
                    val remSec = ((exitRequestExpiresAt - timeOffsetProvider.serverNow()) / 1000L)
                        .coerceAtLeast(0L)
                    if (remSec <= 0L) {
                        expired = true
                    } else {
                        val bioEnabled = isBiometricEnabled()
                        val locale = currentLocale()
                        runCatching {
                            ParkingWidgetStateHelper.updateState(
                                context = context,
                                mode = "EXIT_REQUESTED",
                                lotName = lotName,
                                slotCode = plateDisplay,
                                timeInfo = trLocale(
                                    locale,
                                    "Còn ${formatCountdown(remSec)} • Lái xe ra Cổng RA",
                                    "${formatCountdown(remSec)} left • Drive to Exit Gate"
                                ),
                                sessionId = sessionId,
                                biometricEnabled = bioEnabled,
                                locale = locale
                            )
                        }
                    }
                }
                if (expired) {
                    reconcile()
                    break
                }
            }
        }
    }

    /**
     * Hiển thị thông báo ongoing với 3 trạng thái: chờ ở Cổng RA, đếm ngược lệnh ra 5 phút, hoặc đang đỗ bình thường.
     */
    fun show(
        sessionId: String,
        lotName: String,
        slotCode: String,
        entryTimeMillis: Long,
        estimatedFee: Long? = null,
        isWaitingAtExitGate: Boolean = false,
        waitingAtExitGateAt: Long? = null,
        exitRequestExpiresAt: Long? = null
    ) {
        val alreadyClosed = synchronized(closedSessionIds) { sessionId in closedSessionIds }
        if (alreadyClosed) return

        showJob?.cancel()
        showJob = scope.launch {
            syncMutex.withLock {
                val closedNow = synchronized(closedSessionIds) { sessionId in closedSessionIds }
                if (closedNow) return@withLock
                currentActiveSessionId = sessionId
                syncActiveSessionDisplay(
                    sessionId = sessionId,
                    lotName = lotName,
                    plateDisplay = slotCode,
                    entryTimeMillis = entryTimeMillis,
                    estimatedFee = estimatedFee,
                    isWaitingAtExitGate = isWaitingAtExitGate,
                    waitingAtExitGateAt = waitingAtExitGateAt,
                    exitRequestExpiresAt = exitRequestExpiresAt
                )
            }
        }
    }

    private suspend fun syncActiveSessionDisplay(
        sessionId: String,
        lotName: String,
        plateDisplay: String,
        entryTimeMillis: Long,
        estimatedFee: Long?,
        isWaitingAtExitGate: Boolean,
        waitingAtExitGateAt: Long?,
        exitRequestExpiresAt: Long?
    ) {
        val serverNow = timeOffsetProvider.serverNow()
        val elapsedMs = (serverNow - entryTimeMillis).coerceAtLeast(0L)
        val locale = currentLocale()
        val durationText = formatDuration(elapsedMs, locale)
        val feeText = estimatedFee?.let { formatVnd(it) }
        val activeExitExpiresAt = exitRequestExpiresAt?.takeIf { it > serverNow }
        val biometricEnabled = isBiometricEnabled()

        val titleOverride: String?
        val contentText: String
        val countDown: Boolean
        val whenMillis: Long
        val actionLabel: String
        val actionBroadcast: String

        when {
            isWaitingAtExitGate -> {
                stopExitCountdown()
                runCatching {
                    ParkingWidgetStateHelper.updateState(
                        context = context,
                        mode = "EXIT_WAITING",
                        lotName = lotName,
                        slotCode = plateDisplay,
                        timeInfo = trLocale(locale, "Chưa có lệnh ra • Bấm Mở cổng", "No exit command • Tap Open gate"),
                        sessionId = sessionId,
                        biometricEnabled = biometricEnabled,
                        locale = locale
                    )
                }
                showExitWaitingAlertIfNeeded(
                    sessionId = sessionId,
                    lotName = lotName,
                    plateDisplay = plateDisplay,
                    waitingAtExitGateAt = waitingAtExitGateAt,
                    biometricEnabled = biometricEnabled
                )
                titleOverride = trLocale(locale, "Xe đang chờ tại Cổng RA", "Vehicle Waiting at Exit Gate")
                contentText = trLocale(
                    locale,
                    "Biển số $plateDisplay tại $lotName chưa có lệnh ra • Chạm để xác nhận mở barie",
                    "Plate $plateDisplay at $lotName has no exit command • Tap to open barrier"
                )
                countDown = false
                whenMillis = System.currentTimeMillis() - elapsedMs
                actionLabel = trLocale(locale, "Mở Cổng RA ngay", "Open Exit Gate")
                actionBroadcast = ActionReceiver.ACTION_CONFIRM_EXIT
            }
            activeExitExpiresAt != null -> {
                cancelExitWaitingAlert()
                val remMs = (activeExitExpiresAt - serverNow).coerceAtLeast(0L)
                val localExpiresAt = System.currentTimeMillis() + remMs
                val remSec = (remMs / 1000L).coerceAtLeast(0L)
                runCatching {
                    ParkingWidgetStateHelper.updateState(
                        context = context,
                        mode = "EXIT_REQUESTED",
                        lotName = lotName,
                        slotCode = plateDisplay,
                        timeInfo = trLocale(
                            locale,
                            "Còn ${formatCountdown(remSec)} • Lái xe ra Cổng RA",
                            "${formatCountdown(remSec)} left • Drive to Exit Gate"
                        ),
                        sessionId = sessionId,
                        biometricEnabled = biometricEnabled,
                        locale = locale
                    )
                }
                startExitCountdownLoop(
                    sessionId = sessionId,
                    lotName = lotName,
                    plateDisplay = plateDisplay,
                    exitRequestExpiresAt = activeExitExpiresAt
                )
                titleOverride = trLocale(locale, "Lệnh ra cổng • $lotName", "Exit Active • $lotName")
                contentText = trLocale(
                    locale,
                    "Biển số $plateDisplay • Lái xe ra Cổng RA để tự động mở barie",
                    "Plate $plateDisplay • Drive to the Exit Gate for automatic barrier"
                )
                countDown = true
                whenMillis = localExpiresAt
                actionLabel = trLocale(locale, "Hủy lệnh ra", "Cancel exit")
                actionBroadcast = ActionReceiver.ACTION_CANCEL_EXIT
            }
            else -> {
                cancelExitWaitingAlert()
                stopExitCountdown()
                val widgetTimeInfo = if (feeText != null) {
                    trLocale(locale, "Thời gian: $durationText • $feeText", "Time: $durationText • $feeText")
                } else {
                    trLocale(locale, "Thời gian: $durationText", "Time: $durationText")
                }
                runCatching {
                    ParkingWidgetStateHelper.updateState(
                        context = context,
                        mode = "SESSION",
                        lotName = lotName,
                        slotCode = plateDisplay,
                        timeInfo = widgetTimeInfo,
                        sessionId = sessionId,
                        biometricEnabled = biometricEnabled,
                        locale = locale
                    )
                }
                titleOverride = trLocale(locale, "Đang đỗ tại $lotName", "Parking at $lotName")
                contentText = if (feeText != null) {
                    trLocale(
                        locale,
                        "Thời gian đỗ: $durationText • Phí tạm tính: $feeText",
                        "Duration: $durationText • Estimated fee: $feeText"
                    )
                } else {
                    trLocale(locale, "Thời gian đỗ: $durationText", "Duration: $durationText")
                }
                countDown = false
                whenMillis = System.currentTimeMillis() - elapsedMs
                actionLabel = trLocale(locale, "Xin ra bãi", "Request exit")
                actionBroadcast = ActionReceiver.ACTION_CONFIRM_EXIT
            }
        }

        // Kiểm tra nếu session này đã bị dismiss, không hiển thị lại thông báo
        val dismissedId = dataStore.data
            .map { it[KEY_DISMISSED_SESSION] }
            .first()
        if (dismissedId == sessionId) return

        showNotification(
            sessionId = sessionId,
            lotName = lotName,
            contentText = contentText,
            whenMillis = whenMillis,
            countDown = countDown,
            titleOverride = titleOverride,
            actionLabel = actionLabel,
            actionBroadcast = actionBroadcast,
            biometricEnabled = biometricEnabled
        )
    }

    private fun showNotification(
        sessionId: String,
        lotName: String,
        contentText: String,
        whenMillis: Long,
        countDown: Boolean = false,
        titleOverride: String? = null,
        actionLabel: String? = null,
        actionBroadcast: String? = null,
        biometricEnabled: Boolean = true
    ) {

        // Intent mở ứng dụng tại màn hình phiên đang hoạt động
        val openIntent = context.packageManager
            .getLaunchIntentForPackage(context.packageName)
            ?.apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra("navigate_to", "active_session")
                putExtra("session_id", sessionId)
            }

        val openPending = PendingIntent.getActivity(
            context,
            NOTIFICATION_ID,
            openIntent ?: Intent(),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // Intent xử lý khi người dùng vuốt bỏ thông báo (Android 14+)
        val dismissIntent = Intent(ActionReceiver.ACTION_DISMISS_ONGOING).apply {
            setPackage(context.packageName)
            putExtra("session_id", sessionId)
        }
        val dismissPending = PendingIntent.getBroadcast(
            context,
            NOTIFICATION_ID + 1,
            dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = NotificationCompat.Builder(context, NotificationChannels.ONGOING_SESSION)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(titleOverride ?: context.getString(R.string.notif_ongoing_title, lotName))
            .setContentText(contentText)
            .setStyle(NotificationCompat.BigTextStyle().bigText(contentText))
            .setWhen(whenMillis)
            .setUsesChronometer(true)
            .setChronometerCountDown(countDown)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setContentIntent(openPending)
            .setDeleteIntent(dismissPending)
            .setShowWhen(true)
            .setSilent(true)

        if (!actionLabel.isNullOrBlank() && !actionBroadcast.isNullOrBlank() && sessionId.isNotBlank()) {
            val actionPending = if (actionBroadcast == ActionReceiver.ACTION_CONFIRM_EXIT) {
                buildConfirmExitPendingIntent(
                    requestCode = NOTIFICATION_ID + 2,
                    sessionId = sessionId,
                    biometricEnabled = biometricEnabled,
                    source = "notif"
                )
            } else {
                val actionIntent = Intent(context, ActionReceiver::class.java).apply {
                    action = actionBroadcast
                    data = Uri.parse("iotparking://notif/$actionBroadcast/$sessionId")
                    putExtra(ActionReceiver.EXTRA_SESSION_ID, sessionId)
                }
                PendingIntent.getBroadcast(
                    context,
                    NOTIFICATION_ID + 2,
                    actionIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            }
            builder.addAction(R.drawable.ic_notification, actionLabel, actionPending)
        }

        runCatching { manager?.notify(NOTIFICATION_ID, builder.build()) }
    }

    /**
     * Hiển thị thông báo ưu tiên cao khi xe đã tới Cổng RA nhưng chưa gửi lệnh ra.
     */
    fun showExitWaitingAlert(
        sessionId: String,
        lotName: String,
        plateDisplay: String,
        title: String? = null,
        body: String? = null,
        biometricEnabled: Boolean? = null,
        locale: String? = null
    ) {
        if (biometricEnabled == null || locale == null) {
            scope.launch {
                showExitWaitingAlert(
                    sessionId = sessionId,
                    lotName = lotName,
                    plateDisplay = plateDisplay,
                    title = title,
                    body = body,
                    biometricEnabled = biometricEnabled ?: isBiometricEnabled(),
                    locale = locale ?: currentLocale()
                )
            }
            return
        }

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("navigate_to", "active_session")
            putExtra("session_id", sessionId)
        }
        val openPending = PendingIntent.getActivity(
            context,
            EXIT_WAITING_NOTIFICATION_ID,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val resolvedTitle = title?.takeIf { it.isNotBlank() }
            ?: trLocale(locale, "Xe đang chờ tại Cổng RA", "Vehicle Waiting at Exit Gate")
        val resolvedBody = body?.takeIf { it.isNotBlank() } ?: trLocale(
            locale,
            buildString {
                append("Xe ")
                append(plateDisplay.ifBlank { "của bạn" })
                if (lotName.isNotBlank()) append(" tại $lotName")
                append(" đang chờ tại Cổng RA nhưng chưa có lệnh ra. Mở app hoặc bấm bên dưới để xác nhận mở barie.")
            },
            buildString {
                append("Vehicle ")
                append(plateDisplay.ifBlank { "yours" })
                if (lotName.isNotBlank()) append(" at $lotName")
                append(" is waiting at the Exit Gate without an exit command. Open app or tap below to open the barrier.")
            }
        )

        val builder = NotificationCompat.Builder(context, NotificationChannels.PARKING_EVENTS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(resolvedTitle)
            .setContentText(resolvedBody)
            .setStyle(NotificationCompat.BigTextStyle().bigText(resolvedBody))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_EVENT)
            .setAutoCancel(true)
            .setContentIntent(openPending)

        if (sessionId.isNotBlank()) {
            val confirmPending = buildConfirmExitPendingIntent(
                requestCode = EXIT_WAITING_NOTIFICATION_ID + 1,
                sessionId = sessionId,
                biometricEnabled = biometricEnabled,
                source = "alert"
            )
            builder.addAction(
                R.drawable.ic_notification,
                trLocale(locale, "Mở Cổng RA ngay", "Open Exit Gate"),
                confirmPending
            )
        }

        runCatching { manager?.notify(EXIT_WAITING_NOTIFICATION_ID, builder.build()) }
    }

    private suspend fun showExitWaitingAlertIfNeeded(
        sessionId: String,
        lotName: String,
        plateDisplay: String,
        waitingAtExitGateAt: Long?,
        biometricEnabled: Boolean
    ) {
        val alertKey = "${sessionId}_${waitingAtExitGateAt ?: 0L}"
        val lastAlertKey = dataStore.data
            .map { it[KEY_LAST_EXIT_WAITING_ALERT] }
            .first()
        if (lastAlertKey == alertKey) return

        dataStore.edit { prefs ->
            prefs[KEY_LAST_EXIT_WAITING_ALERT] = alertKey
        }
        showExitWaitingAlert(
            sessionId = sessionId,
            lotName = lotName,
            plateDisplay = plateDisplay,
            biometricEnabled = biometricEnabled
        )
    }

    fun cancelExitWaitingAlert() {
        manager?.cancel(EXIT_WAITING_NOTIFICATION_ID)
    }

    /**
     * Hủy thông báo ongoing và thông báo chờ Cổng RA.
     */
    fun cancel() {
        showJob?.cancel()
        showJob = null
        stopExitCountdown()
        manager?.cancel(NOTIFICATION_ID)
        manager?.cancel(EXIT_WAITING_NOTIFICATION_ID)
    }

    /**
     * Lưu sessionId đã bị dismiss vào DataStore.
     */
    suspend fun saveDismissed(sessionId: String) {
        dataStore.edit { prefs ->
            prefs[KEY_DISMISSED_SESSION] = sessionId
        }
    }

    /**
     * Xóa sessionId đã dismiss và trạng thái cảnh báo Cổng RA khỏi DataStore.
     */
    suspend fun clearDismissed() {
        dataStore.edit { prefs ->
            prefs.remove(KEY_DISMISSED_SESSION)
            prefs.remove(KEY_LAST_EXIT_WAITING_ALERT)
        }
    }

    /**
     * Kiểm tra xem có phiên đỗ xe đang hoạt động không.
     * Nếu không còn phiên nào, hủy thông báo.
     * Nếu có phiên nhưng đã dismiss, không hiển thị lại.
     *
     * Gọi khi: mở app, nhận FCM, WorkManager periodic (15 phút).
     */
    suspend fun reconcile() {
        syncMutex.withLock {
            val bioEnabled = isBiometricEnabled()
            val locale = currentLocale()
            val uid = auth.currentUser?.uid ?: run {
                currentActiveSessionId?.let { id ->
                    synchronized(closedSessionIds) { closedSessionIds.add(id) }
                }
                currentActiveSessionId = null
                cancel()
                runCatching {
                    ParkingWidgetStateHelper.updateState(
                        context = context,
                        mode = "IDLE",
                        biometricEnabled = bioEnabled,
                        locale = locale
                    )
                }
                return
            }

            try {
                val session = api.get("/api/v1/sessions/me/active").optJSONObject("session")
                if (session == null) {
                    currentActiveSessionId?.let { id ->
                        synchronized(closedSessionIds) { closedSessionIds.add(id) }
                    }
                    currentActiveSessionId = null
                    cancel()
                    clearDismissed()

                    val reservation = runCatching {
                        api.get("/api/v1/reservations/me/active").optJSONObject("reservation")
                    }.getOrNull()
                    if (reservation != null) {
                        val resLotName = reservation.stringValue("lotName")
                        val resPlate = reservation.stringValue(
                            "plateDisplay",
                            reservation.stringValue("plate")
                        )
                        val expiresAt = reservation.longValue("expiresAt", 0L)
                        val serverNow = timeOffsetProvider.serverNow()
                        val remMinutes = ((expiresAt - serverNow) / 60_000L).coerceAtLeast(0L)
                        runCatching {
                            ParkingWidgetStateHelper.updateState(
                                context = context,
                                mode = "RESERVATION",
                                lotName = resLotName,
                                slotCode = resPlate,
                                timeInfo = trLocale(locale, "Còn $remMinutes phút", "$remMinutes min left"),
                                biometricEnabled = bioEnabled,
                                locale = locale
                            )
                        }
                    } else {
                        runCatching {
                            ParkingWidgetStateHelper.updateState(
                                context = context,
                                mode = "IDLE",
                                biometricEnabled = bioEnabled,
                                locale = locale
                            )
                        }
                    }
                    return
                }

                val sessionId = session.stringValue("id")
                synchronized(closedSessionIds) {
                    closedSessionIds.remove(sessionId)
                }
                currentActiveSessionId = sessionId
                val lotId = session.stringValue("lotId")
                val lotName = session.stringValue("lotName")
                val plateDisplay = session.stringValue(
                    "plateDisplay",
                    session.stringValue("plate", session.stringValue("assignedSlotId"))
                )
                val serverNow = timeOffsetProvider.serverNow()
                val entryMillis = session.longValue("entryTime", serverNow)
                val depositApplied = session.longValue("depositApplied", 0L)
                val waitingAtExitGate = session.booleanValue("waitingAtExitGate")
                val waitingAtExitGateAt = session.nullableLong("waitingAtExitGateAt")
                val waitingNow = isWaitingAtExitGate(waitingAtExitGate, waitingAtExitGateAt, serverNow)
                val exitRequested = session.booleanValue("exitRequested")
                val exitRequestExpiresAt = session.nullableLong("exitRequestExpiresAt")
                val activeExitExpiresAt = if (exitRequested && exitRequestExpiresAt != null && exitRequestExpiresAt > serverNow) {
                    exitRequestExpiresAt
                } else {
                    null
                }

                val lotJson = if (lotId.isNotBlank()) {
                    runCatching { api.get("/api/v1/lots/${lotId.urlPathSegment()}") }.getOrNull()
                } else null
                val graceMinutes = lotJson?.intValue("graceMinutes", 0) ?: 0
                val blockMinutes = lotJson?.intValue("blockMinutes", 60) ?: 60
                val pricePerBlock = lotJson?.longValue("pricePerBlock", 20_000L) ?: 20_000L

                val feeResult = FeeCalculator.calculateRealTimeFee(
                    entryTimeMs = entryMillis,
                    currentTimeMs = serverNow,
                    graceMinutes = graceMinutes,
                    blockMinutes = blockMinutes,
                    pricePerBlock = pricePerBlock,
                    depositApplied = depositApplied
                )

                syncActiveSessionDisplay(
                    sessionId = sessionId,
                    lotName = lotName,
                    plateDisplay = plateDisplay,
                    entryTimeMillis = entryMillis,
                    estimatedFee = feeResult.fee,
                    isWaitingAtExitGate = waitingNow,
                    waitingAtExitGateAt = waitingAtExitGateAt,
                    exitRequestExpiresAt = activeExitExpiresAt
                )
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                android.util.Log.w("OngoingSessionNotifier", "Unable to reconcile active session notification.", error)
            }
        }
    }
}
