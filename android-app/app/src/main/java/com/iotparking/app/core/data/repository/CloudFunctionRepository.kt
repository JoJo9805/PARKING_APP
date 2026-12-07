package com.iotparking.app.core.data.repository

import com.iotparking.app.core.domain.TimeOffsetProvider
import javax.inject.Inject
import javax.inject.Singleton
import org.json.JSONObject

@Singleton
class CloudFunctionRepository @Inject constructor(
    private val api: ParkingApiClient,
    private val timeOffsetProvider: TimeOffsetProvider
) {
    suspend fun syncServerTime(): Result<Long> {
        val startedAt = System.currentTimeMillis()
        return apiResult {
            val nowMs = api.get("/api/v1/time").longValue("nowMs")
            timeOffsetProvider.updateOffset(nowMs, startedAt, System.currentTimeMillis())
            nowMs
        }
    }

    suspend fun createReservation(
        lotId: String,
        slotId: String?,
        plateNormalized: String,
        requestId: String
    ): Result<Map<String, Any?>> = apiResult {
        val body = JSONObject()
            .put("lotId", lotId)
            .put("plateNormalized", plateNormalized)
            .put("requestId", requestId)
        if (slotId != null) body.put("slotId", slotId)
        api.post("/api/v1/reservations", body, requestId).toValueMap()
    }

    suspend fun cancelReservation(reservationId: String): Result<Map<String, Any?>> =
        apiResult {
            api.post(
                "/api/v1/reservations/${reservationId.urlPathSegment()}/cancel"
            ).toValueMap()
        }

    suspend fun extendReservation(reservationId: String): Result<Map<String, Any?>> =
        apiResult {
            api.post(
                "/api/v1/reservations/${reservationId.urlPathSegment()}/extend"
            ).toValueMap()
        }

    suspend fun extendPlannedDuration(
        sessionId: String,
        addMinutes: Int
    ): Result<Map<String, Any?>> = apiResult {
        api.post(
            "/api/v1/sessions/${sessionId.urlPathSegment()}/extend",
            JSONObject().put("addMinutes", addMinutes)
        ).toValueMap()
    }

    suspend fun requestExit(sessionId: String): Result<Map<String, Any?>> = apiResult {
        api.post("/api/v1/sessions/${sessionId.urlPathSegment()}/request-exit").toValueMap()
    }

    suspend fun cancelExitRequest(sessionId: String): Result<Map<String, Any?>> = apiResult {
        api.post("/api/v1/sessions/${sessionId.urlPathSegment()}/cancel-exit-request").toValueMap()
    }

    suspend fun addVehicle(
        plateDisplay: String,
        type: String,
        nickname: String,
        setDefault: Boolean
    ): Result<Map<String, Any?>> = apiResult {
        api.post(
            "/api/v1/vehicles",
            JSONObject()
                .put("plateDisplay", plateDisplay)
                .put("type", type)
                .put("nickname", nickname)
                .put("setDefault", setDefault)
        ).toValueMap()
    }

    suspend fun removeVehicle(plateNormalized: String): Result<Map<String, Any?>> =
        apiResult {
            api.delete("/api/v1/vehicles/${plateNormalized.urlPathSegment()}").toValueMap()
        }

    suspend fun topUpWallet(
        amount: Long,
        methodId: String?
    ): Result<Map<String, Any?>> = apiResult {
        val body = JSONObject().put("amount", amount)
        if (methodId != null) body.put("methodId", methodId)
        api.post("/api/v1/wallet/top-up", body).toValueMap()
    }
}
