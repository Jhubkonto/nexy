import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  SLASH_COMMANDS,
  executeSlashCommand,
  transformCodeSlashCommand,
  buildUsageBar,
  formatContextUsage,
  type SlashCommandContext
} from '../../renderer/slash-commands'

const clipboardWriteText = vi.fn()

beforeEach(() => {
  Object.defineProperty(window, 'api', {
    value: {
      getVersion: vi.fn().mockResolvedValue('0.1.0'),
      getWorkingDirectory: vi.fn().mockResolvedValue('C:\\workspace'),
      setWorkingDirectory: vi.fn().mockResolvedValue(true),
      updateAgent: vi.fn().mockResolvedValue(true),
      setConversationModel: vi.fn().mockResolvedValue(true),
      setTheme: vi.fn().mockResolvedValue(true),
      saveTextFile: vi.fn().mockResolvedValue('C:\\conversation.md'),
    },
    configurable: true,
    writable: true
  })
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: clipboardWriteText },
    configurable: true
  })
  clipboardWriteText.mockReset()
})

function createContext(): SlashCommandContext {
  return {
    conversationId: 'conv-1',
    chatProjectId: null,
    messages: [],
    activeAgent: null,
    effectiveModelLabel: 'GPT-4o',
    conversationModel: null,
    theme: 'light',
    pushSystemMessage: vi.fn(),
    newChat: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
    setInput: vi.fn(),
    setTheme: vi.fn(),
    loadAgents: vi.fn().mockResolvedValue(undefined),
    loadConversations: vi.fn().mockResolvedValue(undefined),
    buildConversationMarkdown: vi.fn().mockReturnValue('# Conversation Export'),
    deleteMessagesAfter: vi.fn().mockResolvedValue(undefined),
    lastUndoneUserMessageRef: { current: null },
    setMessages: vi.fn(),
    markComplete: vi.fn().mockResolvedValue(undefined),
    markIncomplete: vi.fn().mockResolvedValue(undefined),
    startArtifactGeneration: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeListBranches: vi.fn().mockResolvedValue({ current: 'main', local: ['main'], remote: [] }),
    codeChangeCheckoutBranch: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeNewBranch: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeFetch: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeMergeBranch: vi.fn().mockResolvedValue({ ok: true, conflicted: false, summary: 'up to date' }),
    codeChangeInitRepo: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeDetectCredentials: vi.fn().mockResolvedValue({ remoteUrl: null, host: null, protocol: null, methods: [] }),
    codeChangePull: vi.fn().mockResolvedValue({ ok: true, conflicted: false, summary: 'up to date' }),
    codeChangePushBranch: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeCommit: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeDiscardFile: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeStash: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeStashPop: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeDeleteBranch: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeStageFiles: vi.fn().mockResolvedValue({ ok: true }),
    codeChangeUnstageFiles: vi.fn().mockResolvedValue({ ok: true }),
  }
}

describe('slash-commands', () => {
  it('sc-1: SLASH_COMMANDS includes /help, /clear, /explain, /context', () => {
    const names = SLASH_COMMANDS.map((cmd) => cmd.name)
    expect(names).toEqual(expect.arrayContaining(['/help', '/clear', '/explain', '/context']))
  })

  it('sc-2: transformCodeSlashCommand returns null for non-code commands', () => {
    expect(transformCodeSlashCommand('/help')).toBeNull()
  })

  it("sc-3: transformCodeSlashCommand('/explain hello') returns a prompt containing 'Explain'", () => {
    expect(transformCodeSlashCommand('/explain hello')).toContain('Explain')
  })

  it('sc-4: transformCodeSlashCommand(\'/fix\') with no args returns a prompt', () => {
    expect(transformCodeSlashCommand('/fix')).toContain('Fix')
  })

  it('sc-5: executeSlashCommand returns false for empty input', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('', ctx)).resolves.toBe(false)
  })

  it('sc-6: executeSlashCommand(\'/help\') calls pushSystemMessage and returns \'handled\'', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/help', ctx)).resolves.toBe('handled')
    expect(ctx.pushSystemMessage).toHaveBeenCalled()
  })

  it('sc-7: executeSlashCommand(\'/theme dark\') calls setTheme and returns \'handled\'', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/theme dark', ctx)).resolves.toBe('handled')
    expect(ctx.setTheme).toHaveBeenCalledWith('dark')
  })

  it('sc-8: executeSlashCommand(\'/unknown-command\') returns false', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/unknown-command', ctx)).resolves.toBe(false)
  })

  it('sc-9: a custom command returns \'expanded\' and sets the input to its prompt (not cleared)', async () => {
    const ctx = createContext()
    ctx.activeAgent = { customCommands: [{ name: '/standup', description: 'Daily standup', prompt: 'Summarize what we did today.' }] } as SlashCommandContext['activeAgent']
    await expect(executeSlashCommand('/standup', ctx)).resolves.toBe('expanded')
    expect(ctx.setInput).toHaveBeenCalledWith('Summarize what we did today.')
    expect(ctx.setInput).toHaveBeenCalledTimes(1)
  })

  it('sc-10: /complete calls markComplete and pushes a confirmation', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/complete', ctx)).resolves.toBe('handled')
    expect(ctx.markComplete).toHaveBeenCalledOnce()
    expect(ctx.markIncomplete).not.toHaveBeenCalled()
    expect(ctx.pushSystemMessage).toHaveBeenCalledExactlyOnceWith('Conversation marked complete.')
  })

  it('sc-10b: /complete and /incomplete change nothing without an active conversation', async () => {
    const ctx = createContext()
    ctx.conversationId = null
    await expect(executeSlashCommand('/complete', ctx)).resolves.toBe('handled')
    await expect(executeSlashCommand('/incomplete', ctx)).resolves.toBe('handled')
    expect(ctx.markComplete).not.toHaveBeenCalled()
    expect(ctx.markIncomplete).not.toHaveBeenCalled()
    expect(vi.mocked(ctx.pushSystemMessage).mock.calls).toEqual([['No active conversation.'], ['No active conversation.']])
  })

  it('sc-11: /incomplete calls markIncomplete and pushes a confirmation', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/incomplete', ctx)).resolves.toBe('handled')
    expect(ctx.markIncomplete).toHaveBeenCalledOnce()
    expect(ctx.markComplete).not.toHaveBeenCalled()
    expect(ctx.pushSystemMessage).toHaveBeenCalledExactlyOnceWith('Conversation marked incomplete.')
  })

  it('sc-12: /debrief starts generation against the conversation model', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/debrief', ctx)).resolves.toBe('handled')
    expect(ctx.startArtifactGeneration).toHaveBeenCalledWith('debrief', { model: undefined })
    expect(ctx.pushSystemMessage).not.toHaveBeenCalled()
  })

  it('sc-13: /quiz surfaces an error via pushSystemMessage when it fails to start', async () => {
    const ctx = createContext()
    ctx.startArtifactGeneration = vi.fn().mockResolvedValue({ error: 'No debrief found' })
    await expect(executeSlashCommand('/quiz', ctx)).resolves.toBe('handled')
    expect(ctx.pushSystemMessage).toHaveBeenCalledWith(expect.stringContaining('No debrief found'))
  })

  it('sc-13b: /quiz parses natural-language difficulty, count, and focus', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/quiz hard 10 questions about migrations', ctx)).resolves.toBe('handled')
    expect(ctx.startArtifactGeneration).toHaveBeenCalledWith('quiz', {
      model: undefined,
      quizSpec: { difficulty: 'hard', questionCount: 10, topic: 'migrations' },
    })
  })

  it('sc-13c: /teachback starts a topic-directed spoken exercise', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/teachback on the IPC layer', ctx)).resolves.toBe('handled')
    expect(ctx.startArtifactGeneration).toHaveBeenCalledWith('teachback', {
      model: undefined,
      teachbackSpec: { topic: 'the IPC layer' },
    })
  })

  it('sc-18: /code-branch lists branches', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/code-branch', ctx)).resolves.toBe('handled')
    expect(ctx.codeChangeListBranches).toHaveBeenCalledWith(undefined)
    expect(ctx.pushSystemMessage).toHaveBeenCalledWith(expect.stringContaining('main'))
  })

  it('sc-19: /code-checkout with no branch shows usage', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/code-checkout', ctx)).resolves.toBe('handled')
    expect(ctx.codeChangeCheckoutBranch).not.toHaveBeenCalled()
    expect(ctx.pushSystemMessage).toHaveBeenCalledWith(expect.stringContaining('Usage'))
  })

  it('sc-20: /help <filter> only prints matching commands', async () => {
    const ctx = createContext()
    await expect(executeSlashCommand('/help code', ctx)).resolves.toBe('handled')
    const msg = (ctx.pushSystemMessage as ReturnType<typeof vi.fn>).mock.calls[0][0] as string
    expect(msg).toContain('/code-branch')
    expect(msg).not.toContain('/code-change ')
    expect(msg).not.toContain('/debrief')
  })
})

// ── /usage visual bar ─────────────────────────────────────────────────────────

describe('buildUsageBar', () => {
  it('m10-1: returns all filled blocks when used >= limit', () => {
    const bar = buildUsageBar(100, 100)
    expect(bar).toContain('100%')
    expect(bar).not.toContain('░')
  })

  it('m10-2: returns all empty blocks when used is 0', () => {
    const bar = buildUsageBar(0, 100)
    expect(bar).toContain('0%')
    expect(bar).not.toContain('█')
  })

  it('m10-3: returns ~50% bar when half used', () => {
    const bar = buildUsageBar(50, 100, 20)
    expect(bar).toContain('50%')
    expect(bar).toContain('██████████')
    expect(bar).toContain('░░░░░░░░░░')
  })

  it('m10-4: clamps bar at 100% when used > limit', () => {
    const bar = buildUsageBar(200, 100)
    expect(bar).toContain('100%')
  })
})

describe('formatContextUsage', () => {
  it('m10-5: includes model name and token count in output', () => {
    const out = formatContextUsage(4000, 'gpt-4o')
    expect(out).toContain('gpt-4o')
    expect(out).toMatch(/4[,.]?000/)
  })

  it('m10-6: uses 128k limit for unknown model', () => {
    const out = formatContextUsage(1000, 'unknown-model')
    expect(out).toContain('128k')
  })
})

describe('CLI mode slash commands', () => {
  it('/plan sets the plan mode override on a Claude CLI chat', async () => {
    const ctx = createContext()
    ctx.activeCliBackend = 'claude-cli'
    ctx.setCliMode = vi.fn().mockResolvedValue(undefined)
    const outcome = await executeSlashCommand('/plan', ctx)
    expect(outcome).toBe('handled')
    expect(ctx.setCliMode).toHaveBeenCalledWith('plan')
    expect((ctx.pushSystemMessage as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain('plan')
  })

  it('/plan on a BYOK chat explains it needs a CLI backend and sets nothing', async () => {
    const ctx = createContext()
    ctx.activeCliBackend = null
    ctx.setCliMode = vi.fn()
    await executeSlashCommand('/plan', ctx)
    expect(ctx.setCliMode).not.toHaveBeenCalled()
    expect((ctx.pushSystemMessage as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain('CLI-backed')
  })

  it('/sandbox-full on a Claude CLI chat reports the backend mismatch', async () => {
    const ctx = createContext()
    ctx.activeCliBackend = 'claude-cli'
    ctx.setCliMode = vi.fn()
    await executeSlashCommand('/sandbox-full', ctx)
    expect(ctx.setCliMode).not.toHaveBeenCalled()
    expect((ctx.pushSystemMessage as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain('Codex CLI')
  })

  it('/mode-default clears the override', async () => {
    const ctx = createContext()
    ctx.activeCliBackend = 'codex-cli'
    ctx.setCliMode = vi.fn().mockResolvedValue(undefined)
    await executeSlashCommand('/mode-default', ctx)
    expect(ctx.setCliMode).toHaveBeenCalledWith(null)
  })

  it('/init passes through as a chat message on Claude CLI and is blocked elsewhere', async () => {
    const claudeCtx = createContext()
    claudeCtx.activeCliBackend = 'claude-cli'
    expect(await executeSlashCommand('/init', claudeCtx)).toBe(false)

    const byokCtx = createContext()
    byokCtx.activeCliBackend = null
    expect(await executeSlashCommand('/init', byokCtx)).toBe('handled')
    expect((byokCtx.pushSystemMessage as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain('Claude CLI')
  })
})

describe('/usage slash command (M.10)', () => {
  it('m10-7: /usage outputs a visual bar and message counts', async () => {
    const ctx = createContext()
    ctx.messages = [
      { id: '1', role: 'user', content: 'Hello world', timestamp: 1 },
      { id: '2', role: 'assistant', content: 'Hi there', timestamp: 2 },
    ]
    await executeSlashCommand('/usage', ctx)
    const msg = (ctx.pushSystemMessage as ReturnType<typeof vi.fn>).mock.calls[0][0] as string
    expect(msg).toContain('Session usage')
    expect(msg).toContain('1 user' )
    expect(msg).toMatch(/\[.*\]/)  // usage bar brackets
    expect(msg).toContain('%')
  })
})
