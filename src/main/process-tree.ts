import { spawn, type ChildProcess } from 'child_process'
import { windowsDescendantCleanup } from './windows-process-tree'

/**
 * Best-effort termination of the whole process tree, mirroring build-runner's cancellation
 * approach: on Windows a `spawn(..., shell: true)` command runs under a cmd.exe wrapper, so only
 * tree termination must take the real work with it. On POSIX the child is spawned detached as
 * its own process-group leader for the same reason.
 */
export function killProcessTree(child: ChildProcess): void {
  if (child.pid == null) {
    child.kill('SIGTERM')
    return
  }
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    // Restricted Windows environments can deny process-tree enumeration even when
    // terminating our own child is allowed. Do not leave that child running or
    // crash on an unhandled error if taskkill is unavailable.
    let fallbackStarted = false
    const fallbackToDirectKill = (): void => {
      if (fallbackStarted) return
      fallbackStarted = true
      // taskkill uses process enumeration that some restricted accounts deny.
      // Kill descendants through Toolhelp before terminating their shell parent.
      if (child.exitCode !== null || child.signalCode !== null) return
      const fallback = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
          Buffer.from(windowsDescendantCleanup(child.pid!), 'utf16le').toString('base64')],
      { windowsHide: true, stdio: 'ignore' })
      let completed = false
      const finish = (): void => {
        if (completed) return
        completed = true
        clearTimeout(timeout)
        if (!child.killed && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      }
      const timeout = setTimeout(() => { fallback.kill(); finish() }, 5000)
      fallback.once('error', finish)
      fallback.once('close', finish)
      fallback.unref()
      timeout.unref()
    }
    killer.once('error', fallbackToDirectKill)
    killer.once('close', (code) => {
      if (code !== 0) fallbackToDirectKill()
    })
    killer.unref()
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

