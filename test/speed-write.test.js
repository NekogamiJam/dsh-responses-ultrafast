import assert from 'node:assert/strict'
import test from 'node:test'
import { nextChoices, routeFor } from '../policy.js'
import { persistSpeed } from '../src/speed-write.js'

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
  assert.deepEqual(calls, [['responses-fast', [{ op: 'set', path: ['choices'], value: [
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
    async mutate(_ns, ops, revision) {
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
