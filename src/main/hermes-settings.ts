import { getDatabase } from './database'
import { HERMES_INACTIVITY_DEFAULTS, HERMES_INACTIVITY_SETTING, validateHermesInactivity, type HermesInactivitySettings } from '../shared/hermes'

export function getHermesInactivitySettings(): HermesInactivitySettings {
  try {
    const row = getDatabase().prepare('SELECT value FROM settings WHERE key = ?').get(HERMES_INACTIVITY_SETTING) as { value: string } | undefined
    if (row) return validateHermesInactivity(JSON.parse(row.value))
  } catch { /* Missing or invalid older settings use the documented defaults. */ }
  return { ...HERMES_INACTIVITY_DEFAULTS }
}
