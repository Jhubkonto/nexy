package io.nexy.android.security

import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.cancel
import io.nexy.android.ui.theme.NexyTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppLockGateTest {
    @get:Rule val compose = createComposeRule()

    @Test fun coldStartDoesNotExposeOrComposeProtectedContent() {
        var compositions = 0
        compose.setContent {
            NexyTheme {
                AppLockGate(AppLockState(true), false, null, {}, {}, {}, {}) {
                    compositions++
                    Text("Private conversation")
                }
            }
        }
        compose.onNodeWithText("Nexy is locked").assertIsDisplayed()
        compose.onNodeWithText("Private conversation").assertDoesNotExist()
        compose.runOnIdle { assertEquals(0, compositions) }
    }

    @Test fun lockHidesAccessibilityAndPreservesDraftUntilSuccessfulUnlock() {
        var state by mutableStateOf(AppLockState(true, locked = false, obscured = false))
        var unlockRequests = 0
        compose.setContent {
            NexyTheme {
                AppLockGate(state, false, null, { unlockRequests++ }, {}, {}, {}) {
                    var draft by remember { mutableStateOf("") }
                    OutlinedTextField(value = draft, onValueChange = { draft = it }, label = { Text("Draft") })
                }
            }
        }
        compose.onNodeWithText("Draft").performTextInput("Keep this draft")
        compose.runOnIdle { state = state.copy(locked = true) }
        compose.onNodeWithText("Keep this draft").assertDoesNotExist()
        compose.onNodeWithText("Unlock").performClick()
        compose.runOnIdle { assertEquals(1, unlockRequests) }
        compose.onNodeWithText("Nexy is locked").assertIsDisplayed()
        compose.runOnIdle { state = state.copy(locked = false) }
        compose.onNodeWithText("Keep this draft").assertIsDisplayed()
    }

    @Test fun incomingNavigationWaitsForSuccessfulAuthentication() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val application = instrumentation.targetContext.applicationContext as android.app.Application
        val model = AppLockViewModel(AppLockSession(true) { 0L })
        try {
            instrumentation.runOnMainSync {
                model.enqueue(android.content.Intent().putExtra("deeplink", "chat/private"))
                model.processIntents(application)
                model.authenticationFailed("Cancelled")
            }
            instrumentation.waitForIdleSync()
            assertNull(model.pendingDeeplink.value)
            instrumentation.runOnMainSync { model.session.authenticated() }
            compose.waitUntil { model.pendingDeeplink.value != null }
            assertEquals("chat/private", model.pendingDeeplink.value)
        } finally {
            instrumentation.runOnMainSync { model.viewModelScope.cancel() }
        }
    }
}
