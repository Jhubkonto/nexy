import { spawn, type ChildProcess } from 'child_process'

/**
 * Best-effort termination of the whole process tree, mirroring build-runner's cancellation
 * approach: on Windows a `spawn(..., shell: true)` command runs under a cmd.exe wrapper, so only
 * `taskkill /T` reliably takes the real work with it. On POSIX the child is spawned detached as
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
    const fallbackToDirectKill = (): void => {
      if (!child.killed && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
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

