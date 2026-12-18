package com.iotparking.app.feature.home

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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.FilterList
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.BottomSheetScaffold
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetScaffoldState
import androidx.compose.material3.rememberStandardBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.iotparking.app.R
import com.iotparking.app.core.designsystem.component.ActiveBanner
import com.iotparking.app.core.designsystem.component.EmptyState
import com.iotparking.app.core.designsystem.component.OfflineBanner
import com.iotparking.app.core.domain.model.Lot
import com.iotparking.app.core.i18n.LocalAppLocale
import com.iotparking.app.core.i18n.tr
import com.iotparking.app.core.i18n.trLocale
import kotlinx.coroutines.launch
import org.osmdroid.tileprovider.tilesource.XYTileSource
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.CustomZoomButtonsController
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Marker

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    viewModel: HomeViewModel,
    onNavigateToLotDetail: (String) -> Unit,
    onNavigateToActiveReservation: (String) -> Unit,
    onNavigateToActiveSession: (String) -> Unit
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val locale = LocalAppLocale.current
    val lifecycleOwner = LocalLifecycleOwner.current

    // Tọa độ mặc định tại Hà Nội (khu vực Đại Cồ Việt) hoặc vị trí người dùng
    val defaultLocation = GeoPoint(21.005, 105.843)
    val initialCenter = uiState.userLocation?.let {
        GeoPoint(it.latitude, it.longitude)
    } ?: defaultLocation

    val osmDeTileSource = remember {
        XYTileSource(
            "OpenStreetMapDE",
            0,
            19,
            256,
            ".png",
            arrayOf("https://tile.openstreetmap.de/"),
            "© OpenStreetMap contributors"
        )
    }

    val mapView = remember {
        MapView(context).apply {
            setTileSource(osmDeTileSource)
            isTilesScaledToDpi = true
            setMultiTouchControls(true)
            zoomController.setVisibility(CustomZoomButtonsController.Visibility.NEVER)
            minZoomLevel = 4.0
            maxZoomLevel = 19.0
            controller.setZoom(15.0)
            controller.setCenter(initialCenter)
        }
    }

    var hasCenteredOnFirstLot by remember { mutableStateOf(false) }
    var centerOnNextUserLocation by remember { mutableStateOf(false) }

    DisposableEffect(lifecycleOwner, mapView) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> mapView.onResume()
                Lifecycle.Event.ON_PAUSE -> mapView.onPause()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            mapView.onDetach()
        }
    }

    LaunchedEffect(uiState.filteredLots) {
        if (!hasCenteredOnFirstLot) {
            val firstValid = uiState.filteredLots.firstOrNull {
                it.latitude != 0.0 || it.longitude != 0.0
            }
            if (firstValid != null) {
                hasCenteredOnFirstLot = true
                mapView.controller.animateTo(
                    GeoPoint(firstValid.latitude, firstValid.longitude),
                    15.0,
                    400L
                )
            }
        }
    }

    LaunchedEffect(uiState.userLocation) {
        val loc = uiState.userLocation
        if (centerOnNextUserLocation && loc != null) {
            centerOnNextUserLocation = false
            mapView.controller.animateTo(GeoPoint(loc.latitude, loc.longitude), 15.5, 500L)
        }
    }

    LaunchedEffect(uiState.filteredLots, uiState.userLocation, locale) {
        mapView.overlays.removeAll { it is Marker }
        uiState.filteredLots
            .filter { it.latitude != 0.0 || it.longitude != 0.0 }
            .forEach { lot ->
                val marker = Marker(mapView).apply {
                    position = GeoPoint(lot.latitude, lot.longitude)
                    title = lot.name
                    snippet = trLocale(
                        locale,
                        "Còn ${lot.availableSlots}/${lot.totalSlots} chỗ • ${lot.pricePerBlock}đ/${lot.blockMinutes}p",
                        "${lot.availableSlots}/${lot.totalSlots} slots left • ${lot.pricePerBlock}đ/${lot.blockMinutes}m"
                    )
                    setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_BOTTOM)
                    setOnMarkerClickListener { clickedMarker, map ->
                        viewModel.onLotSelected(lot)
                        map.controller.animateTo(clickedMarker.position)
                        clickedMarker.showInfoWindow()
                        true
                    }
                }
                mapView.overlays.add(marker)
            }

        uiState.userLocation?.let { loc ->
            val userMarker = Marker(mapView).apply {
                position = GeoPoint(loc.latitude, loc.longitude)
                title = trLocale(locale, "Vị trí của tôi", "My Location")
                setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_BOTTOM)
            }
            mapView.overlays.add(userMarker)
        }
        mapView.invalidate()
    }

    val sheetState = rememberStandardBottomSheetState(
        initialValue = SheetValue.PartiallyExpanded
    )
    val scaffoldState = rememberBottomSheetScaffoldState(bottomSheetState = sheetState)
    val coroutineScope = rememberCoroutineScope()
    val hasActiveFilter = uiState.filters != FilterOptions()

    BottomSheetScaffold(
        scaffoldState = scaffoldState,
        sheetPeekHeight = 250.dp,
        sheetShape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
        sheetContainerColor = MaterialTheme.colorScheme.background,
        sheetContent = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 520.dp)
                    .padding(horizontal = 16.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = tr(
                            "Bãi đỗ xe gần bạn (${uiState.filteredLots.size})",
                            "Parking Lots Near You (${uiState.filteredLots.size})"
                        ),
                        style = MaterialTheme.typography.titleMedium,
                        modifier = Modifier.padding(vertical = 8.dp)
                    )
                    if (hasActiveFilter) {
                        TextButton(onClick = { viewModel.applyFilterOptions(FilterOptions()) }) {
                            Text(tr("Xóa lọc", "Clear Filters"))
                        }
                    }
                }

                if (hasActiveFilter) {
                    val activeDesc = buildList {
                        val sortLabel = when (uiState.filters.sortBy) {
                            SortOption.NEAREST -> tr("Gần nhất", "Nearest")
                            SortOption.CHEAPEST -> tr("Giá rẻ nhất", "Cheapest")
                            SortOption.MOST_AVAILABLE -> tr("Nhiều chỗ nhất", "Most Available")
                        }
                        add(tr("Sắp xếp: $sortLabel", "Sort: $sortLabel"))
                        uiState.filters.maxPrice?.let { add(tr("≤ ${it}đ/30p", "≤ ${it}đ/30m")) }
                        if (uiState.filters.onlyAvailable) add(tr("Còn chỗ", "Available only"))
                        if (uiState.filters.hasRoof == true) add(tr("Có mái che", "Covered"))
                        if (uiState.filters.hasEv == true) add(tr("Có sạc EV", "EV Charging"))
                    }.joinToString(" • ")

                    Text(
                        text = activeDesc,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(bottom = 8.dp)
                    )
                }

                if (uiState.filteredLots.isEmpty()) {
                    EmptyState(
                        title = tr("Không tìm thấy bãi đỗ xe", "No Parking Lots Found"),
                        description = tr(
                            "Thử thay đổi từ khóa hoặc bộ lọc tìm kiếm",
                            "Try changing your search keyword or filters"
                        ),
                        modifier = Modifier.padding(vertical = 24.dp)
                    )
                } else {
                    LazyColumn(
                        contentPadding = PaddingValues(bottom = 80.dp),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        items(uiState.filteredLots, key = { it.id }) { lot ->
                            LotCard(
                                lot = lot,
                                distanceText = viewModel.calculateDistance(lot),
                                onClick = { onNavigateToLotDetail(lot.id) },
                                modifier = Modifier.padding(vertical = 6.dp)
                            )
                        }
                    }
                }
            }
        }
    ) {
        Box(modifier = Modifier.fillMaxSize()) {
            // OpenStreetMap View
            AndroidView(
                factory = { mapView },
                modifier = Modifier.fillMaxSize()
            )

            // Top Overlay: OfflineBanner, ActiveBanner, Search Bar
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.TopCenter)
            ) {
                OfflineBanner(isOffline = uiState.isOffline)

                // Active Reservation Banner
                uiState.activeReservation?.let { res ->
                    ActiveBanner(
                        title = tr("Đang giữ chỗ tại ${res.lotName}", "Reserved at ${res.lotName}"),
                        subtitle = tr("Ô đỗ ${res.slotId} • Chạm để xem chi tiết", "Slot ${res.slotId} • Tap for details"),
                        isReservation = true,
                        onClick = { onNavigateToActiveReservation(res.id) }
                    )
                }

                // Active Session Banner
                uiState.activeSession?.let { session ->
                    val slotLabel = session.actualSlotId?.takeIf { it.isNotBlank() }
                        ?: session.assignedSlotId?.takeIf { it.isNotBlank() }
                    ActiveBanner(
                        title = tr("Xe đang đỗ tại ${session.lotName}", "Parking at ${session.lotName}"),
                        subtitle = if (slotLabel != null) {
                            tr("Ô đỗ $slotLabel • Chạm để xem", "Slot $slotLabel • Tap to view")
                        } else {
                            tr("Biển số ${session.plateDisplay} • Chạm để xem", "Plate ${session.plateDisplay} • Tap to view")
                        },
                        isReservation = false,
                        onClick = { onNavigateToActiveSession(session.id) }
                    )
                }

                // Search Bar + Filter Icon
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp)
                ) {
                    OutlinedTextField(
                        value = uiState.searchQuery,
                        onValueChange = viewModel::onSearchQueryChanged,
                        placeholder = { Text(tr("Tìm kiếm bãi đỗ xe, địa chỉ...", "Search parking lots, address...")) },
                        leadingIcon = {
                            Icon(Icons.Default.Search, contentDescription = null)
                        },
                        trailingIcon = {
                            IconButton(onClick = { viewModel.setFilterSheetVisible(true) }) {
                                Icon(Icons.Default.FilterList, contentDescription = tr("Bộ lọc", "Filters"))
                            }
                        },
                        singleLine = true,
                        shape = RoundedCornerShape(24.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(24.dp))
                    )
                }
            }

            // My Location FAB
            FloatingActionButton(
                onClick = {
                    centerOnNextUserLocation = true
                    viewModel.fetchLocation()
                    val target = uiState.userLocation?.let { GeoPoint(it.latitude, it.longitude) }
                        ?: uiState.filteredLots.firstOrNull { it.latitude != 0.0 || it.longitude != 0.0 }
                            ?.let { GeoPoint(it.latitude, it.longitude) }
                        ?: defaultLocation
                    mapView.controller.animateTo(target, 15.5, 500L)
                },
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 16.dp, bottom = 240.dp),
                containerColor = MaterialTheme.colorScheme.surface
            ) {
                Icon(Icons.Default.MyLocation, contentDescription = tr("Vị trí của tôi", "My Location"))
            }

            // Filter Bottom Sheet
            if (uiState.isFilterSheetVisible) {
                FilterSheet(
                    currentFilters = uiState.filters,
                    onApply = { newFilters ->
                        viewModel.applyFilterOptions(newFilters)
                        coroutineScope.launch {
                            try {
                                sheetState.expand()
                            } catch (_: Exception) {
                            }
                            val firstLot = viewModel.uiState.value.filteredLots.firstOrNull {
                                it.latitude != 0.0 || it.longitude != 0.0
                            }
                            if (firstLot != null) {
                                try {
                                    mapView.controller.animateTo(
                                        GeoPoint(firstLot.latitude, firstLot.longitude),
                                        15.0,
                                        500L
                                    )
                                } catch (_: Exception) {
                                }
                            }
                        }
                    },
                    onDismiss = { viewModel.setFilterSheetVisible(false) }
                )
            }
        }
    }
}

