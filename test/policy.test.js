import assert from 'node:assert/strict'
import test from 'node:test'
import { BOUND, currentMode, editRule, endpoint, nextChoices, nextSpeedMode, profileDetails, resolveRoute as resolve, routeFor, speedSessionUnavailable } from '../policy.js'
import { bundledCatalog } from '../official-snapshot.js'

const resolveRoute = (selection, directory, views, rules, official = bundledCatalog) => resolve(selection, directory, views, rules, official)

const target = { provider: 'muze', model: 'gpt-6.2-sol' }
const dir = [{ provider: 'muze', settingsNs: 'pi-ai', settingsPath: ['providers', 'muze'] }]
const baseURL = 'https://api.muzeai.top/v1'
const views = (api = 'openai-responses', url = baseURL) => [
  { ns: 'pi-ai', base: { providers: { muze: { api } } }, value: { providers: { muze: { baseURL: url } } } },
]

test('pending local submissions disable speed across old and new session snapshots', () => {
  assert.equal(speedSessionUnavailable({ removed: false, pendingSubmissions: [{ requestId: 'x' }] }), true)
  assert.equal(speedSessionUnavailable({ removed: false, inbox: { queue: [], admitting: [], steering: [], hasUnsettled: true } }), false)
  assert.equal(speedSessionUnavailable({ removed: false, inbox: { queue: [], admitting: [{ requestId: 'x' }], steering: [], hasUnsettled: true } }), true)
  assert.equal(speedSessionUnavailable({ removed: false, inbox: { queue: [{ source: 'host' }], admitting: [], steering: [], hasUnsettled: true } }), false)
})
test('official IDs apply to every configured HTTP Responses endpoint, not an endpoint allowlist', () => {
  const route = resolveRoute(target, dir, views())
  assert.deepEqual(route.tiers, { fast: 'fast', ultrafast: 'ultrafast' })
  assert.equal(resolveRoute(target, dir, views('openai-completions')), undefined)
  assert.equal(resolveRoute(target, dir, views(null)), undefined)
  assert.deepEqual(resolveRoute(target, dir, views(undefined, 'https://other.invalid/v1')).tiers, route.tiers)
  assert.deepEqual(resolveRoute(target, dir, views(undefined, `${baseURL}/tenant`)).tiers, route.tiers)
  assert.deepEqual(resolveRoute({ ...target, model: 'openai/gpt-6.2-sol' }, dir, views()).tiers, route.tiers)
  const alias = { ...target, model: 'another/gpt-6.2-sol' }
  assert.equal(resolveRoute(alias, dir, views()), undefined)
  assert.deepEqual(resolveRoute(alias, dir, views(), [{ ...alias, baseURL, fast: 'priority' }]).tiers,
    { fast: 'priority', ultrafast: undefined })
  assert.equal(resolveRoute({ ...target, model: 'gpt-6.2-sol-2026-11-01' }, dir, views()), undefined)
  assert.equal(resolveRoute({ ...target, model: 'o3' }, dir, views()), undefined)
  assert.equal(resolveRoute({ ...target, provider: 'unrelated' }, dir, views()), undefined)
  assert.deepEqual(routeFor({ provider: 'openai', model: 'gpt-6.3-astra' }, 'https://api.openai.com/v1', [], bundledCatalog).tiers,
    { fast: 'fast', ultrafast: undefined })
  assert.equal(resolveRoute(target, dir, views(), [], { fast: ['gpt-new'], ultrafast: ['gpt-other'] }), undefined)
})

test('configured model IDs are read without credentials; WebSocket routes are excluded', () => {
  const data = views()
  data[0].value.providers.muze.models = [{ id: 'gpt-6.2-sol' }, { id: 'o3' }, { id: 'gpt-other' }]
  assert.deepEqual(profileDetails(dir[0], data).models, ['gpt-6.2-sol', 'gpt-other'])
  data[0].value.providers.muze.transport = 'websocket'
  assert.equal(profileDetails(dir[0], data), undefined)
  const native = { ...dir[0], provider: 'openai', declared: false, defaultBaseURL: 'https://api.openai.com/v1' }
  assert.equal(profileDetails(native, []).baseURL, native.defaultBaseURL)
})

test('canonical endpoint rejects embedded credentials, query/fragment and insecure external HTTP', () => {
  assert.equal(endpoint('https://API.MUZEAi.top:443/v1/'), baseURL)
  for (const value of ['https://u:p@api.muzeai.top/v1', `${baseURL}?token=x`, `${baseURL}#a`,
    'http://api.muzeai.top/v1', 'invalid', 'file:///v1', null]) assert.equal(endpoint(value), undefined)
  assert.equal(endpoint('http://127.0.0.1:8877/v1/'), 'http://127.0.0.1:8877/v1')
})

test('manual mappings can override or hide just one combination', () => {
  assert.equal(resolveRoute(target, dir, views(), [{ ...target, baseURL, disabled: true }]), undefined)
  assert.deepEqual(resolveRoute(target, dir, views(), [{ ...target, baseURL, fast: 'priority', ultrafast: 'priority' }]).tiers,
    { fast: 'priority', ultrafast: undefined })
  assert.equal(resolveRoute(target, dir, views(), [{ ...target, baseURL, fast: 'auto', ultrafast: ' ' }]), undefined)
  assert.deepEqual(resolveRoute(target, dir, views(), [{ ...target, baseURL, ultrafast: 'ultrafast' }]).tiers,
    { fast: undefined, ultrafast: 'ultrafast' })
  assert.equal(resolveRoute(target, dir, views('openai-completions'), [{ ...target, baseURL, fast: 'fast' }]), undefined)
})

test('settings change only the intended provider, model and endpoint; follow removes the override', () => {
  const head = { ...target, baseURL }
  const alternateURL = { ...head, baseURL: `${baseURL}/alternate`, fast: 'priority' }
  const otherProvider = { ...head, provider: 'other', disabled: true }
  const rows = [alternateURL, otherProvider, { ...head, baseURL: `${baseURL}/`, fast: 'priority' }]
  const both = editRule(rows, head, 'both')
  assert.deepEqual(both, [alternateURL, otherProvider, { ...head, fast: 'priority', ultrafast: 'ultrafast' }])
  assert.equal(resolveRoute(target, dir, views(), editRule(both, head, 'standard')), undefined)
  const restored = editRule(both, head, 'follow')
  assert.deepEqual(restored, [alternateURL, otherProvider])
  assert.deepEqual(resolveRoute(target, dir, views(), restored).tiers, { fast: 'fast', ultrafast: 'ultrafast' })
  assert.throws(() => editRule(rows, { ...head, model: 'o3' }, 'both'))
})

test('each click advances to the next available speed and wraps to standard', () => {
  for (const rules of [[], [{ ...target, baseURL, fast: 'priority' }], [{ ...target, baseURL, ultrafast: 'ultrafast' }]]) {
    const route = resolveRoute(target, dir, views(), rules)
    const expected = route.tiers.fast
      ? route.tiers.ultrafast ? ['fast', 'ultrafast', 'standard'] : ['fast', 'standard']
      : ['ultrafast', 'standard']
    let choices = []
    for (const mode of [...expected, ...expected]) {
      const next = nextSpeedMode(route.tiers, currentMode(choices, route, 'a'))
      assert.equal(next, mode)
      choices = nextChoices(choices, route, 'a', next)
      assert.equal(currentMode(choices, route, 'b'), 'standard')
    }
    assert.deepEqual(choices, [])
  }
})

test('keeps one choice per session and requires the exact current route, epoch and wire tier', () => {
  const route = { ...resolveRoute(target, dir, views()), epoch: 0 }
  const another = { ...route, provider: 'another', epoch: 3 }
  const old = nextChoices([], route, 'a', 'fast')
  assert.equal(currentMode(old, route, 'a'), 'fast')
  assert.equal(currentMode(old, { ...route, epoch: 4 }, 'a'), 'standard')
  assert.equal(currentMode(old, another, 'a'), 'standard')
  assert.equal(currentMode(old, route, 'b'), 'standard')
  assert.equal(currentMode(old, { ...route, baseURL: 'https://other.invalid/v1' }, 'a'), 'standard')
  assert.equal(currentMode(old, { ...route, tiers: { fast: 'priority' } }, 'a'), 'standard')
  const next = nextChoices(old, another, 'a', 'ultrafast')
  assert.equal(next.length, 1)
  assert.equal(currentMode(next, route, 'a'), 'standard')
  assert.equal(currentMode(next, another, 'a'), 'ultrafast')
  assert.equal(currentMode(nextChoices(next, another, 'a', 'standard'), another, 'a'), 'standard')
  assert.throws(() => nextChoices([], route, 'a', 'flex'))
  assert.throws(() => nextChoices([], { ...route, tiers: { fast: 'fast' } }, 'a', 'ultrafast'))
  let bounded = []
  for (let n = 0; n <= BOUND; n++) bounded = nextChoices(bounded, route, `session${n}`, 'fast')
  assert.equal(bounded.length, BOUND)
  assert.equal(currentMode(bounded, route, 'session0'), 'standard')
})
