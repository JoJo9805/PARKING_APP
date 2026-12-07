package com.iotparking.app.core.data.repository

import com.iotparking.app.core.domain.model.User
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import javax.inject.Inject
import javax.inject.Singleton
import org.json.JSONObject

interface UserRepository {
    fun getUserStream(uid: String): Flow<User?>
    suspend fun updateDisplayName(uid: String, displayName: String): Result<Unit>
    suspend fun updateDefaultVehicle(uid: String, vehicleId: String?): Result<Unit>
    suspend fun updateLocale(uid: String, locale: String): Result<Unit>
    suspend fun updateDefaultPlannedDuration(uid: String, minutes: Int): Result<Unit>
    suspend fun addFcmToken(uid: String, token: String): Result<Unit>
    suspend fun removeFcmToken(uid: String, token: String): Result<Unit>
}

@Singleton
class UserRepositoryImpl @Inject constructor(
    private val api: ParkingApiClient
) : UserRepository {

    override fun getUserStream(uid: String): Flow<User?> =
        api.pollingFlow("user profile") {
            mapUser(api.get("/api/v1/users/me"))
        }

    override suspend fun updateDisplayName(uid: String, displayName: String): Result<Unit> =
        updateProfile(JSONObject().put("displayName", displayName))

    override suspend fun updateDefaultVehicle(uid: String, vehicleId: String?): Result<Unit> =
        updateProfile(JSONObject().put("defaultVehicleId", vehicleId ?: JSONObject.NULL))

    override suspend fun updateLocale(uid: String, locale: String): Result<Unit> =
        updateProfile(JSONObject().put("locale", locale))

    override suspend fun updateDefaultPlannedDuration(uid: String, minutes: Int): Result<Unit> =
        updateProfile(JSONObject().put("defaultPlannedDurationMin", minutes))

    override suspend fun addFcmToken(uid: String, token: String): Result<Unit> =
        apiResult { api.post("/api/v1/notifications/tokens", JSONObject().put("token", token)) }

    override suspend fun removeFcmToken(uid: String, token: String): Result<Unit> =
        apiResult {
            api.delete("/api/v1/notifications/tokens", JSONObject().put("token", token))
        }

    private suspend fun updateProfile(body: JSONObject): Result<Unit> =
        apiResult { api.patch("/api/v1/users/me", body) }

    private fun mapUser(data: JSONObject): User = User(
        uid = data.stringValue("uid"),
        email = data.stringValue("email"),
        displayName = data.stringValue("displayName"),
        defaultVehicleId = data.nullableString("defaultVehicleId"),
        walletBalance = data.longValue("walletBalance"),
        fcmTokens = emptyList(),
        locale = data.stringValue("locale", "vi"),
        defaultPlannedDurationMin = data.intValue("defaultPlannedDurationMin", 60),
        createdAt = data.longValue("createdAt")
    )
}

internal suspend fun <T> apiResult(block: suspend () -> T): Result<T> =
    try {
        Result.success(block())
    } catch (error: CancellationException) {
        throw error
    } catch (error: Exception) {
        Result.failure(error)
    }
