import assert from 'node:assert/strict'
import test from 'node:test'
import { nextChoices, routeFor } from '../policy.js'
import { createSpeedQueue, persistSpeed } from '../src/speed-write.js'

const catalog = { fast: ['gpt-demo'], ultrafast: ['gpt-demo'] }
const selection = { provider: 'relay', model: 'gpt-demo' }
const baseURL = 'https://relay.invalid/v1'
const route = routeFor(selection, baseURL, [], catalog)
const state = (revision, choices = [], rules = []) => ({ revision, choices, rules, writable: true,
  profiles: new Map([['relay', { baseURL }]]) })
const click = { sessionId: 'session', route, active: 'standard', next: 'fast', stillCurrent: () => true }
const ok = () => ({ ok: true })
const conflict = () => ({ ok: false, error: { code: 'settings/conflict' } })

test('normal click immediately dispatches one CAS write without loading settings or the official catalog', async () => {
  const calls = []
  const done = Promise.withResolvers()
  const result = persistSpeed({
    snapshot: () => state(7), reload() { assert.fail('no reload') }, catalog: () => catalog,
    mutate(...args) { calls.push(args); return done.promise },
  }, click)
  assert.deepEqual(calls, [[[{ op: 'set', path: ['choices'], value: [
    { ...selection, baseURL, sessionId: 'session', mode: 'fast', tier: 'fast' },
  ] }], 7]])
  done.resolve(ok())
  await result
  assert.equal(calls.length, 1)
})

test('after a conflict, retry only the same transition and keep another session’s settings', async () => {
  const other = nextChoices([], route, 'other', 'ultrafast')
  const revisions = [], reloads = []
  await persistSpeed({
    snapshot: () => state(2), catalog: () => catalog,
    async reload(rejected) { reloads.push(rejected); return state(3, other) },
    async mutate(ops, revision) {
      revisions.push(revision)
      if (revision === 2) return conflict()
      assert.deepEqual(ops[0].value, nextChoices(other, route, 'session', 'fast'))
      return ok()
    },
  }, click)
  assert.deepEqual(revisions, [2, 3])
  assert.deepEqual(reloads, [2])
})

test('changed route, paid tier, or source selection cannot be retried into a different tier', async () => {
  for (const updated of [
    state(3, nextChoices([], route, 'session', 'ultrafast')),
    state(3, [], [{ ...selection, baseURL, fast: 'priority' }]),
    state(3, [], [{ ...selection, baseURL, disabled: true }]),
  ]) {
    let writes = 0
    await assert.rejects(persistSpeed({ snapshot: () => state(2), catalog: () => catalog, reload: async () => updated,
      mutate: async () => { ++writes; return conflict() } }, click), /Selection changed/)
    assert.equal(writes, 1)
  }
})

test('independent same choice is accepted; failed writes never cascade or bypass the revision', async () => {
  let writes = 0
  await persistSpeed({ snapshot: () => state(2), catalog: () => catalog,
    reload: async () => state(3, nextChoices([], route, 'session', 'fast')),
    mutate: async () => { ++writes; return conflict() },
  }, click)
  assert.equal(writes, 1)
  await assert.rejects(persistSpeed({ snapshot: () => state(2), catalog: () => catalog,
    reload() { assert.fail('declines should not retry') }, mutate: async () => ({ ok: false, error: { code: 'settings/rejected' } }),
  }, click), /Save failed/)
  await assert.rejects(persistSpeed({ snapshot: () => null, catalog: () => catalog,
    reload: async () => state(undefined), mutate() { assert.fail('cannot write without revision') },
  }, click), /Selection changed/)
})

test('child Standard overrides inherited UltraFast without changing the saved parent speed', async () => {
  const child = 'forked-child', selected = { ...route, epoch: 18 }
  const [fallback] = nextChoices([], selected, child, 'ultrafast')
  const parent = nextChoices([], route, 'parent', 'ultrafast')
  const writes = []
  const result = await persistSpeed({
    snapshot: () => state(7, parent), reload() { assert.fail('no reload') }, catalog: () => catalog,
    async mutate([op], revision) { writes.push({ op, revision }); return ok() },
  }, { ...click, sessionId: child, route: selected, active: 'ultrafast', next: 'standard',
    keepStandard: true, fallbackChoice: () => fallback })
  assert.equal(result, true)
  assert.deepEqual(writes, [{ op: { op: 'set', path: ['choices'], value: [...parent,
    { ...selection, baseURL, sessionId: child, epoch: 18, mode: 'standard', tier: '' },
  ] }, revision: 7 }])
})

test('a revision retry cannot reinterpret a child cutover after its inherited default changed', async () => {
  const child = 'forked-child', selected = { ...route, epoch: 18 }
  let [fallback] = nextChoices([], selected, child, 'fast')
  let writes = 0
  await assert.rejects(persistSpeed({
    snapshot: () => state(7), catalog: () => catalog,
    async reload() { fallback = undefined; return state(8) },
    async mutate() { ++writes; return conflict() },
  }, { ...click, sessionId: child, route: selected, active: 'fast', next: 'ultrafast',
    keepStandard: true, fallbackChoice: () => fallback }), /Selection changed/)
  assert.equal(writes, 1)
})

function heldQueue({ initial = state(7), reload, onWrite } = {}) {
  let saved = initial
  const writes = []
  const queue = createSpeedQueue({ publish() {}, save: intent => persistSpeed({
    snapshot: () => saved,
    reload: reload ?? (() => assert.fail('unexpected reload')),
    catalog: () => catalog,
    async mutate([op], revision) {
      const gate = Promise.withResolvers()
      const wire = { gate, intent, choices: op.value, revision }
      writes.push(wire)
      onWrite?.(wire)
      const result = await gate.promise
      if (result.ok) saved = state(revision + 1, op.value)
      return result
    },
  }, intent) })
  const intent = { owner: {}, sessionId: click.sessionId, route, stillCurrent: click.stillCurrent }
  return { queue, intent, writes, active: () => saved?.choices?.[0]?.mode ?? 'standard',
    click: (overrides = {}) => queue.click({ ...intent, active: saved?.choices?.[0]?.mode ?? 'standard', ...overrides }) }
}

test('an unsent target can skip the intermediate paid tier and go straight back to Standard', async () => {
  const second = Promise.withResolvers()
  const rig = heldQueue({ onWrite: wire => { if (wire.revision === 8) second.resolve(wire) } })
  const done = rig.click()
  rig.click()
  assert.equal(rig.queue.status(rig.intent).preview, 'ultrafast')
  rig.click()
  assert.equal(rig.queue.status(rig.intent).preview, 'standard')
  assert.equal(rig.writes.length, 1)
  rig.writes[0].gate.resolve(ok())
  const { gate, intent, choices } = await second.promise
  assert.equal(intent.active, 'fast')
  assert.equal(rig.active(), 'fast')
  assert.deepEqual(choices, [])
  gate.resolve(ok())
  await done
  assert.equal(rig.active(), 'standard')
  assert.equal(rig.queue.status(rig.intent).preview, undefined)
})

test('a rejected write drops its latest queued target and keeps the last confirmed mode', async () => {
  const rig = heldQueue({ initial: state(7, nextChoices([], route, 'session', 'fast')) })
  const done = rig.click()
  rig.click()
  assert.equal(rig.queue.status(rig.intent).preview, 'standard')
  rig.writes[0].gate.resolve({ ok: false, error: { code: 'settings/rejected' } })
  await done
  assert.equal(rig.writes.length, 1)
  assert.equal(rig.active(), 'fast')
  assert.deepEqual(rig.queue.status(rig.intent), { preview: undefined, failed: true })
})

test('a newer click supersedes an unsent save even while the preceding settings read is pending', async () => {
  const read = Promise.withResolvers(), sent = Promise.withResolvers()
  const rig = heldQueue({ initial: {}, reload: () => read.promise, onWrite: sent.resolve })
  const done = rig.click()
  rig.click()
  assert.equal(rig.writes.length, 0)
  read.resolve(state(7))
  const { gate, choices, intent } = await sent.promise
  assert.equal(intent.active, 'standard')
  assert.equal(choices[0].mode, 'ultrafast')
  gate.resolve(ok())
  await done
  assert.equal(rig.writes.length, 1)
})

test('a newer target replaces a conflicted write before any retry', async () => {
  const reloading = Promise.withResolvers(), read = Promise.withResolvers(), sent = Promise.withResolvers()
  const rig = heldQueue({
    reload() { reloading.resolve(); return read.promise },
    onWrite: wire => { if (wire.intent.next === 'ultrafast') sent.resolve(wire) },
  })
  const done = rig.click()
  rig.writes[0].gate.resolve(conflict())
  await reloading.promise
  rig.click()
  read.resolve(state(7))
  const { gate, intent } = await sent.promise
  assert.equal(intent.active, 'standard')
  assert.deepEqual(rig.writes.map(wire => wire.intent.next), ['fast', 'ultrafast'])
  gate.resolve(ok())
  await done
})

test('a changed route or retired composer cannot flush a buffered old target', async () => {
  for (const abandon of ['route', 'composer', 'connection']) {
    const rig = heldQueue()
    let current = true
    const done = rig.click({ stillCurrent: () => current })
    rig.click({ stillCurrent: () => current })
    if (abandon === 'route') current = false
    else if (abandon === 'composer') rig.queue.forget(rig.intent.owner)
    else rig.queue.reset()
    rig.writes[0].gate.resolve(ok())
    await done
    assert.equal(rig.writes.length, 1)
    assert.equal(rig.active(), 'fast')
    assert.equal(rig.queue.status(rig.intent).preview, undefined)
  }
})
