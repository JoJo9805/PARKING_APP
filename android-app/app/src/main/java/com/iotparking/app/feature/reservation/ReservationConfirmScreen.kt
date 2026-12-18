package com.iotparking.app.feature.reservation

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.CreditCard
import androidx.compose.material.icons.filled.DirectionsCar
import androidx.compose.material.icons.filled.Info
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.iotparking.app.R
import com.iotparking.app.core.designsystem.component.ErrorDialog
import com.iotparking.app.core.designsystem.component.LoadingOverlay
import com.iotparking.app.core.designsystem.component.ParkingPrimaryButton
import com.iotparking.app.core.designsystem.theme.WarningAmber
import com.iotparking.app.core.i18n.LocalAppLocale
import com.iotparking.app.core.i18n.tr
import com.iotparking.app.core.i18n.trLocale
import com.iotparking.app.core.security.BiometricAuthHelper
import com.iotparking.app.core.security.LocalBiometricEnabled

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ReservationConfirmScreen(
    viewModel: ReservationViewModel,
    onNavigateBack: () -> Unit,
    onNavigateToActiveReservation: (String) -> Unit,
    onNavigateToCardManagement: () -> Unit,
    onNavigateToAddVehicle: () -> Unit
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val biometricEnabled = LocalBiometricEnabled.current
    val locale = LocalAppLocale.current
    val lot = uiState.lot
    val isSelectedSlotUnavailable = !uiState.autoAssignSlot && uiState.selectedSlot == null && uiState.slots.isNotEmpty()
    val canConfirm = uiState.selectedVehicle != null && (uiState.autoAssignSlot || uiState.selectedSlot != null)

    var vehicleDropdownExpanded by remember { mutableStateOf(false) }
    var biometricError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(uiState.successReservationId) {
        uiState.successReservationId?.let { resId ->
            onNavigateToActiveReservation(resId)
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.reservation_confirm_title)) },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                }
            )
        },
        bottomBar = {
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                elevation = CardDefaults.cardElevation(defaultElevation = 8.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    if (isSelectedSlotUnavailable) {
                        Text(
                            text = tr(
                                "Ô đỗ đã chọn hiện không còn trống, vui lòng quay lại chọn ô khác.",
                                "The selected slot is no longer available. Please choose another."
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.padding(bottom = 8.dp)
                        )
                    }
                    ParkingPrimaryButton(
                        text = tr("Xác nhận & Giữ chỗ", "Confirm Reservation"),
                        enabled = canConfirm,
                        isLoading = uiState.isLoading,
                        onClick = {
                            BiometricAuthHelper.authenticateOrRun(
                                context = context,
                                enabled = biometricEnabled,
                                title = trLocale(locale, "Xác nhận thanh toán cọc", "Confirm Reservation"),
                                subtitle = trLocale(
                                    locale,
                                    "Xác thực để giữ chỗ tại ${lot?.name.orEmpty()}",
                                    "Verify biometrics to reserve at ${lot?.name.orEmpty()}"
                                ),
                                onSuccess = viewModel::confirmReservation,
                                onError = { biometricError = it }
                            )
                        }
                    )
                }
            }
        }
    ) { paddingValues ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                .padding(16.dp)
                .verticalScroll(rememberScrollState())
        ) {
            // Tóm tắt thông tin đặt chỗ
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    Text(
                        text = tr("Thông tin đặt chỗ", "Reservation Summary"),
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
                    )
                    Spacer(modifier = Modifier.height(12.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(text = tr("Bãi đỗ:", "Parking lot:"), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(text = lot?.name ?: "", fontWeight = FontWeight.Bold)
                    }

                    Spacer(modifier = Modifier.height(8.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(text = tr("Vị trí ô đỗ:", "Slot:"), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(
                            text = when {
                                uiState.autoAssignSlot -> tr("Hệ thống tự gán", "Auto-assigned")
                                uiState.selectedSlot != null -> uiState.selectedSlot!!.id
                                uiState.slots.isNotEmpty() -> tr("Không còn trống", "Unavailable")
                                else -> tr("Đang tải...", "Loading...")
                            },
                            fontWeight = FontWeight.Bold,
                            color = if (isSelectedSlotUnavailable) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary
                        )
                    }

                    Spacer(modifier = Modifier.height(8.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(text = tr("Thời gian giữ chỗ:", "Hold duration:"), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(
                            text = tr("${lot?.holdDurationMinutes ?: 15} phút", "${lot?.holdDurationMinutes ?: 15} min"),
                            fontWeight = FontWeight.Bold
                        )
                    }

                    Spacer(modifier = Modifier.height(8.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text(text = tr("Phí giữ chỗ:", "Reservation fee:"), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(
                            text = tr("Miễn phí", "Free"),
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                            color = MaterialTheme.colorScheme.primary
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            // Chọn phương tiện
            Text(
                text = tr("Chọn phương tiện đến đỗ:", "Select vehicle:"),
                style = MaterialTheme.typography.titleSmall
            )
            Spacer(modifier = Modifier.height(8.dp))

            if (uiState.vehicles.isEmpty()) {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(onClick = onNavigateToAddVehicle),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.tertiaryContainer.copy(alpha = 0.5f))
                ) {
                    Row(
                        modifier = Modifier.padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(Icons.Default.DirectionsCar, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Spacer(modifier = Modifier.width(12.dp))
                        Column {
                            Text(text = tr("Bạn chưa có phương tiện nào", "No vehicles added yet"), fontWeight = FontWeight.Bold)
                            Text(text = tr("Chạm vào đây để thêm phương tiện", "Tap here to add a vehicle"), style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            } else {
                ExposedDropdownMenuBox(
                    expanded = vehicleDropdownExpanded,
                    onExpandedChange = { vehicleDropdownExpanded = !vehicleDropdownExpanded }
                ) {
                    OutlinedTextField(
                        value = uiState.selectedVehicle?.let { "${it.plateDisplay} (${it.nickname})" }
                            ?: tr("Chọn xe", "Select vehicle"),
                        onValueChange = {},
                        readOnly = true,
                        trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = vehicleDropdownExpanded) },
                        modifier = Modifier
                            .menuAnchor()
                            .fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp)
                    )

                    ExposedDropdownMenu(
                        expanded = vehicleDropdownExpanded,
                        onDismissRequest = { vehicleDropdownExpanded = false }
                    ) {
                        uiState.vehicles.forEach { vehicle ->
                            DropdownMenuItem(
                                text = { Text("${vehicle.plateDisplay} - ${vehicle.nickname}") },
                                onClick = {
                                    viewModel.selectVehicle(vehicle)
                                    vehicleDropdownExpanded = false
                                }
                            )
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            // Thẻ thanh toán ảo liên kết (Demo)
            val linkedCard = uiState.defaultPaymentMethod
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onNavigateToCardManagement),
                shape = RoundedCornerShape(12.dp),
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f)
                )
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.weight(1f)
                    ) {
                        Icon(Icons.Default.CreditCard, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Spacer(modifier = Modifier.width(12.dp))
                        Column {
                            Text(
                                text = if (linkedCard != null) {
                                    "${linkedCard.brand} •••• ${linkedCard.last4}"
                                } else {
                                    tr("Chưa liên kết thẻ thanh toán ảo", "No virtual payment card linked")
                                },
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Bold)
                            )
                            Text(
                                text = if (linkedCard != null) {
                                    tr(
                                        "Thẻ mặc định • Thanh toán tự động khi ra bãi (Demo)",
                                        "Default card • Auto checkout on exit (Demo)"
                                    )
                                } else {
                                    tr(
                                        "Chạm để liên kết thẻ demo (không bắt buộc để đặt chỗ)",
                                        "Tap to link a demo card (optional for reservation)"
                                    )
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                    Icon(
                        imageVector = Icons.Default.ChevronRight,
                        contentDescription = tr("Quản lý thẻ", "Manage cards"),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            Spacer(modifier = Modifier.height(16.dp))

            // Quy định quan trọng & Cảnh báo biển số
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(WarningAmber.copy(alpha = 0.12f))
                    .padding(14.dp)
            ) {
                Row {
                    Icon(Icons.Default.Info, contentDescription = null, tint = WarningAmber, modifier = Modifier.size(20.dp))
                    Spacer(modifier = Modifier.width(10.dp))
                    Column {
                        Text(
                            text = tr("Lưu ý quan trọng:", "Important Notes:"),
                            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                            color = WarningAmber
                        )
                        Spacer(modifier = Modifier.height(4.dp))
                        val holdMins = lot?.holdDurationMinutes ?: 15
                        Text(
                            text = tr(
                                "1. Hệ thống chỉ mở cổng và nhận diện giữ chỗ nếu đúng biển số xe đã chọn.\n2. Đặt chỗ hoàn toàn miễn phí và tự động giữ trong $holdMins phút.\n3. Phí đỗ xe sẽ được tính và thanh toán qua thẻ thanh toán ảo liên kết (Demo) khi xe ra bãi.",
                                "1. The gate only recognizes your reservation with the exact selected license plate.\n2. Reservations are free and automatically held for $holdMins minutes.\n3. Parking fees are calculated and settled via your linked virtual card (Demo) upon exit."
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
            }
        }

        LoadingOverlay(isLoading = uiState.isLoading)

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

