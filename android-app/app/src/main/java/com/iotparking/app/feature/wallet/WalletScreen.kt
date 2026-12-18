package com.iotparking.app.feature.wallet

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CreditCard
import androidx.compose.material.icons.filled.Info
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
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
import com.iotparking.app.core.domain.model.PaymentMethod
import com.iotparking.app.core.i18n.LocalAppLocale
import com.iotparking.app.core.i18n.tr
import com.iotparking.app.core.i18n.trLocale
import com.iotparking.app.core.security.BiometricAuthHelper
import com.iotparking.app.core.security.LocalBiometricEnabled

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WalletScreen(
    viewModel: WalletViewModel
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val biometricEnabled = LocalBiometricEnabled.current
    val locale = LocalAppLocale.current
    val snackbarHostState = remember { SnackbarHostState() }
    var showAddDialog by remember { mutableStateOf(false) }
    var biometricError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(uiState.successMessage) {
        uiState.successMessage?.let { msg ->
            snackbarHostState.showSnackbar(msg)
            viewModel.clearSuccess()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.wallet_title)) }
            )
        },
        floatingActionButton = {
            FloatingActionButton(
                onClick = { showAddDialog = true },
                containerColor = MaterialTheme.colorScheme.primary
            ) {
                Icon(Icons.Default.Add, contentDescription = tr("Thêm thẻ ảo", "Add virtual card"), tint = Color.White)
            }
        },
        snackbarHost = { SnackbarHost(snackbarHostState) }
    ) { paddingValues ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues)
                .padding(horizontal = 16.dp),
            contentPadding = PaddingValues(vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            uiState.defaultPaymentMethod?.let { defaultCard ->
                item {
                    VirtualCardPreviewBanner(card = defaultCard)
                }
            }

            item {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(14.dp),
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)
                    )
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.Top
                    ) {
                        Icon(
                            imageVector = Icons.Default.Info,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(20.dp)
                        )
                        Spacer(modifier = Modifier.width(10.dp))
                        Text(
                            text = tr(
                                "Chế độ Demo: Thẻ thanh toán ảo dùng để minh họa liên kết phương thức thanh toán tự động khi ra bãi, không phát sinh giao dịch thật.",
                                "Demo Mode: Virtual payment cards demonstrate automatic exit billing with no real monetary transactions."
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onPrimaryContainer
                        )
                    }
                }
            }

            item {
                Text(
                    text = tr(
                        "Danh sách thẻ liên kết (${uiState.paymentMethods.size})",
                        "Linked Cards (${uiState.paymentMethods.size})"
                    ),
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
                )
            }

            if (uiState.paymentMethods.isEmpty()) {
                item {
                    EmptyState(
                        title = tr("Chưa liên kết thẻ thanh toán ảo", "No Virtual Cards Linked"),
                        description = tr(
                            "Thêm thẻ thanh toán ảo để demo tính năng thanh toán tự động khi ra bãi.",
                            "Add a virtual payment card to demo automatic exit checkout."
                        ),
                        icon = Icons.Default.CreditCard,
                        modifier = Modifier.padding(vertical = 16.dp),
                        action = {
                            ParkingPrimaryButton(
                                text = tr("Thêm thẻ ảo ngay", "Add Virtual Card"),
                                onClick = { showAddDialog = true },
                                modifier = Modifier.width(200.dp)
                            )
                        }
                    )
                }
            } else {
                items(uiState.paymentMethods, key = { it.id }) { card ->
                    PaymentCardItem(
                        card = card,
                        onSetDefault = {
                            BiometricAuthHelper.authenticateOrRun(
                                context = context,
                                enabled = biometricEnabled,
                                title = trLocale(locale, "Xác nhận đổi thẻ mặc định", "Change Default Card"),
                                subtitle = trLocale(
                                    locale,
                                    "Xác thực để đặt ${card.brand} •••• ${card.last4} làm mặc định",
                                    "Verify to set ${card.brand} •••• ${card.last4} as default"
                                ),
                                onSuccess = { viewModel.setDefaultPaymentCard(card.id) },
                                onError = { biometricError = it }
                            )
                        },
                        onDelete = {
                            BiometricAuthHelper.authenticateOrRun(
                                context = context,
                                enabled = biometricEnabled,
                                title = trLocale(locale, "Xác nhận xóa thẻ thanh toán", "Delete Payment Card"),
                                subtitle = trLocale(
                                    locale,
                                    "Xác thực để xóa thẻ ${card.brand} •••• ${card.last4}",
                                    "Verify to delete card ${card.brand} •••• ${card.last4}"
                                ),
                                onSuccess = { viewModel.deletePaymentCard(card.id) },
                                onError = { biometricError = it }
                            )
                        }
                    )
                }
            }

            item {
                Spacer(modifier = Modifier.height(72.dp))
            }
        }

        if (showAddDialog) {
            AddVirtualCardDialog(
                onConfirm = { brand, last4, holderName, isDefault ->
                    showAddDialog = false
                    BiometricAuthHelper.authenticateOrRun(
                        context = context,
                        enabled = biometricEnabled,
                        title = trLocale(locale, "Xác nhận thêm thẻ thanh toán", "Add Payment Card"),
                        subtitle = trLocale(
                            locale,
                            "Xác thực để liên kết thẻ $brand •••• $last4",
                            "Verify to link card $brand •••• $last4"
                        ),
                        onSuccess = { viewModel.addPaymentCard(brand, last4, holderName, isDefault) },
                        onError = { biometricError = it }
                    )
                },
                onDismiss = { showAddDialog = false }
            )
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

@Composable
private fun VirtualCardPreviewBanner(card: PaymentMethod) {
    val gradient = Brush.linearGradient(
        colors = listOf(
            MaterialTheme.colorScheme.primary,
            MaterialTheme.colorScheme.tertiary
        )
    )
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(gradient)
            .padding(22.dp)
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = card.brand.uppercase(),
                    style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
                    color = Color.White
                )
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background(Color.White.copy(alpha = 0.2f))
                        .padding(horizontal = 10.dp, vertical = 4.dp)
                ) {
                    Text(
                        text = if (card.isDefault) {
                            tr("THẺ ẢO DEMO • MẶC ĐỊNH", "DEMO CARD • DEFAULT")
                        } else {
                            tr("THẺ ẢO DEMO", "DEMO CARD")
                        },
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                        color = Color.White
                    )
                }
            }

            Spacer(modifier = Modifier.height(22.dp))

            Text(
                text = "••••  ••••  ••••  ${card.last4}",
                style = MaterialTheme.typography.headlineSmall.copy(
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 2.sp
                ),
                color = Color.White
            )

            Spacer(modifier = Modifier.height(16.dp))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column {
                    Text(
                        text = tr("CHỦ THẺ", "CARDHOLDER"),
                        style = MaterialTheme.typography.labelSmall,
                        color = Color.White.copy(alpha = 0.75f)
                    )
                    Text(
                        text = card.holderName.uppercase(),
                        style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Bold),
                        color = Color.White
                    )
                }
                Icon(
                    imageVector = Icons.Default.CreditCard,
                    contentDescription = null,
                    tint = Color.White.copy(alpha = 0.9f),
                    modifier = Modifier.size(32.dp)
                )
            }
        }
    }
}

