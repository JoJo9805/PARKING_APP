package com.iotparking.app.core.i18n

import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.compositionLocalOf

val LocalAppLocale = compositionLocalOf { "vi" }

@Composable
@ReadOnlyComposable
fun isEnglish(): Boolean = LocalAppLocale.current.equals("en", ignoreCase = true)

@Composable
@ReadOnlyComposable
fun tr(vi: String, en: String): String = if (isEnglish()) en else vi

fun trLocale(locale: String, vi: String, en: String): String =
    if (locale.equals("en", ignoreCase = true)) en else vi
