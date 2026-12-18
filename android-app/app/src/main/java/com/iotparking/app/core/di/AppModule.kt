package com.iotparking.app.core.di

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.preferencesDataStore
import com.google.firebase.auth.FirebaseAuth
import com.iotparking.app.BuildConfig
import com.iotparking.app.core.network.ConnectivityManagerNetworkMonitor
import com.iotparking.app.core.network.NetworkMonitor
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "parking_preferences")

@Module
@InstallIn(SingletonComponent::class)
object AppModule {

    /**
     * Địa chỉ IP của máy host chạy Firebase Emulator:
     * - "10.0.2.2": Mặc định cho máy ảo Android Studio (Android Virtual Device - AVD)
     * - "192.168.x.x": Thay bằng IP LAN máy tính nếu chạy trên điện thoại thật kết nối cùng WiFi
     */
    const val EMULATOR_HOST = "10.0.2.2"

    @Provides
    @Singleton
    fun provideDataStore(@ApplicationContext context: Context): DataStore<Preferences> {
        return context.dataStore
    }

    @Provides
    @Singleton
    fun provideFirebaseAuth(): FirebaseAuth {
        val auth = FirebaseAuth.getInstance()
        if (BuildConfig.USE_FIREBASE_AUTH_EMULATOR) {
            try {
                auth.useEmulator(BuildConfig.FIREBASE_AUTH_EMULATOR_HOST, 9099)
            } catch (e: Exception) {
                // Đã khởi tạo emulator trước đó
            }
        }
        return auth
    }

    @Provides
    @Singleton
    fun provideNetworkMonitor(networkMonitor: ConnectivityManagerNetworkMonitor): NetworkMonitor {
        return networkMonitor
    }
}

