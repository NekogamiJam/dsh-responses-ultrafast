import { NS, currentMode, nextChoices, nextSpeedMode, routeFor, sameTarget } from '../policy.js'

const revisionConflict = code => code === 'settings-conflict' || code === 'settings/conflict'

// One revisioned Host write on the normal path. Only a rejected revision
// permits a re-read; it may retry the original transition, never choose a new one.
export async function persistSpeed({ snapshot, reload, catalog, mutate }, { sessionId, route, active, next, stillCurrent }) {
  let state = snapshot(), rejectedRevision
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt || !Number.isSafeInteger(state?.revision)) state = await reload(rejectedRevision)
    const newest = routeFor(route, state?.profiles.get(route.provider)?.baseURL, state?.rules, catalog())
    if (!Number.isSafeInteger(state?.revision) || !state.writable || !stillCurrent() || !sameTarget(route, newest) ||
        (next !== 'standard' && route.tiers[next] !== newest.tiers[next])) throw new Error('Selection changed')
    const saved = currentMode(state.choices, newest, sessionId)
    if (saved === next) return
    if (saved !== active || nextSpeedMode(newest.tiers, saved) !== next) throw new Error('Selection changed')
    const choices = nextChoices(state.choices, newest, sessionId, next)
    const result = await mutate(NS, [{ op: 'set', path: ['choices'], value: choices }], state.revision)
    if (result.ok) return
    if (attempt || !revisionConflict(result.error?.code)) throw new Error('Save failed')
    rejectedRevision = state.revision
  }
}
