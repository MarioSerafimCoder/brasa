package com.brasa.tv.feature.library

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.tv.material3.Text
import com.brasa.tv.designsystem.*

@Composable
internal fun CatalogOrderDialog(selected: CatalogOrder, onSelect: (CatalogOrder) -> Unit, onDismiss: () -> Unit) {
    val selectedFocus = remember { FocusRequester() }
    Dialog(onDismissRequest = onDismiss) {
        Column(Modifier.width(380.dp).background(BrasaSurface, RoundedCornerShape(18.dp)).padding(24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Ordenar títulos", color = BrasaText, fontSize = BrasaType.section)
            CatalogOrder.entries.forEach { option ->
                BrasaButton(option.label, { onSelect(option) },
                    modifier = Modifier.fillMaxWidth().then(if (option == selected) Modifier.focusRequester(selectedFocus) else Modifier),
                    leadingIcon = if (option == selected) BrasaIcon.Check else null,
                    style = if (option == selected) BrasaButtonStyle.Primary else BrasaButtonStyle.Secondary)
            }
            BrasaButton("Cancelar", onDismiss, Modifier.fillMaxWidth(), style = BrasaButtonStyle.Ghost)
        }
        LaunchedEffect(Unit) { withFrameNanos { }; selectedFocus.requestFocus() }
    }
}
