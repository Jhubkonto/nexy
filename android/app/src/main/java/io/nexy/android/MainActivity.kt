package io.nexy.android

import androidx.lifecycle.compose.collectAsStateWithLifecycle
import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.result.contract.ActivityResultContracts
import androidx.fragment.app.FragmentActivity
import androidx.activity.viewModels
import androidx.activity.addCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.SideEffect
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import io.nexy.android.data.ConnectionState
import io.nexy.android.data.WsRepository
import io.nexy.android.navigation.AppShell
import io.nexy.android.security.AppLockAuthenticator
import io.nexy.android.security.AppLockActivity
import io.nexy.android.security.AppLockStore
import io.nexy.android.security.AppLockGate
import io.nexy.android.security.AppLockViewModel
import io.nexy.android.security.AuthenticationPurpose
import io.nexy.android.ui.settings.AppLockActions
import io.nexy.android.ui.settings.LocalAppLockActions
import androidx.compose.runtime.CompositionLocalProvider
import android.view.WindowManager
import android.view.View
import android.view.ViewGroup
import android.graphics.Color
import android.provider.Settings
import io.nexy.android.ui.theme.NexyTheme
import io.nexy.android.ui.theme.ThemePreference
import io.nexy.android.ui.theme.ThemePreferenceStore
import io.nexy.android.ui.theme.UiStylePreference
import kotlinx.coroutines.launch

class MainActivity : FragmentActivity() {
    private companion object {
        const val NOTIFICATION_PERMISSION_REQUESTED = "notification_permission_requested"
    }

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { }

    private val unlockActivityLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        // Never accept a result for a transaction lost during process death.
        if (appLock.unlockActivityPending) {
            appLock.unlockActivityPending = false
            if (result.resultCode == Activity.RESULT_OK) {
                appLock.session.authenticated(AppLockStore.enabled.value)
                updateSecureWindow()
                updatePrivacyCurtain(appLock.session.state.value.canAccessContent)
                if (resumed) requestNotificationPermissionIfNeeded()
            } else {
                appLock.error.value = "Authentication cancelled. Try again to unlock Nexy."
            }
        }
    }

    private val appLock: AppLockViewModel by viewModels()
    private lateinit var authenticator: AppLockAuthenticator
    private var resumed = false
    private var privacyCurtain: View? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        updateSecureWindow()
        authenticator = AppLockAuthenticator(this, appLock) {
            updateSecureWindow()
            updatePrivacyCurtain(appLock.session.state.value.canAccessContent)
            if (resumed) requestNotificationPermissionIfNeeded()
        }
        lifecycleScope.launch {
            AppLockStore.enabled.collect { enabled ->
                synchronizeProtection(enabled)
            }
        }
        if (!appLock.initialIntentQueued) {
            intent?.let(appLock::enqueue)
            appLock.initialIntentQueued = true
        }
        appLock.processIntents(application)
        // Navigation's callbacks take precedence. Back from the root closes the session.
        onBackPressedDispatcher.addCallback(this) {
            appLock.session.lock()
            finish()
        }
        enableEdgeToEdge()
        setContent {
            val themePreference by ThemePreferenceStore.themePreference.collectAsStateWithLifecycle()
            val uiStylePreference by ThemePreferenceStore.uiStylePreference.collectAsStateWithLifecycle()
            val systemDark = isSystemInDarkTheme()
            val darkTheme = when (themePreference) {
                ThemePreference.System -> systemDark
                ThemePreference.Light -> false
                ThemePreference.Dark -> true
            }
            NexyTheme(
                darkTheme = darkTheme,
                eightBit = uiStylePreference == UiStylePreference.EightBit,
            ) {
                val lockState by appLock.session.state.collectAsState()
                SideEffect { updatePrivacyCurtain(lockState.canAccessContent) }
                val busy by appLock.busy.collectAsStateWithLifecycle()
                val error by appLock.error.collectAsStateWithLifecycle()
                CompositionLocalProvider(LocalAppLockActions provides AppLockActions(
                    busy = busy,
                    error = error,
                    onToggle = { enabled ->
                        authenticator.authenticate(if (enabled) AuthenticationPurpose.Enable else AuthenticationPurpose.Disable)
                    },
                    onSecuritySettings = ::openSecuritySettings,
                )) {
                    AppLockGate(
                        state = lockState,
                        busy = busy,
                        error = error,
                        onUnlock = { openUnlockActivity() },
                        onCredential = { openUnlockActivity(credentialOnly = true) },
                        onSecuritySettings = ::openSecuritySettings,
                        onBack = { moveTaskToBack(true) },
                        onAutoUnlock = ::automaticallyAuthenticate,
                    ) {
                        AppShell(
                            onRequestNotificationPermission = ::requestNotificationPermissionIfNeeded,
                            pendingDeeplink = appLock.pendingDeeplink,
                            contentAccessible = lockState.canAccessContent,
                        )
                    }
                }
            }
        }
        // Cover synchronously on lifecycle transitions, before Compose receives state changes.
        // The lock dialog has its own window and remains usable above this curtain.
        privacyCurtain = View(this).apply {
            tag = "app_lock_privacy_curtain"
            setBackgroundColor(Color.BLACK)
            isClickable = true
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            visibility = if (appLock.session.state.value.canAccessContent) View.GONE else View.VISIBLE
        }.also { curtain ->
            (window.decorView as ViewGroup).addView(curtain, ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
            ))
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        appLock.enqueue(intent)
    }

    override fun onStart() {
        synchronizeProtection(AppLockStore.enabled.value)
        if (appLock.session.state.value.enabled) privacyCurtain?.visibility = View.VISIBLE
        super.onStart()
        val wasLocked = appLock.session.state.value.locked
        appLock.session.onForeground()
        // An unlock result can arrive before onStart, which covers the window again.
        // StateFlow may already hold the unlocked state, so Compose need not recompose.
        updatePrivacyCurtain(appLock.session.state.value.canAccessContent)
        if (!wasLocked && appLock.session.state.value.locked) appLock.automaticPromptAttempted = false
        if (appLock.session.state.value.locked && !appLock.automaticPromptAttempted && !appLock.busy.value) {
            appLock.automaticPromptAttempted = true
            openUnlockActivity()
        }
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        // Ask once for every installation, not only after the first pairing. Existing
        // installations can be paired already, and Android 13+ otherwise drops FCM
        // notifications without ever showing the permission prompt.
        requestNotificationPermissionIfNeeded()
        io.nexy.android.ui.settings.UpdateInstallVerification.verifyPendingInstall(this)
        val state = WsRepository.connectionState.value
        if (state != ConnectionState.CONNECTED && state != ConnectionState.CONNECTING) {
            WsRepository.connectFromStore()
        }
    }

    override fun onPostResume() {
        super.onPostResume()
        // onPause can obscure without onStop (e.g. a permission dialog).
        appLock.session.onForeground()
        updatePrivacyCurtain(appLock.session.state.value.canAccessContent)
    }

    private fun automaticallyAuthenticate() {
        if (resumed && appLock.session.state.value.locked && !appLock.automaticPromptAttempted && !appLock.busy.value) {
            appLock.automaticPromptAttempted = true
            openUnlockActivity()
        }
    }

    private fun openUnlockActivity(credentialOnly: Boolean = false) {
        if (appLock.unlockActivityPending || appLock.busy.value || !appLock.session.state.value.locked) return
        appLock.unlockActivityPending = true
        unlockActivityLauncher.launch(Intent(this, AppLockActivity::class.java).apply {
            putExtra(AppLockActivity.EXTRA_CREDENTIAL_ONLY, credentialOnly)
        })
    }

    override fun onPause() {
        resumed = false
        appLock.session.obscure()
        updatePrivacyCurtain(false)
        super.onPause()
    }

    override fun onStop() {
        if (!isChangingConfigurations) appLock.session.onBackground()
        super.onStop()
    }

    fun requestNotificationPermissionIfNeeded() {
        if (!resumed || !appLock.session.state.value.canAccessContent) return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        ) return
        val preferences = getSharedPreferences("nexy_preferences", MODE_PRIVATE)
        if (preferences.getBoolean(NOTIFICATION_PERMISSION_REQUESTED, false)) return
        preferences.edit().putBoolean(NOTIFICATION_PERMISSION_REQUESTED, true).apply()
        notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun updateSecureWindow() {
        if (appLock.session.state.value.enabled || AppLockStore.enabled.value) {
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
    }

    private fun synchronizeProtection(enabled: Boolean) {
        if (appLock.session.state.value.enabled != enabled) {
            appLock.session.synchronizeProtection(enabled)
            appLock.automaticPromptAttempted = false
        }
        updateSecureWindow()
        if (!appLock.session.state.value.canAccessContent) updatePrivacyCurtain(false)
    }

    private fun updatePrivacyCurtain(contentAccessible: Boolean) {
        val state = appLock.session.state.value
        val show = state.enabled && (!contentAccessible || !state.canAccessContent)
        privacyCurtain?.visibility = if (show) View.VISIBLE else View.GONE
        findViewById<View>(android.R.id.content)?.importantForAccessibility =
            if (show) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
    }

    private fun openSecuritySettings() {
        startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
    }
}
