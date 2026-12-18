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

            val openAppIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                if ((mode == "EXIT_WAITING" || mode == "EXIT_REQUESTED" || mode == "SESSION") && sessionId.isNotBlank()) {
                    putExtra("navigate_to", "active_session")
                    putExtra("session_id", sessionId)
                }
            }

            val confirmOrRequestExitIntent = Intent(context, ActionReceiver::class.java).apply {
                action = ActionReceiver.ACTION_CONFIRM_EXIT
                data = Uri.parse("iotparking://widget/confirm_exit/$sessionId")
                putExtra(ActionReceiver.EXTRA_SESSION_ID, sessionId)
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
                                            text = "CHỜ LỆNH RA CỔNG",
                                            style = TextStyle(color = ColorProvider(Color(0xFFDC2626)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                        )
                                    }
                                    Spacer(modifier = GlanceModifier.defaultWeight())
                                    if (sessionId.isNotBlank()) {
                                        Box(
                                            modifier = GlanceModifier
                                                .background(ImageProvider(R.drawable.widget_btn_danger))
                                                .clickable(actionSendBroadcast(confirmOrRequestExitIntent))
                                                .padding(horizontal = 12.dp, vertical = 5.dp)
                                        ) {
                                            Text(
                                                text = "Mở cổng",
                                                style = TextStyle(color = ColorProvider(Color(0xFFFFFFFF)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                            )
                                        }
                                    }
                                }
                                Spacer(modifier = GlanceModifier.height(6.dp))
                                Text(
                                    text = lotName.ifBlank { "Xe đang chờ tại Cổng RA" },
                                    maxLines = 1,
                                    style = TextStyle(color = ColorProvider(Color(0xFF0F172A)), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                                )
                                Spacer(modifier = GlanceModifier.height(2.dp))
                                if (slotCode.isNotBlank()) {
                                    Text(
                                        text = "Biển số: $slotCode",
                                        style = TextStyle(color = ColorProvider(Color(0xFF475569)), fontSize = 12.sp)
                                    )
                                    Spacer(modifier = GlanceModifier.height(2.dp))
                                }
                                Text(
                                    text = timeInfo.ifBlank { "Chưa có lệnh ra • Bấm Mở cổng" },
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
                                            text = "LỆNH RA CỔNG",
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
                                                text = "Hủy lệnh",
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
                                        text = "Biển số: $slotCode",
                                        style = TextStyle(color = ColorProvider(Color(0xFF475569)), fontSize = 12.sp)
                                    )
                                    Spacer(modifier = GlanceModifier.height(2.dp))
                                }
                                Text(
                                    text = timeInfo.ifBlank { "Lệnh ra hiệu lực 5 phút • Lái xe ra Cổng RA" },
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
                                        text = "ĐANG GIỮ CHỖ",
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
                                            text = "Biển số: $slotCode",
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
                                            text = "XE ĐANG ĐỖ",
                                            style = TextStyle(color = ColorProvider(Color(0xFF15803D)), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                        )
                                    }
                                    Spacer(modifier = GlanceModifier.defaultWeight())
                                    if (sessionId.isNotBlank()) {
                                        Box(
                                            modifier = GlanceModifier
                                                .background(ImageProvider(R.drawable.widget_btn_primary))
                                                .clickable(actionSendBroadcast(confirmOrRequestExitIntent))
                                                .padding(horizontal = 10.dp, vertical = 5.dp)
                                        ) {
                                            Text(
                                                text = "Xin ra bãi",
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
                                        text = "Biển số: $slotCode",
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
                                    text = "Không có xe đang đỗ",
                                    style = TextStyle(color = ColorProvider(Color(0xFF0F172A)), fontSize = 15.sp, fontWeight = FontWeight.Bold)
                                )
                                Spacer(modifier = GlanceModifier.height(4.dp))
                                Text(
                                    text = "Chạm để tìm bãi đỗ xe",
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

