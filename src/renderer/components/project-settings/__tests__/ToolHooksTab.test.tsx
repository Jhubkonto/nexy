import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToolHooksTab } from '../ToolHooksTab'

describe('project tool hooks editor', () => {
  it('creates a disabled hook, saves its command and allows explicitly enabling it', () => {
    const onChange = vi.fn()
    render(<ToolHooksTab hooks={[]} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add hook' }))
    expect(screen.getByRole('checkbox', { name: 'Enabled' })).toBeDisabled()
    const command = screen.getByLabelText('Command')
    fireEvent.change(command, { target: { value: 'node validate.js' } })
    fireEvent.blur(command)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enabled' }))
    expect(onChange).toHaveBeenLastCalledWith([{ enabled: true, event: 'PreToolUse', toolName: '*', command: 'node validate.js', timeoutMs: 10000 }])
  })

  it('saves event changes, ordering and removal', () => {
    const onChange = vi.fn()
    render(<ToolHooksTab hooks={[
      { enabled: true, event: 'PreToolUse', toolName: '*', command: 'first' },
      { enabled: true, event: 'PostToolUse', toolName: '*', command: 'second' },
    ]} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Move hook 2 up' }))
    expect(onChange.mock.calls.at(-1)![0].map((hook: { command: string }) => hook.command)).toEqual(['second', 'first'])
    fireEvent.change(screen.getAllByLabelText('Event')[0], { target: { value: 'PreToolUse' } })
    expect(onChange.mock.calls.at(-1)![0][0].event).toBe('PreToolUse')
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0])
    expect(onChange).toHaveBeenLastCalledWith([{ enabled: true, event: 'PreToolUse', toolName: '*', command: 'first' }])
  })
})
