package com.iotparking.app.feature.session

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ExitToApp
import androidx.compose.material.icons.filled.AccessTime
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.ArrowForward
import androidx.compose.material.icons.filled.AttachMoney
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.DirectionsCar
import androidx.compose.material.icons.filled.Timer
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.iotparking.app.R
import com.iotparking.app.core.designsystem.component.EmptyState
import com.iotparking.app.core.designsystem.component.ErrorDialog
import com.iotparking.app.core.designsystem.component.LoadingOverlay
import com.iotparking.app.core.designsystem.component.ParkingPrimaryButton
import com.iotparking.app.core.designsystem.component.ParkingSecondaryButton
import com.iotparking.app.core.designsystem.theme.SuccessGreen
import com.iotparking.app.core.designsystem.theme.WarningAmber
import com.iotparking.app.core.i18n.LocalAppLocale
import com.iotparking.app.core.i18n.tr
import com.iotparking.app.core.i18n.trLocale
import com.iotparking.app.core.security.BiometricAuthHelper
import com.iotparking.app.core.security.LocalBiometricEnabled

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionScreen(
    viewModel: SessionViewModel,
    onNavigateBack: () -> Unit,
    onNavigateToInvoice: (String) -> Unit = {}
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val biometricEnabled = LocalBiometricEnabled.current
    val locale = LocalAppLocale.current
    val session = uiState.session
    var showConfirmExitDialog by remember { mutableStateOf(false) }
    var biometricError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(uiState.completedSessionIdForInvoice) {
        val completedId = uiState.completedSessionIdForInvoice ?: return@LaunchedEffect
        viewModel.consumeCompletedSessionNavigation()
        onNavigateToInvoice(completedId)
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.active_session_title)) },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                }
            )
        }
    ) { paddingValues ->
        if (session == null) {
            EmptyState(
                title = tr("Không có xe đang đỗ", "No Active Parking Session"),
                description = tr(
                    "Hiện tại bạn không có phiên đỗ xe nào đang hoạt động.",
                    "You currently have no active parking session."
                ),
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues),
                action = {
                    ParkingPrimaryButton(
                        text = tr("Quay lại", "Go Back"),
                        onClick = onNavigateBack,
                        modifier = Modifier.width(160.dp)
                    )
                }
            )
        } else {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues)
                    .padding(16.dp)
                    .verticalScroll(rememberScrollState()),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                // Biển số + Bãi đỗ Header Card
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.5f))
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.DirectionsCar,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(32.dp)
                        )
                        Spacer(modifier = Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = session.plateDisplay,
                                style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
                                color = MaterialTheme.colorScheme.primary
                            )
                            Text(
                                text = session.lotName,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onPrimaryContainer
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.height(16.dp))

                // Chronometer: Đồng hồ đếm thời gian đỗ xe
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(20.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(20.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.AccessTime, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                            Spacer(modifier = Modifier.width(6.dp))
                            Text(
                                text = tr("THỜI GIAN ĐÃ ĐỖ", "PARKING DURATION"),
                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                                color = MaterialTheme.colorScheme.primary
                            )
                        }
                        Spacer(modifier = Modifier.height(8.dp))

                        val hours = uiState.elapsedSeconds / 3600
                        val mins = (uiState.elapsedSeconds % 3600) / 60
                        val secs = uiState.elapsedSeconds % 60
                        val timeFormatted = String.format("%02d:%02d:%02d", hours, mins, secs)

                        Text(
                            text = timeFormatted,
                            style = MaterialTheme.typography.displayLarge.copy(
                                fontWeight = FontWeight.Bold,
                                fontSize = 42.sp
                            ),
                            color = MaterialTheme.colorScheme.onSurface
                        )

                        Spacer(modifier = Modifier.height(16.dp))

                        // Real-time temporary fee
                        val feeResult = uiState.feeResult
                        val calculatingText = tr("Đang tính...", "Calculating...")
                        val feeText = feeResult?.let { "${it.fee}đ" } ?: calculatingText

                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f))
                                .padding(horizontal = 16.dp, vertical = 12.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Default.AttachMoney, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(text = tr("Phí tạm tính:", "Estimated fee:"))
                            }
                            Text(
                                text = feeText,
                                style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
                                color = MaterialTheme.colorScheme.primary
                            )
                        }

                        // Deposit deduction & excess refund display
                        if (feeResult != null && feeResult.depositApplied > 0) {
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    text = tr("Đã khấu trừ cọc:", "Deposit applied:"),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                                Text(
                                    text = "-${feeResult.depositApplied}đ",
                                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Bold),
                                    color = MaterialTheme.colorScheme.primary
                                )
                            }
                            if (feeResult.depositRefund > 0) {
                                Spacer(modifier = Modifier.height(4.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween
                                ) {
                                    Text(
                                        text = tr("Hoàn cọc dư (dự kiến):", "Estimated deposit refund:"),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = SuccessGreen
                                    )
                                    Text(
                                        text = "+${feeResult.depositRefund}đ",
                                        style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Bold),
                                        color = SuccessGreen
                                    )
                                }
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(16.dp))

                // Thẻ gửi yêu cầu ra khỏi bãi (Hiệu lực 5 phút hoặc tự mở ngay khi xe đang chờ ở Cổng RA)
                val exitCardColor = when {
                    uiState.isExitRequestActive -> SuccessGreen.copy(alpha = 0.12f)
                        .compositeOver(MaterialTheme.colorScheme.surface)
                    uiState.isWaitingAtExitGate -> WarningAmber.copy(alpha = 0.14f)
                        .compositeOver(MaterialTheme.colorScheme.surface)
                    else -> MaterialTheme.colorScheme.surface
                }
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    color = exitCardColor,
                    shadowElevation = if (uiState.isExitRequestActive || uiState.isWaitingAtExitGate) 0.dp else 2.dp
                ) {
                    Column(modifier = Modifier.padding(16.dp)) {
                        if (uiState.isExitRequestActive) {
                            val remMin = uiState.exitRequestRemainingSeconds / 60
                            val remSec = uiState.exitRequestRemainingSeconds % 60
                            val remFormatted = String.format("%02d:%02d", remMin, remSec)

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(
                                        imageVector = Icons.Default.CheckCircle,
                                        contentDescription = null,
                                        tint = SuccessGreen
                                    )
                                    Spacer(modifier = Modifier.width(8.dp))
                                    Text(
                                        text = tr("Đã gửi yêu cầu ra bãi", "Exit request sent"),
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                                        color = SuccessGreen
                                    )
                                }
                                Text(
                                    text = tr("Còn $remFormatted", "$remFormatted left"),
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                                    color = SuccessGreen
                                )
                            }
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = tr(
                                    "Mời lái xe đến Cổng RA để camera quét biển số và mở barie tự động.",
                                    "Please drive to the Exit Gate for license plate scanning and automatic barrier opening."
                                ),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                            Spacer(modifier = Modifier.height(12.dp))
                            ParkingSecondaryButton(
                                text = tr("Hủy yêu cầu ra", "Cancel exit request"),
                                onClick = { viewModel.cancelExitRequest() },
                                modifier = Modifier.fillMaxWidth()
                            )
                        } else if (uiState.isWaitingAtExitGate) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.ExitToApp,
                                    contentDescription = null,
                                    tint = WarningAmber
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = tr("Xe đang chờ tại Cổng RA!", "Vehicle waiting at Exit Gate!"),
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold),
                                    color = WarningAmber
                                )
                            }
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = tr(
                                    "Camera Cổng RA đã nhận diện xe nhưng chưa có lệnh ra. Bấm nút bên dưới để xác nhận và tự động mở barie ngay lập tức.",
                                    "The Exit Gate camera detected your vehicle without an exit command. Tap below to confirm and open the barrier immediately."
                                ),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                            Spacer(modifier = Modifier.height(12.dp))
                            ParkingPrimaryButton(
                                text = tr("Xác nhận ra & Mở Cổng RA ngay", "Confirm & Open Exit Gate Now"),
                                onClick = { showConfirmExitDialog = true },
                                modifier = Modifier.fillMaxWidth()
                            )
                        } else {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.ExitToApp,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.primary
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = tr("Chuẩn bị rời bãi?", "Ready to leave?"),
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold)
                                )
                            }
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = tr(
                                    "Gửi yêu cầu trước khi tới Cổng RA (hiệu lực 5 phút) để hệ thống xác nhận mở barie.",
                                    "Send a request before reaching the Exit Gate (valid for 5 minutes) so the barrier opens automatically."
                                ),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            Spacer(modifier = Modifier.height(12.dp))
                            ParkingPrimaryButton(
                                text = tr("Gửi yêu cầu ra khỏi bãi", "Request Exit"),
                                onClick = { showConfirmExitDialog = true },
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                    }
                }

                // Chỉ dẫn đường đi từ cổng vào ô đỗ (chỉ hiện khi có ô đỗ được gán)
                val actualSlot = session.actualSlotId?.takeIf { it.isNotBlank() }
                    ?: session.assignedSlotId?.takeIf { it.isNotBlank() }
                if (actualSlot != null) {
                    Spacer(modifier = Modifier.height(16.dp))

                    val isZoneA = actualSlot.startsWith("A", ignoreCase = true)
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
                    ) {
                        Row(
                            modifier = Modifier.padding(14.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                imageVector = if (isZoneA) Icons.Default.ArrowBack else Icons.Default.ArrowForward,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary
                            )
                            Spacer(modifier = Modifier.width(10.dp))
                            Column {
                                Text(
                                    text = tr("Vị trí ô đỗ: $actualSlot", "Assigned slot: $actualSlot"),
                                    style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold)
                                )
                                Text(
                                    text = if (isZoneA) {
                                        tr("Từ cổng barie, rẽ trái để vào Khu A", "From the barrier gate, turn left into Zone A")
                                    } else {
                                        tr("Từ cổng barie, rẽ phải để vào Khu B", "From the barrier gate, turn right into Zone B")
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                    }
                }

                Spacer(modifier = Modifier.height(32.dp))
            }
        }

        LoadingOverlay(isLoading = uiState.isLoading)

        if (showConfirmExitDialog && session != null) {
            AlertDialog(
                onDismissRequest = { showConfirmExitDialog = false },
                title = {
                    Text(
                        if (uiState.isWaitingAtExitGate) {
                            tr("Xác nhận & Mở Cổng RA ngay?", "Confirm & Open Exit Gate Now?")
                        } else {
                            tr("Xác nhận ra khỏi bãi?", "Confirm Exit Request?")
                        }
                    )
                },
                text = {
                    val estFee = uiState.feeResult?.fee
                    val feeLine = if (estFee != null) {
                        tr("\nPhí tạm tính: ${estFee}đ", "\nEstimated fee: ${estFee}đ")
                    } else ""
                    val bodyText = if (uiState.isWaitingAtExitGate) {
                        tr(
                            "Xe biển số ${session.plateDisplay} đang chờ tại Cổng RA. Barie Cổng RA sẽ tự động mở ngay sau khi bạn xác nhận.$feeLine",
                            "Vehicle ${session.plateDisplay} is waiting at the Exit Gate. The barrier will open automatically once confirmed.$feeLine"
                        )
                    } else {
                        tr(
                            "Xe biển số ${session.plateDisplay} sẽ được cấp quyền mở barie Cổng RA trong vòng 5 phút.$feeLine",
                            "Vehicle ${session.plateDisplay} will be authorized to open the Exit Gate barrier for 5 minutes.$feeLine"
                        )
                    }
                    Text(bodyText)
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            showConfirmExitDialog = false
                            BiometricAuthHelper.authenticateOrRun(
                                context = context,
                                enabled = biometricEnabled,
                                title = if (uiState.isWaitingAtExitGate) {
                                    trLocale(locale, "Xác nhận mở Cổng RA", "Confirm Exit Gate")
                                } else {
                                    trLocale(locale, "Xác nhận gửi lệnh ra bãi", "Confirm Exit Request")
                                },
                                subtitle = trLocale(
                                    locale,
                                    "Xác thực sinh trắc học cho xe ${session.plateDisplay}",
                                    "Verify biometrics for vehicle ${session.plateDisplay}"
                                ),
                                onSuccess = { viewModel.requestExit() },
                                onError = { biometricError = it }
                            )
                        }
                    ) {
                        Text(
                            if (uiState.isWaitingAtExitGate) {
                                tr("Mở Cổng RA ngay", "Open Exit Gate")
                            } else {
                                tr("Xác nhận gửi", "Confirm")
                            }
                        )
                    }
                },
                dismissButton = {
                    TextButton(onClick = { showConfirmExitDialog = false }) {
                        Text(tr("Hủy", "Cancel"))
                    }
                }
            )
        }

        uiState.autoExitSuccessMessage?.let { successMsg ->
            AlertDialog(
                onDismissRequest = viewModel::clearAutoExitSuccess,
                title = { Text(tr("Đã mở Cổng RA", "Exit Gate Opened")) },
                text = { Text(successMsg) },
                confirmButton = {
                    TextButton(onClick = viewModel::clearAutoExitSuccess) {
                        Text(tr("Đóng", "Close"))
                    }
                }
            )
        }

        (biometricError ?: uiState.errorMessage)?.let { error ->
            ErrorDialog(
                message = error,
                onDismiss = {
                    biometricError = null
                    viewModel.clearError()
                }
            )
        }
    }
}

