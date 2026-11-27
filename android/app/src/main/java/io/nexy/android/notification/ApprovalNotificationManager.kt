package io.nexy.android.notification

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.content.ContextCompat
import io.nexy.android.MainActivity
import io.nexy.android.NexyApp
import io.nexy.android.security.AppLockStore
import io.nexy.android.security.NotificationPrivacy

object ApprovalNotificationManager {

    const val ACTION_APPROVE = "io.nexy.android.ACTION_APPROVE"
    const val ACTION_REJECT = "io.nexy.android.ACTION_REJECT"
    const val EXTRA_REQUEST_ID = "requestId"

    fun show(context: Context, requestId: String, toolName: String) = synchronized(AppLockStore) {
        val privacy = NotificationPrivacy(AppLockStore.enabled.value)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) return

        val destination = ActivityBadgeManager.approvalDestination(requestId)
        ActivityBadgeManager.record(context, destination)
        val nm = context.getSystemService(NotificationManager::class.java)

        val openIntent = PendingIntent.getActivity(
            context, requestId.hashCode(),
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(ActivityBadgeManager.EXTRA_DESTINATION, destination)
                putExtra("deeplink", "home")
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val builder = Notification.Builder(context, NexyApp.APPROVAL_CHANNEL_ID)
            .setSmallIcon(io.nexy.android.R.drawable.ic_notification)
            .setContentTitle(privacy.title("Tool Request"))
            .setContentText(privacy.text(toolName))
            .setVisibility(if (privacy.protected) Notification.VISIBILITY_SECRET else Notification.VISIBILITY_PRIVATE)
            .setContentIntent(openIntent)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_STATUS)
            .setNumber(1)
            .setBadgeIconType(Notification.BADGE_ICON_SMALL)

        if (privacy.allowApprovalActions) {
            val approveIntent = PendingIntent.getBroadcast(
                context, requestId.hashCode(),
                Intent(context, ApprovalActionReceiver::class.java).apply {
                    action = ACTION_APPROVE
                    putExtra(EXTRA_REQUEST_ID, requestId)
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

            val rejectIntent = PendingIntent.getBroadcast(
                context, requestId.hashCode(),
                Intent(context, ApprovalActionReceiver::class.java).apply {
                    action = ACTION_REJECT
                    putExtra(EXTRA_REQUEST_ID, requestId)
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

            builder
                .addAction(Notification.Action.Builder(null, "Approve", approveIntent).build())
                .addAction(Notification.Action.Builder(null, "Reject", rejectIntent).build())
        } else {
            builder.addAction(Notification.Action.Builder(null, "Open Nexy to review", openIntent).build())
        }

        nm.notify(ActivityBadgeManager.notificationId(destination), builder.build())
    }

    fun cancel(context: android.content.Context) {
        ActivityBadgeManager.markSeenWithPrefix(context, "approval:")
    }

    fun vibrateDecision(context: Context, approved: Boolean) {
        val durationMs = if (approved) 50L else 100L
        val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Vibrator::class.java)
        } ?: return

        if (!vibrator.hasVibrator()) return
        vibrator.vibrate(VibrationEffect.createOneShot(durationMs, VibrationEffect.DEFAULT_AMPLITUDE))
    }
}
