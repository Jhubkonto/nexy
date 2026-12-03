/**
 * Hermes profile shared primitives — single source of truth for profile-name
 * validation and profile metadata shape, used by both the main process
 * (enumeration/IPC) and the renderer (config UI).
 *
 * The Android client cannot import this TS module; it keeps a twin Kotlin
 * constant that MUST be kept in sync with HERMES_PROFILE_RE below.
 */

/**
 * Mirrors Hermes' own profile-name rule (`profiles.py`):
 * lowercase alphanumeric start, then `[a-z0-9_-]`, max 64 chars total.
 */
export const HERMES_PROFILE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

/** The implicit profile used when no `--profile` flag is passed to Hermes. */
export const HERMES_DEFAULT_PROFILE = 'default'

/** Returns true when `name` is a syntactically valid Hermes profile name. */
export function isValidHermesProfile(name: string): boolean {
  return HERMES_PROFILE_RE.test(name)
}

/**
 * A Hermes profile as surfaced to the config UIs. A profile is a fully
 * isolated `HERMES_HOME` (`~/.hermes/profiles/<name>`) with its own model,
 * provider, skills, memory, and SOUL.md.
 */
export interface HermesProfileInfo {
  name: string
  isDefault: boolean
  model?: string
  provider?: string
  /** Short human description, e.g. the first line of the profile's SOUL.md. */
  description?: string
}

export type HermesProfileDiscoveryRootSource = 'configured' | 'environment' | 'platform-default'

export interface HermesHomeValidation {
  path: string
  profilesDirectory: string
  valid: boolean
  reason?: 'empty' | 'not-directory' | 'profiles-directory-missing'
}

/** Diagnostics returned with the profile list; profile contents and credentials are excluded. */
export interface HermesProfileDiscovery {
  profiles: HermesProfileInfo[]
  root: string
  rootSource: HermesProfileDiscoveryRootSource
  profilesDirectory: string
  profilesDirectoryExists: boolean
  namedProfileCount: number
  ignoredEntries: Array<{
    name: string
    reason: 'invalid-name' | 'tombstone' | 'markerless' | 'not-directory' | 'inaccessible'
  }>
  error?: string
}

/** Result of probing whether the installed Hermes CLI is ready to serve ACP. */
export interface HermesAcpReadiness {
  ready: boolean
  version?: string
  /** Stable machine-readable diagnosis for routing and companion UIs. */
  status?: 'ready' | 'missing' | 'unsupported' | 'authentication' | 'error'
  /** Human-readable detail when not ready (e.g. missing credentials). */
  detail?: string
}

export const HERMES_INACTIVITY_SETTING = 'hermes_inactivity'
export interface HermesInactivitySettings {
  warningSeconds: number
  cancelSeconds: number
}
export const HERMES_INACTIVITY_DEFAULTS: HermesInactivitySettings = { warningSeconds: 120, cancelSeconds: 300 }

/** Seconds are bounded to one day to avoid overflowing Node timers. Both values save together. */
export function validateHermesInactivity(value: unknown): HermesInactivitySettings {
  const settings = value as Partial<HermesInactivitySettings> | null
  const warningSeconds = settings?.warningSeconds
  const cancelSeconds = settings?.cancelSeconds
  if (typeof warningSeconds !== 'number' || typeof cancelSeconds !== 'number'
    || !Number.isInteger(warningSeconds) || !Number.isInteger(cancelSeconds)
    || warningSeconds <= 0 || cancelSeconds > 86400 || warningSeconds >= cancelSeconds) {
    throw new Error('Hermes timeouts must be whole seconds: 0 < warning < cancellation ≤ 86400.')
  }
  return { warningSeconds, cancelSeconds }
}

export interface HermesEndpointDiagnostic {
  profile: string
  checks: Array<{
    route: string
    status: 'invalid-configuration' | 'not-configured' | 'unreachable' | 'http-response' | 'authentication-required'
    httpStatus?: number
    detail: string
  }>
}

// ---------------------------------------------------------------------------
// Model drop-down profile grouping
// ---------------------------------------------------------------------------

/**
 * The source key prefix used by the chat model picker to distinguish one Hermes
 * profile's model group from another. Each group's key is `hermes-cli:<profile>`;
 * model IDs inside a group stay bare so the picked model string never needs to
 * carry the profile.
 */
export const HERMES_CLI_SOURCE_KEY = 'hermes-cli'

/** Builds a picker group source key for a profile, e.g. `hermes-cli:localllm`. */
export function hermesSourceKey(profile: string): string {
  return `${HERMES_CLI_SOURCE_KEY}:${profile}`
}

/** Returns the profile name from a group source key, or `null` for non-Hermes keys. */
export function parseHermesSourceKey(sourceKey: string): string | null {
  if (!sourceKey || !sourceKey.startsWith(`${HERMES_CLI_SOURCE_KEY}:`)) return null
  const profile = sourceKey.slice(HERMES_CLI_SOURCE_KEY.length + 1).trim()
  return profile || null
}

/** Human-readable picker label for a profile group. */
export function hermesProfileLabel(profile: string, isDefault = false): string {
  return isDefault ? 'Hermes · Default' : `Hermes · ${profile}`
}

/**
 * Resolves the effective Hermes profile for a chat turn. Precedence:
 * per-conversation override → agent profile → `default`.
 */
export function resolveEffectiveHermesProfile(
  conversationOverride: string | null | undefined,
  agentProfile: string | null | undefined,
): string {
  const override = conversationOverride?.trim()
  if (override) return override
  const agent = agentProfile?.trim()
  return agent || HERMES_DEFAULT_PROFILE
}
