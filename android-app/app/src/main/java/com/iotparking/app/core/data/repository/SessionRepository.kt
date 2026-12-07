package com.iotparking.app.core.data.repository

import com.iotparking.app.core.domain.model.Session
import com.iotparking.app.core.domain.model.SessionStatus
import kotlinx.coroutines.flow.Flow
import javax.inject.Inject
import javax.inject.Singleton
import org.json.JSONObject

interface SessionRepository {
    fun getActiveSessionStream(uid: String): Flow<Session?>
    fun getSessionStream(sessionId: String): Flow<Session?>
    fun getCompletedSessionsStream(uid: String): Flow<List<Session>>
    suspend fun extendPlannedDuration(sessionId: String, addMinutes: Int): Result<Map<String, Any?>>
    suspend fun requestExit(sessionId: String): Result<Map<String, Any?>>
    suspend fun cancelExitRequest(sessionId: String): Result<Map<String, Any?>>
}

@Singleton
class SessionRepositoryImpl @Inject constructor(
    private val api: ParkingApiClient,
    private val cloudFunctionRepository: CloudFunctionRepository
) : SessionRepository {

    override fun getActiveSessionStream(uid: String): Flow<Session?> =
        api.pollingFlow("active session") {
            api.get("/api/v1/sessions/me/active").optJSONObject("session")?.let(::mapSession)
        }

    override fun getSessionStream(sessionId: String): Flow<Session?> =
        api.pollingFlow("session $sessionId") {
            try {
                mapSession(api.get("/api/v1/sessions/${sessionId.urlPathSegment()}"))
            } catch (error: ParkingApiException) {
                if (error.httpStatus == 404) null else throw error
            }
        }

    override fun getCompletedSessionsStream(uid: String): Flow<List<Session>> =
        api.pollingFlow("session history") {
            api.get("/api/v1/sessions/me").items()
                .map(::mapSession)
                .filter { it.status == SessionStatus.COMPLETED }
        }

    override suspend fun extendPlannedDuration(
        sessionId: String,
        addMinutes: Int
    ): Result<Map<String, Any?>> =
        cloudFunctionRepository.extendPlannedDuration(sessionId, addMinutes)

    override suspend fun requestExit(sessionId: String): Result<Map<String, Any?>> =
        cloudFunctionRepository.requestExit(sessionId)

    override suspend fun cancelExitRequest(sessionId: String): Result<Map<String, Any?>> =
        cloudFunctionRepository.cancelExitRequest(sessionId)

    private fun mapSession(data: JSONObject): Session {
        val status = if (data.stringValue("status").equals("completed", true)) {
            SessionStatus.COMPLETED
        } else {
            SessionStatus.ACTIVE
        }
        return Session(
            id = data.stringValue("id"),
            uid = data.nullableString("uid"),
            plate = data.stringValue("plate"),
            plateDisplay = data.stringValue("plateDisplay", data.stringValue("plate")),
            lotId = data.stringValue("lotId"),
            lotName = data.stringValue("lotName"),
            assignedSlotId = data.nullableString("assignedSlotId"),
            actualSlotId = data.nullableString("actualSlotId"),
            reservationId = data.nullableString("reservationId"),
            status = status,
            entryTime = data.longValue("entryTime"),
            exitTime = data.nullableLong("exitTime"),
            plannedEndTime = data.nullableLong("plannedEndTime"),
            remindedLongParking = data.booleanValue("remindedLongParking"),
            durationMin = data.nullableLong("durationMin")?.toInt(),
            fee = data.nullableLong("fee"),
            depositApplied = data.nullableLong("depositApplied"),
            depositRefund = data.nullableLong("depositRefund"),
            amountCharged = data.nullableLong("amountCharged"),
            entryImageUrl = data.nullableString("entryImageUrl"),
            exitImageUrl = data.nullableString("exitImageUrl"),
            flags = data.stringList("flags"),
            transactionId = data.nullableString("transactionId"),
            exitRequested = data.booleanValue("exitRequested"),
            exitRequestedAt = data.nullableLong("exitRequestedAt"),
            exitRequestExpiresAt = data.nullableLong("exitRequestExpiresAt"),
            waitingAtExitGate = data.booleanValue("waitingAtExitGate"),
            waitingAtExitGateAt = data.nullableLong("waitingAtExitGateAt")
        )
    }
}
