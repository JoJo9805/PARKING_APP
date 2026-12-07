package com.iotparking.app.core.data.repository

import android.util.Log
import com.google.firebase.auth.FirebaseAuth
import com.iotparking.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import javax.inject.Inject
import javax.inject.Singleton

class ParkingApiException(
    val httpStatus: Int,
    val errorCode: String,
    override val message: String
) : Exception(message)

@Singleton
class ParkingApiClient @Inject constructor(
    private val firebaseAuth: FirebaseAuth
) {
    private val baseUrl = BuildConfig.PARKING_API_BASE_URL.trimEnd('/')

    suspend fun get(path: String): JSONObject = request("GET", path)

    suspend fun post(path: String, body: JSONObject = JSONObject(), idempotencyKey: String? = null): JSONObject =
        request("POST", path, body, idempotencyKey)

    suspend fun put(path: String, body: JSONObject = JSONObject()): JSONObject =
        request("PUT", path, body)

    suspend fun patch(path: String, body: JSONObject = JSONObject()): JSONObject =
        request("PATCH", path, body)

    suspend fun delete(path: String, body: JSONObject? = null): JSONObject =
        request("DELETE", path, body)

    fun <T> pollingFlow(
        label: String,
        intervalMillis: Long = 5_000,
        fetch: suspend () -> T
    ): Flow<T> = flow {
        while (true) {
            try {
                emit(fetch())
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (error: Exception) {
                Log.e("ParkingApiClient", "$label request failed; retrying.", error)
            }
            delay(intervalMillis)
        }
    }

    suspend fun request(
        method: String,
        path: String,
        body: JSONObject? = null,
        idempotencyKey: String? = null
    ): JSONObject {
        val user = firebaseAuth.currentUser
            ?: throw ParkingApiException(401, "UNAUTHENTICATED", "Vui lòng đăng nhập.")
        val token = user.getIdToken(false).await().token
            ?: throw ParkingApiException(401, "UNAUTHENTICATED", "Không thể lấy token đăng nhập.")
        val safePath = if (path.startsWith("/")) path else "/$path"

        return withContext(Dispatchers.IO) {
            val connection = (URL("$baseUrl$safePath").openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 10_000
                readTimeout = 15_000
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                idempotencyKey?.let { setRequestProperty("Idempotency-Key", it) }
                if (body != null) doOutput = true
            }
            try {
                if (body != null) {
                    connection.outputStream.use { stream ->
                        stream.write(body.toString().toByteArray(Charsets.UTF_8))
                    }
                }
                val status = connection.responseCode
                val stream = if (status in 200..299) connection.inputStream else connection.errorStream
                val response = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                if (status !in 200..299) {
                    val error = runCatching { JSONObject(response) }.getOrNull()
                    throw ParkingApiException(
                        status,
                        error?.optString("code")?.takeIf(String::isNotBlank) ?: "HTTP_$status",
                        error?.optString("message")?.takeIf(String::isNotBlank)
                            ?: "Yêu cầu thất bại (HTTP $status)."
                    )
                }
                if (response.isBlank()) JSONObject() else JSONObject(response)
            } finally {
                connection.disconnect()
            }
        }
    }
}

internal fun JSONObject.items(name: String = "items"): List<JSONObject> {
    val array = optJSONArray(name) ?: JSONArray()
    return List(array.length()) { index -> array.optJSONObject(index) ?: JSONObject() }
}

internal fun JSONObject.longValue(key: String, default: Long = 0L): Long =
    when (val value = opt(key)) {
        is Number -> value.toLong()
        is String -> value.toLongOrNull() ?: default
        else -> default
    }

internal fun JSONObject.nullableLong(key: String): Long? =
    if (isNull(key) || !has(key)) null else longValue(key)

internal fun JSONObject.intValue(key: String, default: Int = 0): Int =
    longValue(key, default.toLong()).toInt()

internal fun JSONObject.stringValue(key: String, default: String = ""): String =
    if (isNull(key) || !has(key)) default else optString(key, default)

internal fun JSONObject.nullableString(key: String): String? =
    if (isNull(key) || !has(key)) null else optString(key)

internal fun JSONObject.booleanValue(key: String, default: Boolean = false): Boolean =
    if (isNull(key) || !has(key)) default else optBoolean(key, default)

internal fun JSONObject.stringList(key: String): List<String> {
    val array = optJSONArray(key) ?: return emptyList()
    return List(array.length()) { index -> array.optString(index) }
}

internal fun JSONObject.toValueMap(): Map<String, Any?> {
    val result = mutableMapOf<String, Any?>()
    val keys = keys()
    while (keys.hasNext()) {
        val key = keys.next()
        val value = opt(key)
        result[key] = when (value) {
            JSONObject.NULL -> null
            is JSONObject -> value.toValueMap()
            is JSONArray -> List(value.length()) { index ->
                when (val item = value.opt(index)) {
                    JSONObject.NULL -> null
                    is JSONObject -> item.toValueMap()
                    else -> item
                }
            }
            else -> value
        }
    }
    return result
}
