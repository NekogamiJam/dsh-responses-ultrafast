import { SETTINGS_CONFLICT, effectiveMode, nextChoices, nextSpeedMode, routeFor, sameSpeedRoute } from '../policy.js'

// A queued click carries an explicit target, which can skip an unsent intermediate
// tier. On a revision conflict, never reinterpret it against another selection.
export async function persistSpeed({ snapshot, reload, catalog, mutate },
  { sessionId, route, active, next, keepStandard, fallbackChoice, stillCurrent, superseded }) {
  let state = snapshot(), rejectedRevision
  for (let attempt = 0; attempt < 2; attempt++) {
    if (superseded?.()) return false
    if (attempt || !Number.isSafeInteger(state?.revision)) state = await reload(rejectedRevision)
    if (superseded?.()) return false
    const target = routeFor(route, state?.profiles.get(route.provider)?.baseURL, state?.rules, catalog())
    const newest = target && { ...target, epoch: route.epoch }
    if (!Number.isSafeInteger(state?.revision) || !state.writable || !stillCurrent() || !sameSpeedRoute(route, newest)) {
      throw new Error('Selection changed')
    }
    const saved = effectiveMode(state.choices, newest, sessionId, fallbackChoice?.())
    if (saved === next) return true
    if (saved !== active) throw new Error('Selection changed')
    const choices = nextChoices(state.choices, newest, sessionId, next, keepStandard)
    const result = await mutate([{ op: 'set', path: ['choices'], value: choices }], state.revision)
    if (result.ok) return true
    if (attempt || result.error.code !== SETTINGS_CONFLICT) throw new Error('Save failed')
    rejectedRevision = state.revision
  }
}

// One writer for the shared choices document, one unsent target per composer.
// A preview can advance ahead of its receipt without using it as a write baseline.
export function createSpeedQueue({ save, publish }) {
  const queued = new Map(), failures = new Map()
  let writing, generation = 0
  const current = job => job?.generation === generation && !job.forgotten
  const matches = (a, b) => current(a) && a.owner === b.owner && a.sessionId === b.sessionId && sameSpeedRoute(a.route, b.route)
  const nextJob = () => queued.values().next().value
  async function drain() {
    for (let job; (job = nextJob());) {
      queued.delete(job.owner)
      writing = job
      publish()
      try {
        const confirmed = await save({ ...job,
          stillCurrent: () => current(job) && job.stillCurrent(),
          superseded: () => !current(job) || matches(queued.get(job.owner), job),
        })
        const pending = queued.get(job.owner)
        if (confirmed && matches(pending, job)) pending.active = job.next
      } catch {
        if (current(job)) {
          if (matches(queued.get(job.owner), job)) queued.delete(job.owner)
          failures.set(job.owner, job)
        }
      } finally { writing = undefined }
    }
    publish()
  }
  return {
    click(intent) {
      if (!intent.stillCurrent()) return
      const pending = queued.get(intent.owner)
      const preceding = matches(pending, intent) ? pending : matches(writing, intent) ? writing : undefined
      queued.set(intent.owner, { ...intent, generation, active: preceding?.active ?? intent.active,
        next: nextSpeedMode(intent.route.tiers, preceding?.next ?? intent.active) })
      failures.delete(intent.owner)
      if (writing) publish()
      else return drain()
    },
    status(intent) {
      const pending = queued.get(intent.owner)
      const job = matches(pending, intent) ? pending : matches(writing, intent) ? writing : undefined
      return { preview: job?.next, failed: matches(failures.get(intent.owner), intent) }
    },
    forget(owner) {
      queued.delete(owner)
      failures.delete(owner)
      if (writing?.owner === owner) writing.forgotten = true
    },
    reset() { ++generation; queued.clear(); failures.clear() },
  }
}
