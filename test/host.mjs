// Isolated Cordis + real installed PiAiAdapter + pi-ai HTTP Responses with a mocked SSE
// upstream. No profile access, no credentials, no network: fetch is replaced in-memory.
//
// DSH_INSTALL_DIR anchors the host modules (running desktop install or an isolated set of
// published components, e.g. 0.3.0-rc.5 / 0.4.0-rc.1). Run with the DSH
// bundled runtime (Electron with ELECTRON_RUN_AS_NODE=1) or a plain Node >= 22 that can
// resolve the component set.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const install = process.env.DSH_INSTALL_DIR
if (!install) {
  console.error('host.mjs requires DSH_INSTALL_DIR pointing at a DSH component set (join(dir, "package.json") must resolve)')
  process.exit(1)
}
const host = createRequire(`${install}/package.json`)
let componentVersion = 'unknown'
try { componentVersion = host('@deepseek-ai/dsh-llm-pi-ai/package.json').version } catch {}
console.log(`DSH components: dsh-llm-pi-ai ${componentVersion}, node ${process.versions.node}, electron ${process.versions.electron ?? 'n/a'}`)

const { Context } = host('@deepseek-ai/cordis')
const { PiAiAdapter } = host('@deepseek-ai/dsh-llm-pi-ai')
const { apply, Config } = await import('../index.js')
const fromSchema = createRequire(host.resolve('@deepseek-ai/schemastery/package.json'))
const { updateVolatile } = fromSchema('@deepseek-ai/cosmokit')

const ctx = new Context()
const baseURL = 'https://test.invalid/v1'
const profile = { api: 'openai-responses', baseURL, modelErrors: new Map(), streamIdleTimeoutMs: 3000 }
const selection = { provider: 'mock', model: 'gpt-6.3-astra' }
const route = { ...selection, baseURL, fast: 'fast', ultrafast: 'ultrafast' }
const agent = { session: { header: {} }, model: { current: () => selection } }
const commandAgent = { ...agent, id: 's-command' }
const registeredCommands = new Map()
let selectionEpoch = 0, revision = 0
const choices = [
  { ...selection, baseURL, sessionId: 's-fast', mode: 'fast', tier: 'fast' },
  { ...selection, baseURL, sessionId: 's-ultra', mode: 'ultrafast', tier: 'ultrafast' },
]
for (const [key, value] of Object.entries({
  settings: {
    describe: () => [{ ns: 'mock', value: profile }, { ns: 'responses-fast', revision }],
    configure: () => () => {},
    async mutate(ns, [op], expected) {
      assert.equal(ns, 'responses-fast')
      assert.deepEqual(op.path, ['choices'])
      assert.equal(expected, revision++)
      const next = Config({ routes: [route], choices: op.value })
      updateVolatile(config.choices, next.choices)
    },
  },
  llm: { listConfigurableProviders: () => [{ provider: 'mock', settingsNs: 'mock', settingsPath: [] }] },
  agents: { get: id => id === commandAgent.id ? commandAgent : { ...agent, id } },
  commands: { register: definition => registeredCommands.set(definition.name, definition) },
  sessionProjections: { register: async () => ({ stateOf: () => ({ ...selection, epoch: selectionEpoch }) }) },
})) { ctx.provide(key); ctx.set(key, value) }

const profiles = new Map([['mock', profile]])
let pauseAdapter
const adapter = new PiAiAdapter({
  profiles: () => profiles,
  resolveApiKey: async () => {
    const pause = pauseAdapter
    if (pause) {
      pauseAdapter = undefined
      pause.reached.resolve()
      await pause.release.promise
    }
    return 'offline'
  },
  prepareHeaders: (request, headers) => ctx.waterfall('llm-pi-ai/request-headers', request, headers, () => headers),
})
const model = { id: selection.model, name: 'Test', provider: 'mock', api: profile.api, baseUrl: baseURL,
  input: ['text'], reasoning: true, contextWindow: 100000, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
adapter.modelOf = () => model
const collection = adapter.current().models
collection.setProvider({ id: 'mock', ...host('../../@earendil-works/pi-ai/dist/api/openai-responses.js') })
collection.getAuth = async () => ({ auth: { apiKey: 'offline' } })

const calls = []
const fn = { type: 'function_call', name: 'echo', arguments: '{}', id: 'fc_123', call_id: 'call_demo', status: 'completed' }
const saved = globalThis.fetch
const mock = globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url
  const raw = typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.clone().text() : undefined
  const kind = typeof input === 'string' ? 'string' : input instanceof Request ? 'Request' : input instanceof URL ? 'URL' : 'other'
  calls.push({ url, kind, method: (init?.method ?? input?.method ?? 'GET').toUpperCase(), redirect: init?.redirect,
    headers: [...new Headers(init?.headers ?? input?.headers).entries()], raw, body: JSON.parse(raw) })
  const events = [{ type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...fn, arguments: '', status: 'in_progress' } },
    { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{}', item_id: fn.id },
    { type: 'response.output_item.done', output_index: 0, item: fn },
    { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [fn], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } }]
  return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } })
}

const config = Config({ routes: [route], choices })
await apply(ctx, config)
const messages = [{ role: 'user', id: 'user-1', source: { kind: 'user' }, content: [{ type: 'text', text: 'demo' }] }]
async function run(sessionId, extra = {}) {
  const options = { ...selection, sessionId, messages,
    tools: [{ name: 'echo', description: 'echo', parameters: { type: 'object', properties: {} } }], ...extra }
  const chunks = []
  for await (const chunk of ctx.waterfall('llm/stream', options, () => adapter.stream(options))) chunks.push(chunk)
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls', JSON.stringify(chunks.at(-1).reason))
}

let baseline
// pi-ai puts the sessionId into prompt_cache_key, so JSON invariance is checked against a
// non-tiered request of the SAME session (an auxiliary/title run keeps the body identical).
function assertTiered(call, same, tier) {
  assert.ok(call, `expected a tiered call with service_tier ${tier}`)
  assert.equal(call.url, same.url)
  assert.equal(call.method, 'POST')
  assert.equal(call.body.service_tier, tier)
  const { service_tier, ...rest } = call.body
  assert.deepEqual(rest, same.body)
  assert.equal(JSON.stringify(rest), same.raw)
  assert.equal(call.raw, `${same.raw.slice(0, -1)},"service_tier":"${tier}"}`)
  const headers = Object.fromEntries(call.headers)
  const original = Object.fromEntries(same.headers)
  if (original['content-length'] !== undefined) assert.equal(headers['content-length'], undefined)
  delete headers['content-length']
  delete original['content-length']
  assert.deepEqual(headers, original)
  assert.equal(call.redirect, 'error')
}
const noTier = (call, same) => {
  assert.ok(!('service_tier' in call.body))
  assert.ok(!call.raw.includes('service_tier'))
  assert.deepEqual(call.body, same.body)
  const headers = Object.fromEntries(call.headers)
  const original = Object.fromEntries(same.headers)
  if (original['content-length'] === undefined) assert.equal(headers['content-length'], undefined)
  assert.deepEqual(headers, original)
}

try {
  await run('s-fast', { purpose: 'title' })
  baseline = calls[0]
  assert.equal(baseline.url, `${baseURL}/responses`)
  assert.equal(baseline.method, 'POST')
  noTier(baseline, baseline)
  console.log(`fetch input: ${baseline.kind}, url ${baseline.url}, method ${baseline.method}, redirect ${baseline.redirect ?? 'unset'}, headers [${baseline.headers.map(([name]) => name).join(', ')}]`)
  await run('s-fast')
  assertTiered(calls[1], baseline, 'fast')
  await run('s-ultra', { purpose: 'title' })
  noTier(calls[2], calls[2])
  assert.equal(calls[2].body.prompt_cache_key, 's-ultra')
  await run('s-ultra')
  assertTiered(calls[3], calls[2], 'ultrafast')
  await Promise.all([run('s-fast'), run('s-std-parallel'), run('s-ultra')])
  const parallel = calls.slice(4)
  assert.equal(parallel.length, 3)
  const fast = parallel.find(c => c.body.prompt_cache_key === 's-fast')
  const ultra = parallel.find(c => c.body.prompt_cache_key === 's-ultra')
  const plain = parallel.find(c => c.body.prompt_cache_key === 's-std-parallel')
  assert.ok(fast && ultra && plain, 'all three parallel runs reached the mock')
  assertTiered(fast, baseline, 'fast')
  assertTiered(ultra, calls[2], 'ultrafast')
  noTier(plain, plain)

  // Pause the Fast stream after llm/stream took its snapshot and before it
  // reaches HTTP. Later calls for the same session should see each committed choice.
  const sessionId = 's-fast'
  const reached = Promise.withResolvers()
  const release = Promise.withResolvers()
  pauseAdapter = { reached, release }
  const offset = calls.length
  const inFlight = run(sessionId)
  const choose = mode => {
    const others = choices.filter(choice => choice.sessionId !== sessionId)
    // Apply an already validated snapshot to the same running instance as the Loader does.
    const next = Config({ routes: [route], choices: mode === 'standard' ? others : [
      ...others, { ...selection, baseURL, sessionId, mode, tier: route[mode], epoch: selectionEpoch },
    ] })
    updateVolatile(config.choices, next.choices)
  }
  try {
    await Promise.race([reached.promise, inFlight.then(() => assert.fail('Fast stream bypassed the adapter gate'))])
    assert.equal(calls.length, offset, 'held Fast call has not reached HTTP yet')
    choose('ultrafast')
    await run(sessionId)
    assertTiered(calls[offset], baseline, 'ultrafast')
    choose('standard')
    await run(sessionId)
    noTier(calls[offset + 1], baseline)
    release.resolve()
    await inFlight
    assertTiered(calls[offset + 2], baseline, 'fast')
    assert.equal(calls.length, offset + 3)
  } finally {
    release.resolve()
    await Promise.allSettled([inFlight])
  }
  choose('fast')
  selectionEpoch = 14
  await run(sessionId)
  noTier(calls.at(-1), baseline)
  choose('fast')
  await run(sessionId)
  assertTiered(calls.at(-1), baseline, 'fast')

  assert.deepEqual([...registeredCommands.keys()], ['fast', 'ultrafast'])
  await run(commandAgent.id)
  const commandBaseline = calls.at(-1)
  for (const [name, expected] of [['fast', 'fast'], ['ultrafast', 'ultrafast'], ['ultrafast', undefined]]) {
    const before = calls.length
    const result = await registeredCommands.get(name).handler({ agent: commandAgent, rawInput: '', signal: AbortSignal.timeout(1000) })
    assert.equal(result.kind, 'success', result.text)
    assert.equal(calls.length, before, 'the command itself never makes a model request')
    await run(commandAgent.id)
    if (expected) assertTiered(calls.at(-1), commandBaseline, expected)
    else noTier(calls.at(-1), commandBaseline)
  }
  console.log('PASS: real Cordis + pi-ai HTTP tiering, request isolation, stale-choice rejection, and command → choice → request')
} finally {
  await ctx.fiber.dispose()
  assert.equal(globalThis.fetch, mock)
  globalThis.fetch = saved
}
