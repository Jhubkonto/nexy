package io.nexy.android.ui.prompts

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.nexy.android.ui.theme.NexyTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CreatePromptSheetTest {
    @get:Rule
    val composeRule = createComposeRule()

    private val longBody = (1..150).joinToString("\n") { "Prompt instruction $it" }

    @Test
    fun pastingLongBodyKeepsCreateVisibleAndPreservesText() {
        var createdBody: String? = null
        var createdScope: String? = null
        composeRule.setContent {
            var body by remember { mutableStateOf("Short prompt") }
            var scope by remember { mutableStateOf("global") }
            NexyTheme {
                CreatePromptSheet(
                    title = "Long prompt",
                    body = body,
                    description = "",
                    category = "General",
                    tags = "",
                    scope = scope,
                    showProjectScope = true,
                    onTitleChange = {},
                    onBodyChange = { body = it },
                    onDescriptionChange = {},
                    onCategoryChange = {},
                    onTagsChange = {},
                    onScopeChange = { scope = it },
                    onConfirm = { createdBody = body; createdScope = scope },
                    onDismiss = {},
                )
            }
        }

        composeRule.onNodeWithText("Body").performScrollTo().performClick()
        composeRule.onNodeWithText("Body").performTextReplacement(longBody)
        composeRule.onNodeWithText("Create").assertIsDisplayed().assertIsEnabled()
        composeRule.onNodeWithText("Cancel").assertIsDisplayed()

        composeRule.onNodeWithText("Tags (comma-separated)").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Project only").performScrollTo().performClick()
        composeRule.onNodeWithText("Title").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Create").assertIsDisplayed().performClick()

        assertEquals(longBody, createdBody)
        assertEquals("project", createdScope)
    }

    @Test
    fun prefilledLongBodyKeepsCancelVisible() {
        var dismissed = false
        composeRule.setContent {
            NexyTheme {
                CreatePromptSheet(
                    title = "Saved message",
                    body = longBody,
                    description = "",
                    category = "General",
                    tags = "",
                    scope = "global",
                    showProjectScope = false,
                    onTitleChange = {},
                    onBodyChange = {},
                    onDescriptionChange = {},
                    onCategoryChange = {},
                    onTagsChange = {},
                    onScopeChange = {},
                    onConfirm = {},
                    onDismiss = { dismissed = true },
                )
            }
        }

        composeRule.onNodeWithText("Create").assertIsDisplayed().assertIsEnabled()
        composeRule.onNodeWithText("Cancel").assertIsDisplayed().performClick()
        assertTrue(dismissed)
    }
}
