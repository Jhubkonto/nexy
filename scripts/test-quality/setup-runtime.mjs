import { spawnSync } from 'node:child_process'

function run(command, args) {
  const child = spawnSync(command, args, { stdio: 'inherit', windowsHide: true })
  if (child.error || child.status !== 0) throw new Error(child.error?.message ?? `${command} exited with ${child.status}`)
}

run(process.execPath, ['node_modules/electron/install.js'])
// Unix node-pty loads its native binding when imported. npm ci --ignore-scripts
// leaves that binding absent; Windows ships its bindings in the package.
if (process.platform !== 'win32') {
  if (process.env.npm_execpath) run(process.execPath, [process.env.npm_execpath, 'rebuild', 'node-pty', '--no-audit', '--no-fund'])
  else run('npm', ['rebuild', 'node-pty', '--no-audit', '--no-fund'])
}
