import { useEffect, useRef, useState } from 'react'
import { HERMES_INACTIVITY_DEFAULTS, HERMES_INACTIVITY_SETTING, validateHermesInactivity, type HermesEndpointDiagnostic, type HermesProfileInfo } from '../../../shared/hermes'

const inputClass = 'border border-gray-300 bg-white px-2 py-1 text-xs text-gray-800 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100'
const buttonClass = 'border border-gray-300 px-2.5 py-1.5 text-xs text-gray-700 hover:bg-gray-100 disabled:opacity-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700'

export function HermesReliabilitySettings() {
  const [profiles, setProfiles] = useState<HermesProfileInfo[]>([])
  const [profile, setProfile] = useState('default')
  const [warning, setWarning] = useState(String(HERMES_INACTIVITY_DEFAULTS.warningSeconds))
  const [cancellation, setCancellation] = useState(String(HERMES_INACTIVITY_DEFAULTS.cancelSeconds))
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [connectionError, setConnectionError] = useState('')
  const [diagnostic, setDiagnostic] = useState<HermesEndpointDiagnostic | null>(null)
  const generation = useRef(0)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    let active = true
    window.api.getSettings().then((settings) => {
      if (!active) return
      try {
        const value = settings[HERMES_INACTIVITY_SETTING]
        const parsed = value ? validateHermesInactivity(JSON.parse(value)) : HERMES_INACTIVITY_DEFAULTS
        setWarning(String(parsed.warningSeconds))
        setCancellation(String(parsed.cancelSeconds))
      } catch { setFeedback('Saved timeouts are invalid. Defaults will apply until you save valid values.') }
      setLoaded(true)
    }).catch(() => { if (active) setFeedback('Could not load Hermes timeouts. Reopen settings to retry.') })
    window.api.listHermesProfiles().then((result) => {
      if (active) setProfiles(result)
    }).catch(() => { if (active) setConnectionError('Could not load Hermes profiles. Reopen settings to retry.') })
    return () => { active = false; mounted.current = false }
  }, [])

  const save = async () => {
    setFeedback('')
    setSaving(true)
    try {
      const settings = validateHermesInactivity({ warningSeconds: Number(warning), cancelSeconds: Number(cancellation) })
      await window.api.setSetting(HERMES_INACTIVITY_SETTING, JSON.stringify(settings))
      if (mounted.current) setFeedback('Timeouts saved. They apply to new Hermes turns.')
    } catch (error) {
      if (mounted.current) setFeedback(error instanceof Error ? error.message : 'Could not save Hermes timeouts.')
    } finally { if (mounted.current) setSaving(false) }
  }

  const test = async () => {
    const request = ++generation.current
    setTesting(true)
    setConnectionError('')
    setDiagnostic(null)
    try {
      const result = await window.api.testHermesConnection(profile)
      if (mounted.current && request === generation.current) setDiagnostic(result)
    } catch {
      if (mounted.current && request === generation.current) setConnectionError('Connection check failed. Refresh the Hermes home and profile selection, then retry.')
    } finally { if (mounted.current && request === generation.current) setTesting(false) }
  }

  return (
    <div className="space-y-3 border-t border-gray-200 pt-3 dark:border-gray-700">
      <p className="text-xs font-medium text-gray-700 dark:text-gray-200">Model connection</p>
      <p className="text-xs text-gray-500 dark:text-gray-400">CLI readiness checks installation. Test connection checks the selected profile’s explicit model and auxiliary URLs for an HTTP response within ten seconds. Credentials stay with Hermes.</p>
      <div className="flex items-center gap-2">
        <select aria-label="Hermes connection profile" value={profile} className={inputClass} onChange={(event) => {
          generation.current++
          setProfile(event.target.value)
          setDiagnostic(null)
          setConnectionError('')
          setTesting(false)
        }}>
          {profiles.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}
        </select>
        <button type="button" className={buttonClass} disabled={testing || !profiles.length} onClick={() => { void test() }}>{testing ? 'Testing…' : 'Test connection'}</button>
      </div>
      {connectionError && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{connectionError}</p>}
      {diagnostic && <ul aria-live="polite" className="space-y-1 text-xs text-gray-600 dark:text-gray-300">
        {diagnostic.checks.map((check, index) => <li key={`${check.route}-${index}`}><strong>{check.route}</strong>: {check.detail}</li>)}
      </ul>}
      <p className="text-xs font-medium text-gray-700 dark:text-gray-200">Model inactivity</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-xs text-gray-600 dark:text-gray-300">Warn after (seconds)<input aria-label="Hermes warning seconds" type="number" min="1" max="86399" step="1" value={warning} disabled={!loaded || saving} onChange={(event) => setWarning(event.target.value)} className={`block w-28 ${inputClass}`} /></label>
        <label className="space-y-1 text-xs text-gray-600 dark:text-gray-300">Cancel after (seconds)<input aria-label="Hermes cancellation seconds" type="number" min="2" max="86400" step="1" value={cancellation} disabled={!loaded || saving} onChange={(event) => setCancellation(event.target.value)} className={`block w-28 ${inputClass}`} /></label>
        <button type="button" className={buttonClass} disabled={!loaded || saving} onClick={() => { void save() }}>Save timeouts</button>
      </div>
      <p className="text-xs text-gray-500 dark:text-gray-400">Response text and reasoning reset the timer. Running tools and approvals pause it; connection retries do not. Silent tools warn after five minutes and continue until completion or Stop.</p>
      {feedback && <p role="status" className="text-xs text-gray-600 dark:text-gray-300">{feedback}</p>}
    </div>
  )
}
