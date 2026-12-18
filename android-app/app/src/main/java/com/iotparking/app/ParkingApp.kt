package com.iotparking.app

import android.app.Application
import androidx.hilt.work.HiltWorkerFactory
import androidx.work.Configuration
import com.iotparking.app.core.notification.NotificationChannels
import dagger.hilt.android.HiltAndroidApp
import org.osmdroid.config.Configuration as OsmConfiguration
import java.io.File
import javax.inject.Inject

/**
 * Lớp Application chính của IOT Parking App.
 * Khởi tạo Hilt, các kênh thông báo và WorkManager.
 */
@HiltAndroidApp
class ParkingApp : Application(), Configuration.Provider {

    @Inject
    lateinit var workerFactory: HiltWorkerFactory

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder()
            .setWorkerFactory(workerFactory)
            .build()

    override fun onCreate() {
        super.onCreate()
        // Khởi tạo cấu hình OpenStreetMap (osmdroid) dùng cacheDir nội bộ
        val osmConfig = OsmConfiguration.getInstance()
        osmConfig.userAgentValue = packageName
        val osmBase = File(cacheDir, "osmdroid")
        osmConfig.osmdroidBasePath = osmBase
        osmConfig.osmdroidTileCache = File(osmBase, "tiles")

        // Khởi tạo các notification channel
        NotificationChannels.createAll(this)
    }
}

