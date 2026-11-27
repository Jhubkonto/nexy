package io.nexy.android.notification

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import io.nexy.android.data.WsRepository

class ApprovalActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // Also reject PendingIntents created before protection was enabled.
        if (io.nexy.android.security.AppLockStore.enabled.value) return
        val requestId = intent.getStringExtra(ApprovalNotificationManager.EXTRA_REQUEST_ID) ?: return
        when (intent.action) {
            ApprovalNotificationManager.ACTION_APPROVE -> {
                WsRepository.sendOrQueue("tool:approve", mapOf("requestId" to requestId))
                ApprovalNotificationManager.vibrateDecision(context, approved = true)
            }
            ApprovalNotificationManager.ACTION_REJECT -> {
                WsRepository.sendOrQueue("tool:reject", mapOf("requestId" to requestId))
                ApprovalNotificationManager.vibrateDecision(context, approved = false)
            }
        }
        // Signal HomeViewModel to clear the in-app dialog immediately — before the
        // tool finishes running and ChatToolCallEvent arrives.
        WsRepository.approvalResolvedViaNotification.tryEmit(requestId)
        ActivityBadgeManager.markSeen(
            context,
            ActivityBadgeManager.approvalDestination(requestId),
        )
    }
}
