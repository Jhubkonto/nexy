package io.nexy.android.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.nexy.android.security.AppLockStore
import io.nexy.android.ui.components.NexyTopAppBar

data class AppLockActions(
    val busy: Boolean = false,
    val error: String? = null,
    val onToggle: (Boolean) -> Unit = {},
    val onSecuritySettings: () -> Unit = {},
)

val LocalAppLockActions = staticCompositionLocalOf { AppLockActions() }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppLockScreen(onBack: () -> Unit) {
    val enabled by AppLockStore.enabled.collectAsStateWithLifecycle()
    val actions = LocalAppLockActions.current
    Scaffold(topBar = {
        NexyTopAppBar(titleContent = { Text("App lock") }, onBack = onBack, subtitle = "Settings")
    }) { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("App lock", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                Switch(checked = enabled, onCheckedChange = actions.onToggle, enabled = !actions.busy)
            }
            Text("Require your fingerprint or device PIN, password, or pattern after 1 minute in the background or when reopening Nexy after closing it.")
            Text("While enabled, notification previews, screenshots, and recent-app previews are hidden.")
            actions.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            TextButton(onClick = actions.onSecuritySettings, enabled = !actions.busy) { Text("Android security settings") }
        }
    }
}
