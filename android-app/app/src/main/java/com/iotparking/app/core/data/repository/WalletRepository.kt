package com.iotparking.app.core.data.repository

import com.iotparking.app.core.domain.model.Transaction
import com.iotparking.app.core.domain.model.TransactionType
import kotlinx.coroutines.flow.Flow
import javax.inject.Inject
import javax.inject.Singleton

interface WalletRepository {
    fun getTransactionsStream(uid: String): Flow<List<Transaction>>
    suspend fun topUpWallet(amount: Long, methodId: String?): Result<Map<String, Any?>>
}

@Singleton
class WalletRepositoryImpl @Inject constructor(
    private val api: ParkingApiClient,
    private val cloudFunctionRepository: CloudFunctionRepository
) : WalletRepository {

    override fun getTransactionsStream(uid: String): Flow<List<Transaction>> =
        api.pollingFlow("wallet transactions") {
            api.get("/api/v1/transactions/me").items().map { data ->
                val type = when (data.stringValue("type").uppercase()) {
                    "RESERVATION_DEPOSIT" -> TransactionType.RESERVATION_DEPOSIT
                    "DEPOSIT_REFUND" -> TransactionType.DEPOSIT_REFUND
                    "DEPOSIT_EXCESS_REFUND" -> TransactionType.DEPOSIT_EXCESS_REFUND
                    "PARKING_FEE" -> TransactionType.PARKING_FEE
                    "ADJUSTMENT" -> TransactionType.ADJUSTMENT
                    else -> TransactionType.TOPUP
                }
                Transaction(
                    id = data.stringValue("id"),
                    uid = uid,
                    type = type,
                    amount = data.longValue("amount"),
                    balanceAfter = data.longValue("balanceAfter"),
                    sessionId = data.nullableString("sessionId"),
                    reservationId = data.nullableString("reservationId"),
                    methodLabel = data.nullableString("methodLabel"),
                    invoiceNo = data.nullableString("invoiceNo"),
                    description = data.nullableString("description"),
                    createdAt = data.longValue("createdAt")
                )
            }
        }

    override suspend fun topUpWallet(
        amount: Long,
        methodId: String?
    ): Result<Map<String, Any?>> =
        cloudFunctionRepository.topUpWallet(amount, methodId)
}
