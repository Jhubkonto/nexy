package io.nexy.android.security

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

data class AppLockState(
    val enabled: Boolean,
    val locked: Boolean = enabled,
    val obscured: Boolean = enabled,
) {
    val canAccessContent: Boolean get() = !locked && !obscured
}

/** Memory-only session. A new activity's ViewModel starts locked; rotation retains it. */
class AppLockSession(enabled: Boolean, private val elapsedRealtime: () -> Long) {
    companion object { const val TIMEOUT_MS = 60_000L }

    private val mutableState = MutableStateFlow(AppLockState(enabled))
    val state = mutableState.asStateFlow()
    private var backgroundedAt: Long? = null

    fun onBackground() {
        if (backgroundedAt == null) backgroundedAt = elapsedRealtime()
        obscure()
    }

    fun obscure() {
        if (state.value.enabled) mutableState.value = state.value.copy(obscured = true)
    }

    fun onForeground() {
        val expired = backgroundedAt?.let { elapsedRealtime() - it >= TIMEOUT_MS } == true
        backgroundedAt = null
        mutableState.value = state.value.copy(
            locked = state.value.enabled && (state.value.locked || expired),
            obscured = false,
        )
    }

    fun lock() {
        if (state.value.enabled) mutableState.value = state.value.copy(locked = true)
    }

    fun authenticated(enabled: Boolean = state.value.enabled) {
        backgroundedAt = null
        mutableState.value = AppLockState(enabled, locked = false, obscured = false)
    }

    /** Another activity may have changed the installation's protection preference. */
    fun synchronizeProtection(enabled: Boolean) {
        if (enabled == state.value.enabled) return
        backgroundedAt = null
        mutableState.value = AppLockState(enabled)
    }
}
