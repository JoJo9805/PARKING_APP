package com.iotparking.app.core.data.repository

import com.iotparking.app.core.domain.model.Notification
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import javax.inject.Inject
import javax.inject.Singleton

interface NotificationRepository {
    fun getNotificationsStream(uid: String): Flow<List<Notification>>
    fun getUnreadCountStream(uid: String): Flow<Int>
    suspend fun markAsRead(uid: String, notificationId: String): Result<Unit>
    suspend fun markAllAsRead(uid: String): Result<Unit>
}

@Singleton
class NotificationRepositoryImpl @Inject constructor(
    private val api: ParkingApiClient
) : NotificationRepository {

    override fun getNotificationsStream(uid: String): Flow<List<Notification>> =
        api.pollingFlow("notifications") {
            api.get("/api/v1/notifications/me").items().map { data ->
                Notification(
                    id = data.stringValue("id"),
                    type = data.stringValue("type", "INFO"),
                    title = data.stringValue("title"),
                    body = data.stringValue("body"),
                    refId = data.nullableString("refId"),
                    read = data.booleanValue("read"),
                    createdAt = data.longValue("createdAt")
                )
            }
        }

    override fun getUnreadCountStream(uid: String): Flow<Int> =
        getNotificationsStream(uid).map { notifications -> notifications.count { !it.read } }

    override suspend fun markAsRead(uid: String, notificationId: String): Result<Unit> =
        apiResult {
            api.patch("/api/v1/notifications/${notificationId.urlPathSegment()}/read")
        }

    override suspend fun markAllAsRead(uid: String): Result<Unit> =
        apiResult { api.post("/api/v1/notifications/read-all") }
}
