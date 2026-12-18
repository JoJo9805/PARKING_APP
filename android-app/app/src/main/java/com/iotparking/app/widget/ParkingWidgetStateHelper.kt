package com.iotparking.app.widget

import android.content.Context
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.state.updateAppWidgetState
import com.iotparking.app.core.domain.model.Reservation
import com.iotparking.app.core.domain.model.Session

object ParkingWidgetStateHelper {

    val KEY_WIDGET_MODE = stringPreferencesKey("widget_mode") // "IDLE", "RESERVATION", "SESSION", "EXIT_REQUESTED", "EXIT_WAITING"
    val KEY_LOT_NAME = stringPreferencesKey("widget_lot_name")
    val KEY_SLOT_CODE = stringPreferencesKey("widget_slot_code")
    val KEY_TIME_INFO = stringPreferencesKey("widget_time_info")
    val KEY_SESSION_ID = stringPreferencesKey("widget_session_id")
    val KEY_BIOMETRIC_ENABLED = booleanPreferencesKey("widget_biometric_enabled")
    val KEY_LOCALE = stringPreferencesKey("widget_locale")

    suspend fun updateState(
        context: Context,
        mode: String,
        lotName: String = "",
        slotCode: String = "",
        timeInfo: String = "",
        sessionId: String = "",
        biometricEnabled: Boolean = true,
        locale: String = "vi"
    ) {
        val manager = GlanceAppWidgetManager(context)
        val glanceIds = manager.getGlanceIds(ParkingGlanceWidget::class.java)

        glanceIds.forEach { glanceId ->
            var changed = false
            updateAppWidgetState(context, glanceId) { prefs ->
                if (prefs[KEY_WIDGET_MODE] != mode) {
                    prefs[KEY_WIDGET_MODE] = mode
                    changed = true
                }
                if ((prefs[KEY_LOT_NAME] ?: "") != lotName) {
                    prefs[KEY_LOT_NAME] = lotName
                    changed = true
                }
                if ((prefs[KEY_SLOT_CODE] ?: "") != slotCode) {
                    prefs[KEY_SLOT_CODE] = slotCode
                    changed = true
                }
                if ((prefs[KEY_TIME_INFO] ?: "") != timeInfo) {
                    prefs[KEY_TIME_INFO] = timeInfo
                    changed = true
                }
                if ((prefs[KEY_SESSION_ID] ?: "") != sessionId) {
                    prefs[KEY_SESSION_ID] = sessionId
                    changed = true
                }
                if ((prefs[KEY_BIOMETRIC_ENABLED] ?: true) != biometricEnabled) {
                    prefs[KEY_BIOMETRIC_ENABLED] = biometricEnabled
                    changed = true
                }
                if ((prefs[KEY_LOCALE] ?: "vi") != locale) {
                    prefs[KEY_LOCALE] = locale
                    changed = true
                }
            }
            if (changed) {
                ParkingGlanceWidget().update(context, glanceId)
            }
        }
    }
}

