package io.nexy.android.security

import android.content.Intent
import android.app.Application
import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

enum class AuthenticationPurpose { Unlock, Enable, Disable }

class AppLockViewModel(
    val session: AppLockSession = AppLockSession(AppLockStore.enabled.value, SystemClock::elapsedRealtime),
) : ViewModel() {
    val busy = MutableStateFlow(false)
    val error = MutableStateFlow<String?>(null)
    var purpose: AuthenticationPurpose? = null
    var credentialPending = false
    var initialIntentQueued = false
    var automaticPromptAttempted = false
    var unlockActivityPending = false
    private val incoming = ArrayDeque<Intent>()
    val pendingDeeplink = MutableStateFlow<String?>(null)
    private val incomingVersion = MutableStateFlow(0)
    private var processingIntents = false

    fun processIntents(application: Application) {
        if (processingIntents) return
        processingIntents = true
        viewModelScope.launch {
            incomingVersion.collect {
                while (incoming.isNotEmpty()) {
                    session.state.first { it.canAccessContent }
                    val intent = incoming.first()
                    val shared = try {
                        io.nexy.android.share.ShareIntentRepository.import(application, intent)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        error.value = "Unable to import shared content. Please share it again."
                        null
                    }
                    val route = shared?.let { result ->
                        result.conversationId?.let { id ->
                            "chat/${android.net.Uri.encode(id)}?shareId=${android.net.Uri.encode(result.batch.id)}"
                        } ?: "share/${android.net.Uri.encode(result.batch.id)}"
                    } ?: intent.getStringExtra("deeplink")
                        ?: intent.getStringExtra(io.nexy.android.share.SHARE_CONVERSATION_ID)?.let {
                            "chat/${android.net.Uri.encode(it)}"
                        }
                    pendingDeeplink.first { it == null }
                    session.state.first { it.canAccessContent }
                    io.nexy.android.notification.ActivityBadgeManager.markIntentSeen(application, intent)
                    if (route != null) pendingDeeplink.value = route
                    incoming.removeFirst()
                }
            }
        }
    }

    fun enqueue(intent: Intent) {
        incoming.addLast(Intent(intent))
        incomingVersion.value++
    }

    fun authenticationFailed(message: String?) {
        purpose = null
        credentialPending = false
        busy.value = false
        error.value = message
    }
}
