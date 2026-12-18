package com.iotparking.app.feature.wallet

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CreditCard
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.iotparking.app.R
import com.iotparking.app.core.designsystem.component.EmptyState
import com.iotparking.app.core.designsystem.component.ErrorDialog
import com.iotparking.app.core.domain.model.PaymentMethod
import com.iotparking.app.core.i18n.LocalAppLocale
import com.iotparking.app.core.i18n.tr
import com.iotparking.app.core.i18n.trLocale
import com.iotparking.app.core.security.BiometricAuthHelper
import com.iotparking.app.core.security.LocalBiometricEnabled

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CardManagementScreen(
    viewModel: WalletViewModel,
    onNavigateBack: () -> Unit
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val biometricEnabled = LocalBiometricEnabled.current
    val locale = LocalAppLocale.current
    var showAddDialog by remember { mutableStateOf(false) }
    var biometricError by remember { mutableStateOf<String?>(null) }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.card_management_title)) },
                navigationIcon = {
                    IconButton(onClick = onNavigateBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = stringResource(R.string.back))
                    }
                }
            )
        },
        floatingActionButton = {
            FloatingActionButton(
                onClick = { showAddDialog = true },
                containerColor = MaterialTheme.colorScheme.primary
            ) {
                Icon(Icons.Default.Add, contentDescription = tr("Thêm thẻ", "Add card"), tint = Color.White)
            }
        }
    ) { paddingValues ->
        if (uiState.paymentMethods.isEmpty()) {
            EmptyState(
                title = tr("Chưa có thẻ nào", "No Cards Yet"),
                description = tr(
                    "Thêm thẻ thanh toán ảo để demo thanh toán tự động khi ra bãi.",
                    "Add a virtual payment card to demo automatic exit checkout."
                ),
                icon = Icons.Default.CreditCard,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues)
            )
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues)
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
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
internal fun PaymentCardItem(
    card: PaymentMethod,
    onSetDefault: () -> Unit,
    onDelete: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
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
                Icon(
                    imageVector = Icons.Default.CreditCard,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(36.dp)
                )
                Spacer(modifier = Modifier.width(14.dp))
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = "${card.brand} •••• ${card.last4}",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold)
                        )
                        if (card.isDefault) {
                            Spacer(modifier = Modifier.width(8.dp))
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .background(MaterialTheme.colorScheme.primaryContainer)
                                    .padding(horizontal = 6.dp, vertical = 2.dp)
                            ) {
                                Text(
                                    text = tr("Mặc định", "Default"),
                                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                    color = MaterialTheme.colorScheme.onPrimaryContainer
                                )
                            }
                        }
                    }
                    Spacer(modifier = Modifier.height(2.dp))
                    Text(
                        text = card.holderName.uppercase(),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            Row {
                if (!card.isDefault) {
                    IconButton(onClick = onSetDefault) {
                        Icon(Icons.Default.Star, contentDescription = tr("Đặt mặc định", "Set as default"), tint = Color.Gray)
                    }
                }
                IconButton(onClick = onDelete) {
                    Icon(Icons.Default.Delete, contentDescription = tr("Xóa thẻ", "Delete card"), tint = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
}

@Composable
internal fun AddVirtualCardDialog(
    onConfirm: (brand: String, last4: String, holderName: String, isDefault: Boolean) -> Unit,
    onDismiss: () -> Unit
) {
    var brand by remember { mutableStateOf("Visa") }
    var last4 by remember { mutableStateOf("") }
    var holderName by remember { mutableStateOf("") }
    var isDefault by remember { mutableStateOf(true) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(tr("Thêm thẻ thanh toán ảo (Demo)", "Add Virtual Card (Demo)")) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(text = tr("Loại thẻ:", "Card network:"), style = MaterialTheme.typography.labelMedium)
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    listOf("Visa", "Mastercard", "JCB", "Napas").forEach { b ->
                        FilterChip(
                            selected = brand == b,
                            onClick = { brand = b },
                            label = { Text(b) }
                        )
                    }
                }

                OutlinedTextField(
                    value = last4,
                    onValueChange = { input ->
                        if (input.length <= 4 && input.all(Char::isDigit)) {
                            last4 = input
                        }
                    },
                    label = { Text(tr("4 số cuối của thẻ", "Last 4 digits")) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )

                OutlinedTextField(
                    value = holderName,
                    onValueChange = { holderName = it.uppercase() },
                    label = { Text(tr("Tên chủ thẻ (không dấu)", "Cardholder name")) },
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )

                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = isDefault, onCheckedChange = { isDefault = it })
                    Text(text = tr("Đặt làm thẻ mặc định", "Set as default card"), style = MaterialTheme.typography.bodyMedium)
                }

                OutlinedButton(
                    onClick = {
                        brand = "Visa"
                        last4 = "4242"
                        holderName = "NGUYEN VAN DEMO"
                        isDefault = true
                    },
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(tr("Tạo nhanh thẻ Demo (Visa •••• 4242)", "Quick Demo Card (Visa •••• 4242)"))
                }
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(brand, last4, holderName, isDefault) },
                enabled = last4.length == 4 && holderName.isNotBlank()
            ) {
                Text(tr("Lưu thẻ", "Save Card"))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(tr("Hủy", "Cancel"))
            }
        }
    )
}

