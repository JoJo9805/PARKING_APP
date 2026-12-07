package com.iotparking.app.core.data.repository

import com.iotparking.app.core.domain.model.DepositStatus
import com.iotparking.app.core.domain.model.Reservation
import com.iotparking.app.core.domain.model.ReservationStatus
import kotlinx.coroutines.flow.Flow
import javax.inject.Inject
import javax.inject.Singleton
import org.json.JSONObject

interface ReservationRepository {
    fun getActiveReservationStream(uid: String): Flow<Reservation?>
    fun getReservationsStream(uid: String): Flow<List<Reservation>>
    suspend fun createReservation(
        lotId: String,
        slotId: String?,
        plateNormalized: String,
        requestId: String
    ): Result<Map<String, Any?>>
    suspend fun cancelReservation(reservationId: String): Result<Map<String, Any?>>
    suspend fun extendReservation(reservationId: String): Result<Map<String, Any?>>
}

@Singleton
class ReservationRepositoryImpl @Inject constructor(
    private val api: ParkingApiClient,
    private val cloudFunctionRepository: CloudFunctionRepository
) : ReservationRepository {

    override fun getActiveReservationStream(uid: String): Flow<Reservation?> =
        api.pollingFlow("active reservation") {
            api.get("/api/v1/reservations/me/active").optJSONObject("reservation")?.let(::mapReservation)
        }

    override fun getReservationsStream(uid: String): Flow<List<Reservation>> =
        api.pollingFlow("reservation history") {
            api.get("/api/v1/reservations/me").items().map(::mapReservation)
        }

    override suspend fun createReservation(
        lotId: String,
        slotId: String?,
        plateNormalized: String,
        requestId: String
    ): Result<Map<String, Any?>> =
        cloudFunctionRepository.createReservation(lotId, slotId, plateNormalized, requestId)

    override suspend fun cancelReservation(reservationId: String): Result<Map<String, Any?>> =
        cloudFunctionRepository.cancelReservation(reservationId)

    override suspend fun extendReservation(reservationId: String): Result<Map<String, Any?>> =
        cloudFunctionRepository.extendReservation(reservationId)

    private fun mapReservation(data: JSONObject): Reservation {
        val status = when (data.stringValue("status").uppercase()) {
            "FULFILLED" -> ReservationStatus.FULFILLED
            "EXPIRED" -> ReservationStatus.EXPIRED
            "CANCELLED" -> ReservationStatus.CANCELLED
            else -> ReservationStatus.ACTIVE
        }
        val depositStatus = when (data.stringValue("depositStatus").uppercase()) {
            "APPLIED" -> DepositStatus.APPLIED
            "REFUNDED" -> DepositStatus.REFUNDED
            "FORFEITED" -> DepositStatus.FORFEITED
            else -> DepositStatus.HELD
        }
        return Reservation(
            id = data.stringValue("id"),
            uid = data.stringValue("uid"),
            lotId = data.stringValue("lotId"),
            lotName = data.stringValue("lotName"),
            slotId = data.stringValue("slotId"),
            plate = data.stringValue("plate"),
            plateDisplay = data.stringValue("plateDisplay", data.stringValue("plate")),
            status = status,
            createdAt = data.longValue("createdAt"),
            expiresAt = data.longValue("expiresAt"),
            remindedExpiring = data.booleanValue("remindedExpiring"),
            extendCount = data.intValue("extendCount"),
            maxExtendCount = data.intValue("maxExtendCount", 1),
            depositAmount = data.longValue("depositAmount"),
            depositStatus = depositStatus
        )
    }
}
