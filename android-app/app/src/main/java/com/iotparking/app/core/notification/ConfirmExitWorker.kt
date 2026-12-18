package com.iotparking.app.core.notification

import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.hilt.work.HiltWorker
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.iotparking.app.R
import com.iotparking.app.core.data.repository.CloudFunctionRepository
import dagger.assisted.Assisted
import dagger.assisted.AssistedInject

/**
 * Worker xử lý hành động "Mở Cổng RA ngay" từ nút bấm trên Notification Bar.
 */
@HiltWorker
class ConfirmExitWorker @AssistedInject constructor(
    @Assisted private val context: Context,
    @Assisted params: WorkerParameters,
    private val cloudFunctionRepository: CloudFunctionRepository,
    private val ongoingSessionNotifier: OngoingSessionNotifier
) : CoroutineWorker(context, params) {

    companion object {
        const val KEY_SESSION_ID = "session_id"
    }

    override suspend fun doWork(): Result {
        val sessionId = inputData.getString(KEY_SESSION_ID) ?: return Result.failure()

        return try {
            val result = cloudFunctionRepository.requestExit(sessionId)
            if (result.isSuccess) {
                val data = result.getOrNull()
                val autoOpenedGate = (data?.get("autoOpenedGate") as? Boolean) == true
                val fee = (data?.get("fee") as? Number)?.toLong()

                val title: String
                val body: String
                if (autoOpenedGate) {
                    ongoingSessionNotifier.markSessionClosed(sessionId)
                    ongoingSessionNotifier.cancel()
                    ongoingSessionNotifier.reconcile()
                    title = "Đã xác nhận mở Cổng RA"
                    body = if (fee != null) {
                        "Barie Cổng RA đang mở. Phí đỗ xe: ${fee}đ."
                    } else {
                        "Barie Cổng RA đang mở."
                    }
                } else {
                    ongoingSessionNotifier.reconcile()
                    title = "Đã gửi yêu cầu ra bãi"
                    body = "Lệnh ra có hiệu lực 5 phút. Mời lái xe đến Cổng RA để tự động mở barie."
                }

                val notification = NotificationCompat.Builder(context, NotificationChannels.PARKING_EVENTS)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setAutoCancel(true)
                    .build()

                try {
                    NotificationManagerCompat.from(context).notify(
                        "confirm_exit_$sessionId".hashCode(),
                        notification
                    )
                } catch (_: SecurityException) { }

                Result.success()
            } else {
                val msg = result.exceptionOrNull()?.message ?: "Xác nhận ra bãi thất bại"
                showErrorNotification(msg)
                Result.failure()
            }
        } catch (e: Exception) {
            showErrorNotification(e.message ?: "Xác nhận ra bãi thất bại")
            Result.failure()
        }
    }

    private fun showErrorNotification(msg: String) {
        val notification = NotificationCompat.Builder(context, NotificationChannels.PARKING_EVENTS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(context.getString(R.string.error_dialog_title))
            .setContentText(msg)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .build()

        try {
            NotificationManagerCompat.from(context).notify(
                System.currentTimeMillis().toInt(),
                notification
            )
        } catch (_: SecurityException) { }
    }
}
