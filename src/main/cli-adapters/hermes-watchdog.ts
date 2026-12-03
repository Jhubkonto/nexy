import type { HermesInactivitySettings } from '../../shared/hermes'

export class HermesInactivityError extends Error {
  constructor(seconds: number) {
    super(`Hermes stopped after ${seconds} seconds without model progress. Check the selected profile's connection in Settings → CLI Tools, then Retry.`)
    this.name = 'HermesInactivityError'
  }
}

/** Turn-owned state: only executing tools and outstanding approvals suspend model waiting. */
export class HermesTurnWatchdog {
  private modelTimers: NodeJS.Timeout[] = []
  private readonly tools = new Map<string, NodeJS.Timeout>()
  private approvals = 0
  private stopped = false
  private warned = false

  constructor(
    private readonly settings: HermesInactivitySettings,
    private readonly activity: (label: string) => void,
    private readonly timeout: (error: HermesInactivityError) => void,
  ) { this.progress() }

  progress(): void {
    this.clearModelTimers()
    if (this.warned && !this.stopped) {
      this.warned = false
      this.activity('Hermes progress resumed')
    }
    if (this.stopped || this.tools.size || this.approvals) return
    this.modelTimers = [
      this.timer(() => {
        this.warned = true
        this.activity('Hermes has made no model progress; check the model connection or Stop.')
      }, this.settings.warningSeconds * 1000),
      this.timer(() => {
        this.dispose()
        this.timeout(new HermesInactivityError(this.settings.cancelSeconds))
      }, this.settings.cancelSeconds * 1000),
    ]
  }

  tool(id: string, status: string, meaningfulProgress: boolean): void {
    if (this.stopped) return
    if (status === 'completed' || status === 'failed') {
      const timer = this.tools.get(id)
      if (timer) {
        clearTimeout(timer)
        this.tools.delete(id)
        this.progress()
      }
    } else if (status === 'in_progress' || this.tools.has(id)) {
      if (!this.tools.has(id) || meaningfulProgress) {
        clearTimeout(this.tools.get(id))
        this.tools.set(id, this.timer(() => this.activity('Hermes tool has made no progress for five minutes. It is still running; use Stop to cancel.'), 300_000))
      }
      this.clearModelTimers()
    }
  }

  approval(waiting: boolean): void {
    this.approvals = Math.max(0, this.approvals + (waiting ? 1 : -1))
    this.progress()
  }

  dispose(): void {
    this.stopped = true
    this.clearModelTimers()
    for (const timer of this.tools.values()) clearTimeout(timer)
    this.tools.clear()
  }

  private timer(callback: () => void, ms: number): NodeJS.Timeout {
    const timer = setTimeout(callback, ms)
    timer.unref?.()
    return timer
  }

  private clearModelTimers(): void {
    for (const timer of this.modelTimers) clearTimeout(timer)
    this.modelTimers = []
  }
}
