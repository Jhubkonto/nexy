package io.nexy.android.security

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLockSessionTest {
    private var now = 0L
    private fun session(enabled: Boolean = true) = AppLockSession(enabled) { now }

    @Test fun disabledNeverLocks() {
        val session = session(false)
        session.onBackground()
        now += 120_000
        session.onForeground()
        session.lock()
        assertTrue(session.state.value.canAccessContent)
    }

    @Test fun freshLaunchRequiresAuthentication() {
        val session = session()
        session.onForeground()
        assertTrue(session.state.value.locked)
        assertFalse(session.state.value.canAccessContent)
    }

    @Test fun returnBeforeOneMinutePreservesSession() {
        val session = session()
        session.authenticated()
        session.onBackground()
        assertFalse(session.state.value.canAccessContent)
        now = 59_999
        session.onForeground()
        assertTrue(session.state.value.canAccessContent)
    }

    @Test fun locksAtExactlyOneMinute() {
        val session = session()
        session.authenticated()
        session.onBackground()
        now = 60_000
        session.onForeground()
        assertTrue(session.state.value.locked)
    }

    @Test fun foregroundReadingDoesNotExpire() {
        val session = session()
        session.authenticated()
        now = 600_000
        session.onForeground()
        assertTrue(session.state.value.canAccessContent)
    }

    @Test fun repeatedBackgroundCallsCannotExtendTimeout() {
        val session = session()
        session.authenticated()
        session.onBackground()
        now = 45_000
        session.onBackground()
        now = 60_000
        session.onForeground()
        assertTrue(session.state.value.locked)
    }

    @Test fun eachBackgroundVisitHasItsOwnTimeout() {
        val session = session()
        session.authenticated()
        session.onBackground()
        now = 45_000
        session.onForeground()
        session.onBackground()
        now = 90_000
        session.onForeground()
        assertTrue(session.state.value.canAccessContent)
    }

    @Test fun configurationChangeKeepsRetainedSession() {
        val session = session()
        session.authenticated()
        // Activity obscures on pause, but does not background on a configuration change.
        session.obscure()
        now = 120_000
        session.onForeground()
        assertTrue(session.state.value.canAccessContent)
    }

    @Test fun newActivityCannotReusePreviousUnlock() {
        session().authenticated()
        assertTrue(session().state.value.locked)
    }

    @Test fun cancellationOrFailureDoesNotUnlockOnForeground() {
        val session = session()
        repeat(3) {
            session.onBackground()
            session.onForeground()
        }
        assertTrue(session.state.value.locked)
    }

    @Test fun closingLocksImmediately() {
        val session = session()
        session.authenticated()
        session.lock()
        session.onForeground()
        assertTrue(session.state.value.locked)
    }

    @Test fun successfulAuthenticationResetsExpiredTimer() {
        val session = session()
        session.onBackground()
        now = 120_000
        session.authenticated()
        session.onForeground()
        assertTrue(session.state.value.canAccessContent)
    }

    @Test fun authenticatedPreferenceChangesUpdateSession() {
        val session = session(false)
        session.authenticated(enabled = true)
        assertTrue(session.state.value.enabled)
        assertTrue(session.state.value.canAccessContent)
        session.lock()
        session.authenticated(enabled = false)
        assertFalse(session.state.value.enabled)
        assertTrue(session.state.value.canAccessContent)
    }

    @Test fun enablingInAnotherActivityLocksAnExistingSession() {
        val session = session(false)
        session.synchronizeProtection(true)
        session.onForeground()
        assertTrue(session.state.value.enabled)
        assertTrue(session.state.value.locked)
    }

    @Test fun unchangedPreferenceDoesNotRelockAnAuthenticatedSession() {
        val session = session()
        session.authenticated()
        session.synchronizeProtection(true)
        assertTrue(session.state.value.canAccessContent)
    }

    @Test fun authenticatedDisableInAnotherActivityClearsProtection() {
        val session = session()
        session.synchronizeProtection(false)
        assertTrue(session.state.value.canAccessContent)
        assertFalse(session.state.value.enabled)
    }
}
