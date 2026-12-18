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
import com.iotparking.app.core.data.repository.ParkingApiClient
import com.iotparking.app.core.data.repository.booleanValue
import com.iotparking.app.core.data.repository.intValue
import com.iotparking.app.core.data.repository.longValue
import com.iotparking.app.core.data.repository.nullableLong
import com.iotparking.app.core.data.repository.stringValue
import com.iotparking.app.core.data.repository.urlPathSegment
import com.iotparking.app.core.domain.FeeCalculator
import com.iotparking.app.core.domain.TimeOffsetProvider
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
    private var exitCountdownJob: Job? = null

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

    private fun formatDuration(elapsedMs: Long): String {
        val totalMinutes = (elapsedMs / 60_000L).coerceAtLeast(0L)
        return when {
            totalMinutes < 1L -> "< 1 phút"
            totalMinutes < 60L -> "$totalMinutes phút"
            else -> "${totalMinutes / 60L}g ${totalMinutes % 60L}p"
        }
    }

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

    private fun startExitCountdownLoop(
        sessionId: String,
        lotName: String,
        plateDisplay: String,
        exitRequestExpiresAt: Long
    ) {
        stopExitCountdown()
        exitCountdownJob = scope.launch {
            while (isActive) {
                val remSec = ((exitRequestExpiresAt - timeOffsetProvider.serverNow()) / 1000L)
                    .coerceAtLeast(0L)
                if (remSec <= 0L) {
                    reconcile()
                    break
                }
                runCatching {
                    ParkingWidgetStateHelper.updateState(
                        context = context,
                        mode = "EXIT_REQUESTED",
                        lotName = lotName,
                        slotCode = plateDisplay,
                        timeInfo = "Còn ${formatCountdown(remSec)} • Lái xe ra Cổng RA",
                        sessionId = sessionId
                    )
                }
                delay(5_000L)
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
        scope.launch {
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
        val durationText = formatDuration(elapsedMs)
        val feeText = estimatedFee?.let { formatVnd(it) }
        val activeExitExpiresAt = exitRequestExpiresAt?.takeIf { it > serverNow }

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
                        timeInfo = "Chưa có lệnh ra • Bấm Mở cổng",
                        sessionId = sessionId
                    )
                }
                showExitWaitingAlertIfNeeded(
                    sessionId = sessionId,
                    lotName = lotName,
                    plateDisplay = plateDisplay,
                    waitingAtExitGateAt = waitingAtExitGateAt
                )
                titleOverride = "Xe đang chờ tại Cổng RA"
                contentText = "Biển số $plateDisplay tại $lotName chưa có lệnh ra • Chạm để xác nhận mở barie"
                countDown = false
                whenMillis = System.currentTimeMillis() - elapsedMs
                actionLabel = "Mở Cổng RA ngay"
                actionBroadcast = ActionReceiver.ACTION_CONFIRM_EXIT
            }
            activeExitExpiresAt != null -> {
                cancelExitWaitingAlert()
                val remMs = (activeExitExpiresAt - serverNow).coerceAtLeast(0L)
                val localExpiresAt = System.currentTimeMillis() + remMs
                startExitCountdownLoop(
                    sessionId = sessionId,
                    lotName = lotName,
                    plateDisplay = plateDisplay,
                    exitRequestExpiresAt = activeExitExpiresAt
                )
                titleOverride = "Lệnh ra cổng • $lotName"
                contentText = "Biển số $plateDisplay • Lái xe ra Cổng RA để tự động mở barie"
                countDown = true
                whenMillis = localExpiresAt
                actionLabel = "Hủy lệnh ra"
                actionBroadcast = ActionReceiver.ACTION_CANCEL_EXIT
            }
            else -> {
                cancelExitWaitingAlert()
                stopExitCountdown()
                val widgetTimeInfo = if (feeText != null) {
                    "Thời gian: $durationText • $feeText"
                } else {
                    "Thời gian: $durationText"
                }
                runCatching {
                    ParkingWidgetStateHelper.updateState(
                        context = context,
                        mode = "SESSION",
                        lotName = lotName,
                        slotCode = plateDisplay,
                        timeInfo = widgetTimeInfo,
                        sessionId = sessionId
                    )
                }
                titleOverride = null
                contentText = if (feeText != null) {
                    "Thời gian đỗ: $durationText • Phí tạm tính: $feeText"
                } else {
                    "Thời gian đỗ: $durationText"
                }
                countDown = false
                whenMillis = System.currentTimeMillis() - elapsedMs
                actionLabel = "Xin ra bãi"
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
            actionBroadcast = actionBroadcast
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
        actionBroadcast: String? = null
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
            val actionIntent = Intent(context, ActionReceiver::class.java).apply {
                action = actionBroadcast
                data = Uri.parse("iotparking://notif/$actionBroadcast/$sessionId")
                putExtra(ActionReceiver.EXTRA_SESSION_ID, sessionId)
            }
            val actionPending = PendingIntent.getBroadcast(
                context,
                NOTIFICATION_ID + 2,
                actionIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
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
        body: String? = null
    ) {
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

        val resolvedTitle = title?.takeIf { it.isNotBlank() } ?: "Xe đang chờ tại Cổng RA"
        val resolvedBody = body?.takeIf { it.isNotBlank() } ?: buildString {
            append("Xe ")
            append(plateDisplay.ifBlank { "của bạn" })
            if (lotName.isNotBlank()) append(" tại $lotName")
            append(" đang chờ tại Cổng RA nhưng chưa có lệnh ra. Mở app hoặc bấm bên dưới để xác nhận mở barie.")
        }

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
            val confirmIntent = Intent(context, ActionReceiver::class.java).apply {
                action = ActionReceiver.ACTION_CONFIRM_EXIT
                putExtra(ActionReceiver.EXTRA_SESSION_ID, sessionId)
            }
            val confirmPending = PendingIntent.getBroadcast(
                context,
                EXIT_WAITING_NOTIFICATION_ID + 1,
                confirmIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            builder.addAction(
                R.drawable.ic_notification,
                "Mở Cổng RA ngay",
                confirmPending
            )
        }

        runCatching { manager?.notify(EXIT_WAITING_NOTIFICATION_ID, builder.build()) }
    }

    private suspend fun showExitWaitingAlertIfNeeded(
        sessionId: String,
        lotName: String,
        plateDisplay: String,
        waitingAtExitGateAt: Long?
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
            plateDisplay = plateDisplay
        )
    }

    fun cancelExitWaitingAlert() {
        manager?.cancel(EXIT_WAITING_NOTIFICATION_ID)
    }

    /**
     * Hủy thông báo ongoing và thông báo chờ Cổng RA.
     */
    fun cancel() {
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
        val uid = auth.currentUser?.uid ?: run {
            cancel()
            runCatching { ParkingWidgetStateHelper.updateState(context, mode = "IDLE") }
            return
        }

        try {
            val session = api.get("/api/v1/sessions/me/active").optJSONObject("session")
            if (session == null) {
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
                            timeInfo = "Còn $remMinutes phút"
                        )
                    }
                } else {
                    runCatching { ParkingWidgetStateHelper.updateState(context, mode = "IDLE") }
                }
                return
            }

            val sessionId = session.stringValue("id")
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
