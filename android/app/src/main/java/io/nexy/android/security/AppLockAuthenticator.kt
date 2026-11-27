package io.nexy.android.security

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.os.Build
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity

/** Recreated with the activity so AndroidX can reconnect a prompt after rotation. */
class AppLockAuthenticator(
    private val activity: FragmentActivity,
    private val model: AppLockViewModel,
    private val onAuthenticated: () -> Unit,
) {
    private val keyguard = activity.getSystemService(KeyguardManager::class.java)
    private val credentialLauncher = activity.registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        // A process restart cannot restore an authentication transaction.
        if (model.credentialPending && model.purpose != null) {
            if (result.resultCode == Activity.RESULT_OK) succeeded()
            else model.authenticationFailed("Authentication cancelled. Try again to unlock Nexy.")
        }
    }

    private val prompt = BiometricPrompt(
        activity,
        ContextCompat.getMainExecutor(activity),
        object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = succeeded()

            override fun onAuthenticationFailed() {
                model.error.value = "Fingerprint not recognized. Try again or use your screen lock."
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                if (model.purpose == null || model.credentialPending) return
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R && errorCode in setOf(
                        BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                        BiometricPrompt.ERROR_LOCKOUT,
                        BiometricPrompt.ERROR_LOCKOUT_PERMANENT,
                        BiometricPrompt.ERROR_HW_UNAVAILABLE,
                    )) {
                    authenticateWithCredential()
                } else {
                    model.authenticationFailed(errString.toString())
                }
            }
        },
    )

    fun hasScreenLock(): Boolean = keyguard.isDeviceSecure

    fun authenticate(purpose: AuthenticationPurpose, credentialOnly: Boolean = false) {
        if (model.busy.value) return
        if (!hasScreenLock()) {
            model.authenticationFailed("Set up a device PIN, password, or pattern in Android security settings first.")
            return
        }
        model.purpose = purpose
        model.busy.value = true
        model.error.value = null
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R && (credentialOnly ||
                BiometricManager.from(activity).canAuthenticate(BIOMETRIC_STRONG) != BiometricManager.BIOMETRIC_SUCCESS)) {
            authenticateWithCredential()
            return
        }
        val builder = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Unlock Nexy")
            .setSubtitle(when (purpose) {
                AuthenticationPurpose.Enable -> "Verify your identity to enable App lock"
                AuthenticationPurpose.Disable -> "Verify your identity to disable App lock"
                AuthenticationPurpose.Unlock -> "Verify your identity to continue"
            })
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            builder.setAllowedAuthenticators(if (credentialOnly) DEVICE_CREDENTIAL else BIOMETRIC_STRONG or DEVICE_CREDENTIAL)
        } else {
            builder.setAllowedAuthenticators(BIOMETRIC_STRONG).setNegativeButtonText("Use screen lock")
        }
        runCatching { prompt.authenticate(builder.build()) }
            .onFailure { model.authenticationFailed("Unable to open authentication. Try your device screen lock.") }
    }

    @Suppress("DEPRECATION")
    private fun authenticateWithCredential() {
        val intent: Intent? = keyguard.createConfirmDeviceCredentialIntent("Unlock Nexy", "Verify your device screen lock")
        if (intent == null) {
            model.authenticationFailed("Device screen lock is unavailable. Check Android security settings.")
            return
        }
        model.credentialPending = true
        runCatching { credentialLauncher.launch(intent) }
            .onFailure { model.authenticationFailed("Unable to open your device screen lock. Try again.") }
    }

    private fun succeeded() {
        val purpose = model.purpose ?: return
        val enabled = when (purpose) {
            AuthenticationPurpose.Enable -> true
            AuthenticationPurpose.Disable -> false
            AuthenticationPurpose.Unlock -> model.session.state.value.enabled
        }
        if (purpose != AuthenticationPurpose.Unlock &&
            !AppLockStore.setEnabledAfterAuthentication(activity, enabled)) {
            model.authenticationFailed("Unable to save App lock settings. Try again.")
            return
        }
        model.authenticationFailed(null)
        model.automaticPromptAttempted = false
        model.session.authenticated(enabled)
        onAuthenticated()
    }
}
