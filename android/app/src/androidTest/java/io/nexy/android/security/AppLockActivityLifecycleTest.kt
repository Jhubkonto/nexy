package io.nexy.android.security

import android.app.Activity
import android.app.Application
import android.app.Instrumentation.ActivityResult
import android.content.Context
import android.os.Bundle
import android.view.View
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import io.nexy.android.MainActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppLockActivityLifecycleTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    @Test
    @SdkSuppress(minSdkVersion = 29)
    fun authenticationBeforeStartRevealsContentWithoutRecomposition() = withAppLock {
        val application = instrumentation.targetContext.applicationContext as Application
        val visibilityAtStart = mutableListOf<Int>()
        var authenticated = false
        val callbacks = object : Application.ActivityLifecycleCallbacks {
            override fun onActivityPreStarted(activity: Activity) {
                if (activity is MainActivity && !authenticated) {
                    // Reproduce an unlock result delivered before MainActivity.onStart.
                    ViewModelProvider(activity)[AppLockViewModel::class.java].session.authenticated()
                    authenticated = true
                }
            }

            override fun onActivityPostStarted(activity: Activity) {
                if (activity is MainActivity) {
                    // Inspect synchronously, before Compose gets a frame to recompose.
                    visibilityAtStart += curtain(activity).visibility
                }
            }

            override fun onActivityCreated(activity: Activity, state: Bundle?) {}
            override fun onActivityStarted(activity: Activity) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivityStopped(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        }
        application.registerActivityLifecycleCallbacks(callbacks)
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                instrumentation.waitForIdleSync()
                scenario.onActivity { assertContentAccessible(it) }

                repeat(3) {
                    scenario.moveToState(Lifecycle.State.CREATED)
                    scenario.moveToState(Lifecycle.State.RESUMED)
                    scenario.onActivity { assertContentAccessible(it) }
                }

                scenario.recreate()
                scenario.onActivity { assertContentAccessible(it) }
                assertEquals(List(5) { View.GONE }, visibilityAtStart)
            }
        } finally {
            application.unregisterActivityLifecycleCallbacks(callbacks)
        }
    }

    @Test fun cancelledAuthenticationKeepsPrivacyCurtain() = withAppLock {
        val monitor = instrumentation.addMonitor(
            AppLockActivity::class.java.name, ActivityResult(Activity.RESULT_CANCELED, null), true,
        )
        try {
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                instrumentation.waitForIdleSync()
                scenario.onActivity { activity ->
                    val session = ViewModelProvider(activity)[AppLockViewModel::class.java].session
                    assertTrue(session.state.value.locked)
                    assertEquals(View.VISIBLE, curtain(activity).visibility)
                    assertEquals(
                        View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS,
                        activity.findViewById<View>(android.R.id.content).importantForAccessibility,
                    )
                }
            }
        } finally {
            instrumentation.removeMonitor(monitor)
        }
    }

    private fun assertContentAccessible(activity: MainActivity) {
        val session = ViewModelProvider(activity)[AppLockViewModel::class.java].session
        assertTrue(session.state.value.enabled)
        assertTrue(session.state.value.canAccessContent)
        assertEquals(View.GONE, curtain(activity).visibility)
        assertEquals(
            View.IMPORTANT_FOR_ACCESSIBILITY_AUTO,
            activity.findViewById<View>(android.R.id.content).importantForAccessibility,
        )
    }

    private fun curtain(activity: MainActivity): View =
        activity.window.decorView.findViewWithTag("app_lock_privacy_curtain")

    private fun withAppLock(test: () -> Unit) {
        val context = instrumentation.targetContext
        val preferences = context.getSharedPreferences("nexy_app_lock", Context.MODE_PRIVATE)
        val wasEnabled = preferences.getBoolean("enabled", false)
        val appPreferences = context.getSharedPreferences("nexy_preferences", Context.MODE_PRIVATE)
        val hadNotificationPreference = appPreferences.contains("notification_permission_requested")
        val notificationRequested = appPreferences.getBoolean("notification_permission_requested", false)
        // Seed the installation preference before MainActivity and its ViewModel are created.
        preferences.edit().putBoolean("enabled", true).commit()
        appPreferences.edit().putBoolean("notification_permission_requested", true).commit()
        instrumentation.runOnMainSync { AppLockStore.init(context) }
        try {
            test()
        } finally {
            preferences.edit().putBoolean("enabled", wasEnabled).commit()
            appPreferences.edit().apply {
                if (hadNotificationPreference) putBoolean("notification_permission_requested", notificationRequested)
                else remove("notification_permission_requested")
            }.commit()
            instrumentation.runOnMainSync { AppLockStore.init(context) }
        }
    }
}
