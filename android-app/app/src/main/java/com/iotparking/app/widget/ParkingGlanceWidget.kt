package com.iotparking.app.widget

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.ImageProvider
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.action.actionSendBroadcast
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.currentState
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import com.iotparking.app.MainActivity
import com.iotparking.app.R
import com.iotparking.app.core.i18n.trLocale
import com.iotparking.app.core.notification.ActionReceiver

class ParkingGlanceWidget : GlanceAppWidget() {

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            val prefs = currentState<Preferences>()
            val mode = prefs[ParkingWidgetStateHelper.KEY_WIDGET_MODE] ?: "IDLE"
            val lotName = prefs[ParkingWidgetStateHelper.KEY_LOT_NAME] ?: ""
            val slotCode = prefs[ParkingWidgetStateHelper.KEY_SLOT_CODE] ?: ""
            val timeInfo = prefs[ParkingWidgetStateHelper.KEY_TIME_INFO] ?: ""
            val sessionId = prefs[ParkingWidgetStateHelper.KEY_SESSION_ID] ?: ""
            val biometricEnabled = prefs[ParkingWidgetStateHelper.KEY_BIOMETRIC_ENABLED] ?: true
            val locale = prefs[ParkingWidgetStateHelper.KEY_LOCALE] ?: "vi"

            val openAppIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                if ((mode == "EXIT_WAITING" || mode == "EXIT_REQUESTED" || mode == "SESSION") && sessionId.isNotBlank()) {
                    putExtra("navigate_to", "active_session")
                    putExtra("session_id", sessionId)
                }
            }

            val biometricConfirmExitIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                data = Uri.parse("iotparking://widget/biometric_exit/$sessionId")
                putExtra("navigate_to", "active_session")
                putExtra("session_id", sessionId)
                putExtra("biometric_confirm_exit_session_id", sessionId)
            }

            val confirmOrRequestExitIntent = Intent(context, ActionReceiver::class.java).apply {
                action = ActionReceiver.ACTION_CONFIRM_EXIT
                data = Uri.parse("iotparking://widget/confirm_exit/$sessionId")
                putExtra(ActionReceiver.EXTRA_SESSION_ID, sessionId)
            }

            val exitButtonAction = if (biometricEnabled) {
                actionStartActivity(biometricConfirmExitIntent)
            } else {
                actionSendBroadcast(confirmOrRequestExitIntent)
            }

            val cancelExitIntent = Intent(context, ActionReceiver::class.java).apply {
                action = ActionReceiver.ACTION_CANCEL_EXIT
                data = Uri.parse("iotparking://widget/cancel_exit/$sessionId")
                putExtra(ActionReceiver.EXTRA_SESSION_ID, sessionId)
            }

            val cardBackground = when (mode) {
                "EXIT_WAITING" -> R.drawable.widget_bg_exit_waiting
                "EXIT_REQUESTED" -> R.drawable.widget_bg_exit_requested
                else -> R.drawable.widget_bg_clean_light
            }

            GlanceTheme {
                Box(
                    modifier = GlanceModifier
                        .fillMaxSize()
                        .background(ImageProvider(cardBackground))
                        .padding(14.dp)
                        .clickable(actionStartActivity(openAppIntent)),
                    contentAlignment = Alignment.CenterStart
                ) {
                    when (mode) {
                        "EXIT_WAITING" -> {
                            Column(modifier = GlanceModifier.fillMaxWidth()) {
                                Row(
                                    modifier = GlanceModifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Box(
                                        modifier = GlanceModifier
                                            .background(ImageProvider(R.drawable.widget_badge_exit_waiting))
                                            .padding(horizontal = 10.dp, vertical = 4.dp)
                                    ) {
                                        Text(
                                            text = trLocale(locale, "CHỜ LỆNH RA CỔNG", "WAITING AT EXIT"),
                                            style = TextStyle(color = ColorProvider(Color(0xFFDC2626)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                        )
                                    }
                                    Spacer(modifier = GlanceModifier.defaultWeight())
                                    if (sessionId.isNotBlank()) {
                                        Box(
                                            modifier = GlanceModifier
                                                .background(ImageProvider(R.drawable.widget_btn_danger))
                                                .clickable(exitButtonAction)
                                                .padding(horizontal = 12.dp, vertical = 5.dp)
                                        ) {
                                            Text(
                                                text = trLocale(locale, "Mở cổng", "Open gate"),
                                                style = TextStyle(color = ColorProvider(Color(0xFFFFFFFF)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                            )
                                        }
                                    }
                                }
                                Spacer(modifier = GlanceModifier.height(6.dp))
                                Text(
                                    text = lotName.ifBlank { trLocale(locale, "Xe đang chờ tại Cổng RA", "Vehicle waiting at Exit Gate") },
                                    maxLines = 1,
                                    style = TextStyle(color = ColorProvider(Color(0xFF0F172A)), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                                )
                                Spacer(modifier = GlanceModifier.height(2.dp))
                                if (slotCode.isNotBlank()) {
                                    Text(
                                        text = "${trLocale(locale, "Biển số:", "Plate:")} $slotCode",
                                        style = TextStyle(color = ColorProvider(Color(0xFF475569)), fontSize = 12.sp)
                                    )
                                    Spacer(modifier = GlanceModifier.height(2.dp))
                                }
                                Text(
                                    text = timeInfo.ifBlank {
                                        trLocale(locale, "Chưa có lệnh ra • Bấm Mở cổng", "No exit command • Tap Open gate")
                                    },
                                    style = TextStyle(color = ColorProvider(Color(0xFFDC2626)), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                )
                            }
                        }
                        "EXIT_REQUESTED" -> {
                            Column(modifier = GlanceModifier.fillMaxWidth()) {
                                Row(
                                    modifier = GlanceModifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Box(
                                        modifier = GlanceModifier
                                            .background(ImageProvider(R.drawable.widget_badge_exit_requested))
                                            .padding(horizontal = 10.dp, vertical = 4.dp)
                                    ) {
                                        Text(
                                            text = trLocale(locale, "LỆNH RA CỔNG", "EXIT ACTIVE"),
                                            style = TextStyle(color = ColorProvider(Color(0xFF1D4ED8)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                        )
                                    }
                                    Spacer(modifier = GlanceModifier.defaultWeight())
                                    if (sessionId.isNotBlank()) {
                                        Box(
                                            modifier = GlanceModifier
                                                .background(ImageProvider(R.drawable.widget_btn_cancel))
                                                .clickable(actionSendBroadcast(cancelExitIntent))
                                                .padding(horizontal = 10.dp, vertical = 5.dp)
                                        ) {
                                            Text(
                                                text = trLocale(locale, "Hủy lệnh", "Cancel"),
                                                style = TextStyle(color = ColorProvider(Color(0xFF475569)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                            )
                                        }
                                    }
                                }
                                Spacer(modifier = GlanceModifier.height(6.dp))
                                Text(
                                    text = lotName,
                                    maxLines = 1,
                                    style = TextStyle(color = ColorProvider(Color(0xFF0F172A)), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                                )
                                Spacer(modifier = GlanceModifier.height(2.dp))
                                if (slotCode.isNotBlank()) {
                                    Text(
                                        text = "${trLocale(locale, "Biển số:", "Plate:")} $slotCode",
                                        style = TextStyle(color = ColorProvider(Color(0xFF475569)), fontSize = 12.sp)
                                    )
                                    Spacer(modifier = GlanceModifier.height(2.dp))
                                }
                                Text(
                                    text = timeInfo.ifBlank {
                                        trLocale(locale, "Lệnh ra hiệu lực 5 phút • Lái xe ra Cổng RA", "Exit active 5 min • Drive to Exit Gate")
                                    },
                                    style = TextStyle(color = ColorProvider(Color(0xFF15803D)), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                )
                            }
                        }
                        "RESERVATION" -> {
                            Column(modifier = GlanceModifier.fillMaxWidth()) {
                                Box(
                                    modifier = GlanceModifier
                                        .background(ImageProvider(R.drawable.widget_badge_reservation))
                                        .padding(horizontal = 10.dp, vertical = 4.dp)
                                ) {
                                    Text(
                                        text = trLocale(locale, "ĐANG GIỮ CHỖ", "RESERVED"),
                                        style = TextStyle(color = ColorProvider(Color(0xFFB45309)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                    )
                                }
                                Spacer(modifier = GlanceModifier.height(6.dp))
                                Text(
                                    text = lotName,
                                    style = TextStyle(color = ColorProvider(Color(0xFF0F172A)), fontSize = 16.sp, fontWeight = FontWeight.Bold)
                                )
                                Spacer(modifier = GlanceModifier.height(4.dp))
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    if (slotCode.isNotBlank()) {
                                        Text(
                                            text = "${trLocale(locale, "Biển số:", "Plate:")} $slotCode",
                                            style = TextStyle(color = ColorProvider(Color(0xFF475569)), fontSize = 13.sp)
                                        )
                                        Spacer(modifier = GlanceModifier.width(12.dp))
                                    }
                                    Text(
                                        text = timeInfo,
                                        style = TextStyle(color = ColorProvider(Color(0xFF1D4ED8)), fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                    )
                                }
                            }
                        }
                        "SESSION" -> {
                            Column(modifier = GlanceModifier.fillMaxWidth()) {
                                Row(
                                    modifier = GlanceModifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Box(
                                        modifier = GlanceModifier
                                            .background(ImageProvider(R.drawable.widget_badge_session))
                                            .padding(horizontal = 10.dp, vertical = 4.dp)
                                    ) {
                                        Text(
                                            text = trLocale(locale, "XE ĐANG ĐỖ", "PARKING"),
                                            style = TextStyle(color = ColorProvider(Color(0xFF15803D)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                        )
                                    }
                                    Spacer(modifier = GlanceModifier.defaultWeight())
                                    if (sessionId.isNotBlank()) {
                                        Box(
                                            modifier = GlanceModifier
                                                .background(ImageProvider(R.drawable.widget_btn_primary))
                                                .clickable(exitButtonAction)
                                                .padding(horizontal = 10.dp, vertical = 5.dp)
                                        ) {
                                            Text(
                                                text = trLocale(locale, "Xin ra bãi", "Exit now"),
                                                style = TextStyle(color = ColorProvider(Color(0xFFFFFFFF)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                            )
                                        }
                                    }
                                }
                                Spacer(modifier = GlanceModifier.height(6.dp))
                                Text(
                                    text = lotName,
                                    maxLines = 1,
                                    style = TextStyle(color = ColorProvider(Color(0xFF0F172A)), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                                )
                                Spacer(modifier = GlanceModifier.height(2.dp))
                                if (slotCode.isNotBlank()) {
                                    Text(
                                        text = "${trLocale(locale, "Biển số:", "Plate:")} $slotCode",
                                        style = TextStyle(color = ColorProvider(Color(0xFF475569)), fontSize = 12.sp)
                                    )
                                    Spacer(modifier = GlanceModifier.height(2.dp))
                                }
                                if (timeInfo.isNotBlank()) {
                                    Text(
                                        text = timeInfo,
                                        style = TextStyle(color = ColorProvider(Color(0xFF1D4ED8)), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                    )
                                }
                            }
                        }
                        else -> {
                            Column(modifier = GlanceModifier.fillMaxWidth()) {
                                Box(
                                    modifier = GlanceModifier
                                        .background(ImageProvider(R.drawable.widget_badge_idle))
                                        .padding(horizontal = 10.dp, vertical = 4.dp)
                                ) {
                                    Text(
                                        text = "IOT SMART PARKING",
                                        style = TextStyle(color = ColorProvider(Color(0xFF1E40AF)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                    )
                                }
                                Spacer(modifier = GlanceModifier.height(6.dp))
                                Text(
                                    text = trLocale(locale, "Không có xe đang đỗ", "No active session"),
                                    style = TextStyle(color = ColorProvider(Color(0xFF0F172A)), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                                )
                                Spacer(modifier = GlanceModifier.height(4.dp))
                                Text(
                                    text = trLocale(locale, "Chạm để tìm bãi đỗ xe", "Tap to find parking"),
                                    style = TextStyle(color = ColorProvider(Color(0xFF475569)), fontSize = 12.sp)
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

