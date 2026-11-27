package io.nexy.android.security

class NotificationPrivacy(val protected: Boolean) {
    val allowApprovalActions: Boolean get() = !protected
    fun title(value: String): String = if (protected) "Nexy" else value
    fun text(value: String): String = if (protected) "Open Nexy to view activity" else value
}
