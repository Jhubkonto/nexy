package io.nexy.android.security

import android.app.NotificationManager
import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Installation-local preference, deliberately separate from synced/exported settings. */
object AppLockStore {
    private lateinit var preferences: SharedPreferences
    private val mutableEnabled = MutableStateFlow(false)
    val enabled = mutableEnabled.asStateFlow()

    fun init(context: Context) {
        preferences = context.getSharedPreferences("nexy_app_lock", Context.MODE_PRIVATE)
        mutableEnabled.value = preferences.getBoolean("enabled", false)
    }

    // Only the system-authentication success callback may change protection.
    @Synchronized
    internal fun setEnabledAfterAuthentication(context: Context, enabled: Boolean): Boolean {
        if (!preferences.edit().putBoolean("enabled", enabled).commit()) return false
        mutableEnabled.value = enabled
        if (enabled) {
            context.getSystemService(NotificationManager::class.java)?.cancelAll()
            io.nexy.android.share.ShareTargetPublisher.publish(context, emptyList())
        }
        return true
    }
}
