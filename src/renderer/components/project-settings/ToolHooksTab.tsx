import { useEffect, useState } from 'react'
import type { ToolHookConfig } from '../../../shared/tool-hooks'

export function ToolHooksTab({ hooks, onChange }: { hooks: ToolHookConfig[]; onChange: (hooks: ToolHookConfig[]) => void }) {
  const [draft, setDraft] = useState(hooks)
  useEffect(() => setDraft(hooks), [hooks])
  const save = (next: ToolHookConfig[]) => { setDraft(next); onChange(next) }
  const update = (index: number, patch: Partial<ToolHookConfig>, persist = true) => {
    const next = draft.map((hook, i) => i === index ? { ...hook, ...patch } : hook)
    if (persist) save(next)
    else setDraft(next)
  }
  const move = (index: number, offset: number) => {
    const next = [...draft]
    ;[next[index], next[index + offset]] = [next[index + offset], next[index]]
    save(next)
  }
  const inputClass = 'w-full bg-nexy-recessed border border-nexy-border rounded px-2 py-1 text-sm'
  return (
    <div className="space-y-3">
      <p className="text-sm text-nexy-muted">Run commands before or after API provider tools. Commands run in project order from the project root and receive a versioned JSON event on stdin. Changes apply next turn. Hooks pause during Plan mode.</p>
      <p className="text-sm text-nexy-muted">A failed before hook blocks the tool. A failed after hook appears in tool activity. Match an exact registered tool name or * for all tools.</p>
      {draft.map((hook, index) => (
        <div key={index} className="border border-nexy-border rounded p-3 space-y-2">
          <div className="flex gap-3 items-center">
            <label className="flex gap-2 items-center text-sm">
              <input type="checkbox" checked={hook.enabled} disabled={!hook.command.trim()} onChange={(event) => update(index, { enabled: event.target.checked })} />
              Enabled
            </label>
            <button type="button" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Move hook ${index + 1} up`}>↑</button>
            <button type="button" disabled={index === draft.length - 1} onClick={() => move(index, 1)} aria-label={`Move hook ${index + 1} down`}>↓</button>
            <button type="button" className="ml-auto text-sm" onClick={() => save(draft.filter((_, i) => i !== index))}>Remove</button>
          </div>
          <label className="block text-sm">Event
            <select className={inputClass} value={hook.event} onChange={(event) => update(index, { event: event.target.value as ToolHookConfig['event'] })}>
              <option value="PreToolUse">Before tool use</option>
              <option value="PostToolUse">After tool use</option>
            </select>
          </label>
          <label className="block text-sm">Tool name
            <input className={inputClass} value={hook.toolName} onChange={(event) => update(index, { toolName: event.target.value }, false)} onBlur={() => save(draft.map((item, i) => i === index ? { ...item, toolName: item.toolName.trim() || '*' } : item))} />
          </label>
          <label className="block text-sm">Command
            <textarea className={inputClass} rows={2} value={hook.command} onChange={(event) => update(index, { command: event.target.value }, false)} onBlur={() => save(draft.map((item) => item.command.trim() ? item : { ...item, enabled: false }))} />
          </label>
          <label className="block text-sm">Timeout (milliseconds, maximum 60000)
            <input className={inputClass} type="number" min={1} max={60000} value={hook.timeoutMs ?? 10000} onChange={(event) => update(index, { timeoutMs: Math.min(60000, Math.max(1, Number(event.target.value) || 10000)) }, false)} onBlur={() => save(draft)} />
          </label>
        </div>
      ))}
      <button type="button" className="text-sm border border-nexy-border rounded px-3 py-1" onClick={() => save([...draft, { enabled: false, event: 'PreToolUse', toolName: '*', command: '', timeoutMs: 10000 }])}>Add hook</button>
    </div>
  )
}
