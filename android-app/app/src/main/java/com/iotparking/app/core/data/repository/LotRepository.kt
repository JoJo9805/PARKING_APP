package com.iotparking.app.core.data.repository

import com.iotparking.app.core.domain.model.Lot
import com.iotparking.app.core.domain.model.Slot
import com.iotparking.app.core.domain.model.SlotStatus
import com.iotparking.app.core.domain.model.VehicleType
import kotlinx.coroutines.flow.Flow
import javax.inject.Inject
import javax.inject.Singleton
import org.json.JSONObject

interface LotRepository {
    fun getAllLotsStream(): Flow<List<Lot>>
    fun getLotStream(lotId: String): Flow<Lot?>
    fun getSlotsStream(lotId: String): Flow<List<Slot>>
}

@Singleton
class LotRepositoryImpl @Inject constructor(
    private val api: ParkingApiClient
) : LotRepository {

    override fun getAllLotsStream(): Flow<List<Lot>> = api.pollingFlow("lots") {
        api.get("/api/v1/lots").items().map(::mapLot)
    }

    override fun getLotStream(lotId: String): Flow<Lot?> = api.pollingFlow("lot $lotId") {
        try {
            mapLot(api.get("/api/v1/lots/${lotId.urlPathSegment()}"))
        } catch (error: ParkingApiException) {
            if (error.httpStatus == 404) null else throw error
        }
    }

    override fun getSlotsStream(lotId: String): Flow<List<Slot>> = api.pollingFlow("slots $lotId") {
        api.get("/api/v1/lots/${lotId.urlPathSegment()}/slots").items().map(::mapSlot)
    }

    private fun mapLot(data: JSONObject): Lot {
        val vehicleTypes = data.stringList("vehicleTypes").map {
            if (it.equals("motorbike", ignoreCase = true)) VehicleType.MOTORBIKE else VehicleType.CAR
        }.ifEmpty { listOf(VehicleType.CAR) }
        return Lot(
            id = data.stringValue("id"),
            name = data.stringValue("name"),
            address = data.stringValue("address"),
            latitude = data.optDouble("latitude", 0.0),
            longitude = data.optDouble("longitude", 0.0),
            photos = data.stringList("photos"),
            isLive = data.booleanValue("isLive"),
            deviceId = data.nullableString("deviceId"),
            deviceOnline = data.booleanValue("deviceOnline"),
            totalSlots = data.intValue("totalSlots", 4),
            availableSlots = data.intValue("availableSlots"),
            pricePerBlock = data.longValue("pricePerBlock", 5_000),
            blockMinutes = data.intValue("blockMinutes", 30),
            graceMinutes = data.intValue("graceMinutes"),
            depositAmount = data.longValue("depositAmount"),
            freeCancelMinutes = data.intValue("freeCancelMinutes", 2),
            holdDurationMinutes = data.intValue("holdDurationMinutes", 15),
            maxExtendCount = data.intValue("maxExtendCount", 1),
            vehicleTypes = vehicleTypes,
            hasRoof = data.booleanValue("hasRoof"),
            hasEv = data.booleanValue("hasEv"),
            openHours = data.stringValue("openHours", "24/7"),
            rating = data.optDouble("rating", 4.5).toFloat(),
            ratingCount = data.intValue("ratingCount", 10)
        )
    }

    private fun mapSlot(data: JSONObject): Slot {
        val status = when (data.stringValue("status").uppercase()) {
            "OCCUPIED" -> SlotStatus.OCCUPIED
            "RESERVED" -> SlotStatus.RESERVED
            else -> SlotStatus.AVAILABLE
        }
        return Slot(
            id = data.stringValue("id"),
            zone = data.stringValue("zone", "A"),
            sensorOccupied = data.booleanValue("sensorOccupied"),
            status = status,
            reservationId = data.nullableString("reservationId"),
            sessionId = data.nullableString("sessionId"),
            updatedAt = data.longValue("updatedAt")
        )
    }
}

internal fun String.urlPathSegment(): String =
    java.net.URLEncoder.encode(this, Charsets.UTF_8.name()).replace("+", "%20")
