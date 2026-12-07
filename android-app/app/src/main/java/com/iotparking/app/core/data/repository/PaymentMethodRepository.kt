package com.iotparking.app.core.data.repository

import com.iotparking.app.core.domain.model.PaymentMethod
import kotlinx.coroutines.flow.Flow
import javax.inject.Inject
import javax.inject.Singleton
import org.json.JSONObject

interface PaymentMethodRepository {
    fun getPaymentMethodsStream(uid: String): Flow<List<PaymentMethod>>
    suspend fun addPaymentMethod(uid: String, brand: String, last4: String, holderName: String, isDefault: Boolean): Result<Unit>
    suspend fun deletePaymentMethod(uid: String, id: String): Result<Unit>
    suspend fun setDefaultPaymentMethod(uid: String, id: String): Result<Unit>
}

@Singleton
class PaymentMethodRepositoryImpl @Inject constructor(
    private val api: ParkingApiClient
) : PaymentMethodRepository {

    override fun getPaymentMethodsStream(uid: String): Flow<List<PaymentMethod>> =
        api.pollingFlow("payment methods") {
            api.get("/api/v1/payment-methods/me").items().map { data ->
                PaymentMethod(
                    id = data.stringValue("id"),
                    brand = data.stringValue("brand", "Visa"),
                    last4 = data.stringValue("last4", "0000"),
                    holderName = data.stringValue("holderName"),
                    isDefault = data.booleanValue("isDefault"),
                    createdAt = data.longValue("createdAt")
                )
            }
        }

    override suspend fun addPaymentMethod(
        uid: String,
        brand: String,
        last4: String,
        holderName: String,
        isDefault: Boolean
    ): Result<Unit> = apiResult {
        api.post(
            "/api/v1/payment-methods",
            JSONObject()
                .put("brand", brand)
                .put("last4", last4)
                .put("holderName", holderName)
                .put("isDefault", isDefault)
        )
    }

    override suspend fun deletePaymentMethod(uid: String, id: String): Result<Unit> =
        apiResult { api.delete("/api/v1/payment-methods/${id.urlPathSegment()}") }

    override suspend fun setDefaultPaymentMethod(uid: String, id: String): Result<Unit> =
        apiResult { api.put("/api/v1/payment-methods/${id.urlPathSegment()}/default") }
}
