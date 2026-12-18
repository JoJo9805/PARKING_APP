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
 * Worker xử lý hành động "Hủy lệnh" / "Hủy lệnh ra" từ Widget hoặc Notification Bar.
 */
@HiltWorker
class CancelExitWorker @AssistedInject constructor(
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
            val result = cloudFunctionRepository.cancelExitRequest(sessionId)
            if (result.isSuccess) {
                ongoingSessionNotifier.stopExitCountdown()
                ongoingSessionNotifier.reconcile()
                Result.success()
            } else {
                val msg = result.exceptionOrNull()?.message ?: "Hủy lệnh ra thất bại"
                showErrorNotification(msg)
                Result.failure()
            }
        } catch (e: Exception) {
            showErrorNotification(e.message ?: "Hủy lệnh ra thất bại")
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
