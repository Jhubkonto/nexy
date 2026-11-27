package io.nexy.android.security

import android.app.Activity
import android.os.Bundle
import android.content.Intent
import android.provider.Settings
import android.view.WindowManager
import androidx.activity.addCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.fragment.app.FragmentActivity
import io.nexy.android.ui.theme.NexyTheme
import io.nexy.android.ui.theme.ThemePreference
import io.nexy.android.ui.theme.ThemePreferenceStore
import io.nexy.android.ui.theme.UiStylePreference

/** An opaque activity also covers dialog windows owned by the protected activity. */
class AppLockActivity : FragmentActivity() {
    companion object { const val EXTRA_CREDENTIAL_ONLY = "credentialOnly" }

    private val model: AppLockViewModel by viewModels()
    private lateinit var authenticator: AppLockAuthenticator

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        model.session.synchronizeProtection(true)
        authenticator = AppLockAuthenticator(this, model) {
            setResult(Activity.RESULT_OK)
            finish()
        }
        onBackPressedDispatcher.addCallback(this) { moveTaskToBack(true) }
        enableEdgeToEdge()
        setContent {
            val theme by ThemePreferenceStore.themePreference.collectAsState()
            val style by ThemePreferenceStore.uiStylePreference.collectAsState()
            val dark = when (theme) {
                ThemePreference.System -> isSystemInDarkTheme()
                ThemePreference.Light -> false
                ThemePreference.Dark -> true
            }
            val state by model.session.state.collectAsState()
            val busy by model.busy.collectAsState()
            val error by model.error.collectAsState()
            NexyTheme(darkTheme = dark, eightBit = style == UiStylePreference.EightBit) {
                AppLockGate(
                    state = state,
                    busy = busy,
                    error = error,
                    onUnlock = { authenticator.authenticate(AuthenticationPurpose.Unlock) },
                    onCredential = { authenticator.authenticate(AuthenticationPurpose.Unlock, credentialOnly = true) },
                    onSecuritySettings = { startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS)) },
                    onBack = { moveTaskToBack(true) },
                    onAutoUnlock = {
                        if (!model.automaticPromptAttempted && !model.busy.value) {
                            model.automaticPromptAttempted = true
                            authenticator.authenticate(
                                AuthenticationPurpose.Unlock,
                                credentialOnly = intent.getBooleanExtra(EXTRA_CREDENTIAL_ONLY, false),
                            )
                        }
                    },
                ) { }
            }
        }
    }
}
