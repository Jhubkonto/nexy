package io.nexy.android.security

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationPrivacyTest {
    @Test fun protectionRedactsEveryNotificationKindAndBlocksDecisions() {
        val privacy = NotificationPrivacy(true)
        listOf("Response ready", "Quiz ready", "Debrief ready", "Review required: private task", "Tool Request").forEach {
            assertEquals("Nexy", privacy.title(it))
        }
        assertEquals("Open Nexy to view activity", privacy.text("secret conversation or tool name"))
        assertFalse(privacy.allowApprovalActions)
    }

    @Test fun disabledPreservesNotificationContentAndDecisions() {
        val privacy = NotificationPrivacy(false)
        assertEquals("Response ready", privacy.title("Response ready"))
        assertEquals("My chat", privacy.text("My chat"))
        assertTrue(privacy.allowApprovalActions)
    }
}
