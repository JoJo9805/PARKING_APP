package com.iotparking.app.core.data.repository

import com.iotparking.app.core.domain.PlateUtils
import com.iotparking.app.core.domain.model.Vehicle
import com.iotparking.app.core.domain.model.VehicleType
import kotlinx.coroutines.flow.Flow
import javax.inject.Inject
import javax.inject.Singleton
import org.json.JSONObject

interface VehicleRepository {
    fun getVehiclesStream(uid: String): Flow<List<Vehicle>>
    suspend fun addVehicle(plateDisplay: String, type: VehicleType, nickname: String, setDefault: Boolean): Result<Unit>
    suspend fun removeVehicle(plateNormalized: String): Result<Unit>
}

@Singleton
class VehicleRepositoryImpl @Inject constructor(
    private val api: ParkingApiClient,
    private val cloudFunctionRepository: CloudFunctionRepository
) : VehicleRepository {

    override fun getVehiclesStream(uid: String): Flow<List<Vehicle>> =
        api.pollingFlow("vehicles") {
            api.get("/api/v1/vehicles/me").items().map { data ->
                val plate = data.stringValue("plateNormalized")
                Vehicle(
                    plateNormalized = plate,
                    plateDisplay = data.stringValue("plateDisplay", PlateUtils.formatDisplay(plate)),
                    type = if (data.stringValue("type").equals("motorbike", true)) {
                        VehicleType.MOTORBIKE
                    } else {
                        VehicleType.CAR
                    },
                    nickname = data.stringValue("nickname"),
                    ownerUid = uid,
                    createdAt = data.longValue("createdAt")
                )
            }
        }

    override suspend fun addVehicle(
        plateDisplay: String,
        type: VehicleType,
        nickname: String,
        setDefault: Boolean
    ): Result<Unit> =
        cloudFunctionRepository.addVehicle(
            plateDisplay,
            if (type == VehicleType.MOTORBIKE) "motorbike" else "car",
            nickname,
            setDefault
        ).map { }

    override suspend fun removeVehicle(plateNormalized: String): Result<Unit> =
        cloudFunctionRepository.removeVehicle(plateNormalized).map { }
}
