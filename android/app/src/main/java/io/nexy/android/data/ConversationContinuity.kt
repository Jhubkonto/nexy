package io.nexy.android.data

import io.nexy.android.data.model.HistoryMessage
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONObject

/** Same version-one wire record as desktop. Display text remains independent. */
internal object ConversationContinuity {
    fun submitted(text: String, images: List<Map<*, *>>, backend: String): String {
        val content: Any = if (images.isEmpty()) text else JSONArray().apply {
            put(JSONObject().put("type", "text").put("text", text))
            images.forEach { image ->
                put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", image["dataUrl"])))
            }
        }
        return JSONObject().put("version", 1).put("backend", backend).put("status", "complete")
            .put("submitted", content).put("exchange", JSONArray()).toString()
    }

    fun assistant(text: String, backend: String, interrupted: Boolean = false): String =
        JSONObject().put("version", 1).put("backend", backend).put("status", if (interrupted) "interrupted" else "complete")
            .put("exchange", JSONArray().put(JSONObject().put("role", "assistant").put("content", text))).toString()

    private fun record(message: HistoryMessage): JSONObject? = runCatching {
        JSONObject(message.continuationJson ?: return null).takeIf {
            it.optInt("version") == 1 && it.optJSONArray("exchange") != null && validExchange(it.getJSONArray("exchange"))
        }
    }.getOrNull()

    private fun validExchange(exchange: JSONArray): Boolean {
        val pending = mutableSetOf<String>()
        val seen = mutableSetOf<String>()
        for (index in 0 until exchange.length()) {
            val message = exchange.optJSONObject(index) ?: return false
            when (message.optString("role")) {
                "tool" -> if (!pending.remove(message.optString("tool_call_id"))) return false
                "assistant", "user" -> {
                    if (pending.isNotEmpty()) return false
                    val calls = message.optJSONArray("tool_calls") ?: JSONArray()
                    for (callIndex in 0 until calls.length()) {
                        val call = calls.optJSONObject(callIndex) ?: return false
                        val id = call.optString("id")
                        if (id.isBlank() || !seen.add(id) || call.optJSONObject("function") == null) return false
                        pending.add(id)
                    }
                }
                else -> return false
            }
        }
        return pending.isEmpty()
    }

    private fun text(content: Any?): String = when (content) {
        is String -> content
        is JSONArray -> (0 until content.length()).mapNotNull { index ->
            content.optJSONObject(index)?.takeIf { it.optString("type") == "text" }?.optString("text")
        }.joinToString("\n")
        else -> ""
    }

    private fun images(content: Any?): List<Map<*, *>> {
        if (content !is JSONArray) return emptyList()
        return (0 until content.length()).mapNotNull { index ->
            val url = content.optJSONObject(index)?.optJSONObject("image_url")?.optString("url")
            url?.takeIf { it.startsWith("data:image/") }?.let { mapOf("dataUrl" to it) }
        }
    }

    fun restore(history: List<HistoryMessage>): List<HistoryMessage> = history.mapNotNull { message ->
        if (message.role != "user" && message.role != "assistant") return@mapNotNull null
        if (message.role == "assistant" && Regex("^(This request is too large for |The request exceeds the model context budget|codex exited with code [0-9]+:[\\s\\S]*input_too_large)", RegexOption.IGNORE_CASE).containsMatchIn(message.content)) return@mapNotNull null
        val saved = record(message)
        if (message.role == "user" && saved?.has("submitted") == true) {
            val content = saved.get("submitted")
            message.copy(content = text(content), requestImages = images(content))
        } else message.copy(requestImages = emptyList())
    }

    fun revision(history: List<HistoryMessage>): String {
        val source = JSONArray().apply { history.forEach { put(JSONArray().put(it.id).put(it.content).put(it.continuationJson)) } }
        return MessageDigest.getInstance("SHA-256").digest(("text-only-history-v2\n" + source.toString()).toByteArray())
            .joinToString("") { "%02x".format(it) }
    }

    fun estimatedTokens(message: HistoryMessage): Int = (message.content.length + 3) / 4 + message.requestImages.size * 1000 + 12

    fun imageDescription(url: String, history: List<HistoryMessage>): String {
        val key = MessageDigest.getInstance("SHA-256").digest(url.toByteArray()).joinToString("") { "%02x".format(it) }
        for (message in history.asReversed()) {
            val text = record(message)?.optJSONObject("imageDescriptions")?.optString(key)
            if (!text.isNullOrBlank()) return text
        }
        return "[Image attached — OCR unavailable]"
    }
}
