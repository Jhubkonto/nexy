package io.nexy.android.security

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.withResumed
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy

/** Keep the shell composed to preserve drafts, but remove its accessibility tree while covered. */
@Composable
fun AppLockGate(
    state: AppLockState,
    busy: Boolean,
    error: String?,
    onUnlock: () -> Unit,
    onCredential: () -> Unit,
    onSecuritySettings: () -> Unit,
    onBack: () -> Unit,
    onAutoUnlock: () -> Unit = {},
    content: @Composable () -> Unit,
) {
    var hasShownContent by remember { mutableStateOf(false) }
    if (state.canAccessContent) hasShownContent = true
    val covered = !state.canAccessContent
    Box(Modifier.fillMaxSize()) {
        if (hasShownContent) {
            Box(if (covered) Modifier.alpha(0f).clearAndSetSemantics {} else Modifier) { content() }
        }
        if (covered) {
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {}
            Dialog(
                onDismissRequest = onBack,
                properties = DialogProperties(
                    dismissOnClickOutside = false,
                    usePlatformDefaultWidth = false,
                    decorFitsSystemWindows = false,
                    securePolicy = SecureFlagPolicy.SecureOn,
                ),
            ) {
                val lifecycle = LocalLifecycleOwner.current.lifecycle
                LaunchedEffect(state.locked) {
                    if (state.locked) {
                        // Present the cover before an API 26–27 fingerprint dialog is opened.
                        withFrameNanos { }
                        lifecycle.withResumed { onAutoUnlock() }
                    }
                }
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    Column(
                        modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(32.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text("Nexy is locked", style = MaterialTheme.typography.headlineSmall)
                        if (state.locked) {
                            Text("Use your fingerprint or device screen lock to continue.")
                            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                            Button(onClick = onUnlock, enabled = !busy) { Text("Unlock") }
                            TextButton(onClick = onCredential, enabled = !busy) { Text("Use device screen lock") }
                            TextButton(onClick = onSecuritySettings, enabled = !busy) { Text("Android security settings") }
                        }
                    }
                }
            }
        }
    }
}
