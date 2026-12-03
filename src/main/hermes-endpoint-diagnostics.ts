import { readFileSync, statSync } from 'fs'
import { load } from 'js-yaml'
import type { HermesEndpointDiagnostic } from '../shared/hermes'

type Check = HermesEndpointDiagnostic['checks'][number]
type Config = { model?: { base_url?: unknown }; auxiliary?: Record<string, { base_url?: unknown }> }

/** Probe explicit profile URLs without opening auth.json/.env or sending credentials. */
export async function diagnoseHermesEndpoints(profile: string, configPath: string): Promise<HermesEndpointDiagnostic> {
  const invalid = (route: string, detail: string): Check => ({ route, status: 'invalid-configuration', detail })
  let config: Config
  try {
    if (statSync(configPath).size > 1024 * 1024) throw new Error('Config exceeds limit')
    const parsed: unknown = load(readFileSync(configPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid config')
    config = parsed as Config
  } catch {
    return { profile, checks: [invalid('model', 'Profile config.yaml is missing, invalid, or exceeds 1 MiB. Check the selected Hermes home and profile.')] }
  }
  const routes: Array<{ route: string; value: unknown }> = [{ route: 'model', value: config.model?.base_url }]
  for (const [name, aux] of Object.entries(config.auxiliary ?? {}).slice(0, 64)) {
    if (aux?.base_url) routes.push({ route: /^[a-z][a-z0-9_]{0,63}$/.test(name) ? `auxiliary.${name}` : 'auxiliary', value: aux.base_url })
  }
  const probes = new Map<string, Promise<Omit<Check, 'route'>>>()
  const signal = AbortSignal.timeout(10_000)
  const checks = await Promise.all(routes.map(async ({ route, value }): Promise<Check> => {
    if (value == null || value === '') return { route, status: 'not-configured', detail: 'No explicit base_url configured. Use Hermes setup to check provider-managed or environment-based endpoints.' }
    if (typeof value !== 'string' || !value.trim()) return invalid(route, 'base_url must be a nonempty HTTP(S) URL.')
    let url: URL
    try {
      url = new URL(value)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Invalid URL')
      url.pathname = `${url.pathname.replace(/\/+$/, '')}/models`
    } catch { return invalid(route, 'base_url must be an HTTP(S) URL without embedded credentials, query, or fragment. Correct it in the Hermes profile.') }
    let probe = probes.get(url.href)
    if (!probe) {
      if (probes.size >= 16) return invalid(route, 'Too many distinct endpoints; check at most 16 per profile.')
      probe = (async (): Promise<Omit<Check, 'route'>> => {
        try {
          const response = await fetch(url, { signal, redirect: 'manual' })
          await response.body?.cancel()
          const authentication = response.status === 401 || response.status === 403
          return {
            status: authentication ? 'authentication-required' : 'http-response',
            httpStatus: response.status,
            detail: authentication
              ? 'Endpoint is reachable and requires authentication. Verify credentials with Hermes; Nexy did not send credentials.'
              : `Endpoint returned HTTP ${response.status}. This confirms reachability, not model inference or authentication.`,
          }
        } catch {
          return { status: 'unreachable', detail: 'No HTTP response within ten seconds. Check the model service, listening address, port exposure, routing, VPN and firewall.' }
        }
      })()
      probes.set(url.href, probe)
    }
    return { route, ...await probe }
  }))
  return { profile, checks }
}
