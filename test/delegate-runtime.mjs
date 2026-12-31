// Test a real DSH tools registry, subagent tool, local lifecycle and Agent loop.
// The only model is an offline adapter; Requests and Session storage are test-owned.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { apply, Config, inject } from '../index.js'
import { CHILD_DEFAULT_PATH, nextChoices, NS, SELECTION } from '../policy.js'

const install = process.env.DSH_INSTALL_DIR
assert.ok(install, 'delegate-runtime.mjs requires DSH_INSTALL_DIR')
const host = createRequire(join(install, 'package.json'))
const { Context } = host('@deepseek-ai/cordis')
const { LlmAdapter } = host('@deepseek-ai/dsh-llm')
const { SessionId } = host('@deepseek-ai/dsh-session')
const { PtcToolRegistry } = host('@deepseek-ai/dsh-tool-registry-ptc')
const { updateVolatile } = createRequire(host.resolve('@deepseek-ai/schemastery/package.json'))('@deepseek-ai/cosmokit')
const ctx = new Context()
const scratch = await mkdtemp(fileURLToPath(new URL('.delegate-runtime-', import.meta.url)))
const route = { provider: 'offline', model: 'gpt-test', baseURL: 'https://responses.invalid/v1' }
const otherRoute = { ...route, model: 'gpt-other' }
const rules = [route, otherRoute, { ...route, provider: 'not-allowed' }].map(target => ({ ...target, fast: 'priority', ultrafast: 'ultrafast' }))
const models = [route, otherRoute].map(({ provider, model: id }) => ({ provider, id, name: id,
  context: { contextWindow: 32000 }, defaultMaxTokens: 2048 }))
const seen = new Map() // request bodies indexed by exact Session ID
const started = new Map()
const ended = new Map()
const gates = new Map()
let holdNext = false
let revision = 0
const config = Config({ routes: rules })
const update = (key, value) => {
  updateVolatile(config[key], Config({ [key]: value })[key])
  ctx.emit('settings/document-updated', NS, ++revision)
}
function setChoice(agent, mode) {
  const { epoch } = ctx.sessionProjections.snapshot(agent.session, [SELECTION]).values[SELECTION]
  update('choices', nextChoices(config.choices.get(), { ...route, epoch, tiers: { fast: 'priority', ultrafast: 'ultrafast' } },
    agent.id, mode, agent.session.header.origin === 'subagent'))
}

const originalFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  assert.equal(url, `${route.baseURL}/responses`, 'never send a live request')
  const sessionId = new Headers(init.headers).get('x-offline-session-id')
  assert.ok(sessionId)
  const body = JSON.parse(init.body)
  seen.set(sessionId, [...seen.get(sessionId) ?? [], body])
  return Response.json({})
}

class Offline extends LlmAdapter {
  providerInfo(provider) { return { id: provider, name: 'Offline' } }
  async listModels() { return models }
  async resolveModel(_provider, id) {
    const model = models.find(row => row.id === id)
    assert.ok(model, `unregistered fixture model: ${id}`)
    return model
  }
  async *stream(options) {
    const { provider, model, sessionId } = options
    const request = { provider, model, sessionId, purpose: options.purpose, baseURL: route.baseURL }
    const headers = await ctx.waterfall('llm-pi-ai/request-headers', request, {
      'content-type': 'application/json', 'x-offline-session-id': sessionId,
    }, () => ({ 'content-type': 'application/json', 'x-offline-session-id': sessionId }))
    await fetch(`${route.baseURL}/responses`, { method: 'POST', headers,
      body: JSON.stringify({ model, prompt_cache_key: sessionId }) })
    const held = gates.get(sessionId)
    if (held && !held.claimed) {
      held.claimed = true
      await held.promise
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, delta: 'offline result' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'offline result' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const plugin = (name, config = {}) => {
  const mod = host(`@deepseek-ai/${name}`)
  return ctx.plugin(mod.default ?? { name: mod.name, inject: mod.inject, apply: mod.apply, Config: mod.Config }, config)
}

try {
  await plugin('dsh-llm')
  await plugin('dsh-session-store')
  await plugin('dsh-session-data-persisted')
  await plugin('dsh-session-projection')
  await plugin('dsh-system-prompt')
  await plugin('dsh-fs-local')
  await plugin('dsh-working-directory')
  await plugin('dsh-working-directory-context')
  await plugin('dsh-tools')
  await plugin('dsh-tool-registry-native')
  await plugin('dsh-agent')
  await plugin('dsh-agent-loop')
  await plugin('dsh-session-persistence-jsonl', { root: scratch, compression: 'none' })
  // Cold subagent restore uses exact Session observations, which the base
  // query service implements without a full-text search backend.
  await ctx.plugin(host('@deepseek-ai/dsh-session-query').SessionQueryEngine)
  await plugin('dsh-subagent')
  await plugin('dsh-subagent-spawn-in-process', { providerName: 'spawn' })
  await plugin('dsh-subagent-fork-in-process', { providerName: 'fork' })
  await plugin('dsh-tool-subagent', { provider: 'spawn', toolName: 'subagent', modelSelection: true })
  await plugin('dsh-tool-subagent', { provider: 'fork', toolName: 'subagent_fork', maxDepth: 2 })
  ctx.llm.registerAdapter([route.provider], new Offline())
  ctx.llm.registerConfigurableProviders([route.provider, 'not-allowed'].map(provider => ({
    provider, displayName: provider, settingsNs: provider, settingsPath: [],
  })))
  ctx.provide('settings')
  ctx.set('settings', {
    configure: () => () => {},
    describe: () => [route.provider, 'not-allowed'].map(ns => ({ ns, value: { api: 'openai-responses', baseURL: route.baseURL } })),
  })
  const resources = new Map()
  ctx.provide('webServer')
  ctx.set('webServer', { register(resource) {
    resources.set(resource.path, resource)
    return () => resources.delete(resource.path)
  } })

  ctx.on('subagent/start', info => {
    started.set(info.id, info)
    if (holdNext) {
      holdNext = false
      gates.set(info.id, Promise.withResolvers())
    }
  }, { global: true })
  ctx.on('subagent/end', info => { ended.set(info.runId, info) }, { global: true })
  const init = await ctx.agents.create({ sessionId: SessionId('delegate-test-parent'),
    agentOptions: { provider: route.provider, model: route.model }, meta: { cwd: scratch } })
  const parent = init.agent
  const native = ctx.tools.get('subagent', parent)
  const nativeFork = ctx.tools.get('subagent_fork', parent)
  assert.ok(native?.parameters?.properties?.provider)
  assert.ok(nativeFork)

  await ctx.plugin({ name: 'offline-responses-speed', inject, apply: scope => apply(scope, config) })
  assert.equal(ctx.tools.get('subagent', parent), native, 'disabled leaves the original tool exposed')

  // A scope that already denied the native tool must not gain the plugin one.
  const blockBeforeEnable = parent.ctx.tools.restrict({ deny: ['subagent'] })
  update('delegateSpeed', true)
  await Promise.resolve()
  assert.equal(ctx.tools.get('subagent', parent), undefined)
  blockBeforeEnable()
  await Promise.resolve()
  const wrapped = ctx.tools.get('subagent', parent)
  assert.notEqual(wrapped, native)
  assert.ok(wrapped?.parameters?.properties?.speed)
  assert.equal(ctx.tools.get('subagent_fork', parent), nativeFork)
  assert.equal(ctx.tools.getAll(parent).filter(tool => tool.name === 'subagent').length, 1)

  let calls = 0
  const invoke = async (args, name = 'subagent', agent = parent) => {
    const result = await ctx.tools.execute({ agent, signal: AbortSignal.timeout(10000), calls: [{
      type: 'tool-call', id: `delegate-call-${++calls}`, name, arguments: JSON.stringify(args),
    }] })
    return result.results[0].result
  }
  const ordinary = { description: 'Offline test task', prompt: 'Reply offline.' }
  async function waitUntil(what, condition) {
    const deadline = Date.now() + 4000
    while (!condition() && Date.now() < deadline) await delay(10)
    assert.ok(condition(), what)
  }

  async function startChild(callback) {
    const before = new Set(started.keys())
    await callback()
    const child = [...started.keys()].find(id => !before.has(id))
    assert.ok(child, 'the real local backend must publish a child before the tool returns')
    await waitUntil('the real Agent loop must start the child model request', () => seen.has(child))
    return child
  }

  async function startTool(name, args, agent) {
    return startChild(async () => {
      const result = await invoke({ ...ordinary, ...args }, name, agent)
      assert.equal(result.isError, false, JSON.stringify(result.content))
    })
  }

  async function probe(agent, selected = agent.model.current()) {
    const before = seen.get(agent.id)?.length ?? 0
    const chunks = []
    for await (const chunk of ctx.llm.stream({ ...selected, sessionId: agent.id,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Offline tier probe' }] }] })) chunks.push(chunk)
    assert.equal(chunks.at(-1).reason.kind, 'stop', JSON.stringify(chunks.at(-1)))
    assert.equal(seen.get(agent.id)?.length, before + 1)
    return seen.get(agent.id).at(-1)
  }

  async function baseline(agent) {
    const resource = resources.get(CHILD_DEFAULT_PATH)
    assert.equal(resource?.auth, 'required')
    const request = new Request(`https://local.invalid${CHILD_DEFAULT_PATH}?sessionId=${agent.id}`)
    assert.equal((await resource.resource(request, { principal: { kind: 'delegate' }, signal: AbortSignal.timeout(1000) })).status, 403)
    const response = await resource.resource(request, { principal: { kind: 'owner' }, signal: AbortSignal.timeout(1000) })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    return (await response.json()).choice
  }

  const block = parent.ctx.tools.restrict({ deny: ['subagent'] })
  await Promise.resolve()
  assert.equal(ctx.tools.get('subagent', parent), undefined, 'a later scoped deny must also remove the shadow')
  assert.equal((await invoke(ordinary)).isError, true)
  assert.equal(started.size, 0)
  block()
  await Promise.resolve()
  assert.ok(ctx.tools.get('subagent', parent)?.parameters?.properties?.speed)

  const unapproved = await invoke({ ...ordinary, provider: 'not-allowed', model: route.model, speed: 'fast' })
  assert.equal(unapproved.isError, true)
  assert.match(JSON.stringify(unapproved.content), /not allowed by the current subagent model selection setting/)
  assert.equal(started.size, 0)

  // A guarded definition must still traverse the same host pipeline.
  const guard = parent.ctx.tools.guard(exec => exec.name === 'subagent' ? { reason: 'fixture deny' } : undefined)
  const denied = await invoke({ ...ordinary, provider: route.provider, model: route.model, speed: 'fast' })
  assert.equal(denied.isError, true)
  assert.match(JSON.stringify(denied.content), /fixture deny/)
  assert.equal(started.size, 0)
  guard()

  setChoice(parent, 'ultrafast')
  for (const [suffix, extra, tier] of [
    ['omitted', {}, undefined],
    ['empty', { speed: '' }, undefined],
    ['paid', { speed: 'fast', provider: route.provider, model: route.model }, 'priority'],
  ]) {
    const child = await startTool('subagent', { name: `child-${suffix}`, ...extra })
    assert.equal(seen.get(child)[0].service_tier, tier)
  }

  update('delegateSpeed', false)
  await Promise.resolve()
  assert.equal(ctx.tools.get('subagent', parent), native)
  assert.equal(ctx.tools.get('subagent_fork', parent), nativeFork)
  console.log('PASS: real DSH permissions, same-name shadow, native empty behavior and first local child stream')

  setChoice(parent, 'fast')
  assert.equal((await probe(parent)).service_tier, 'priority')
  holdNext = true
  const forkId = await startTool('subagent_fork', { name: 'first-fork' })
  const fork = ctx.agents.get(forkId)
  assert.ok(fork)
  assert.equal(config.delegateSpeed.get(), false)
  assert.equal(started.get(forkId).parentSessionId, parent.id)
  assert.deepEqual(seen.get(forkId)[0], { model: route.model, prompt_cache_key: forkId, service_tier: 'priority' })
  const inherited = await baseline(fork)
  assert.equal(inherited.sessionId, forkId)
  assert.equal(inherited.mode, 'fast')
  assert.equal(await baseline(parent), null)

  // A live fork snapshots the selected rate; a later parent switch doesn't
  // modify the child. The child's manual Standard choice masks inheritance.
  setChoice(parent, 'ultrafast')
  assert.equal((await probe(fork)).service_tier, 'priority')
  setChoice(fork, 'standard')
  assert.equal(config.choices.get().find(row => row.sessionId === forkId)?.tier, '')
  assert.equal((await probe(fork)).service_tier, undefined)
  assert.equal((await probe(parent)).service_tier, 'ultrafast')

  const nestedId = await startTool('subagent_fork', { name: 'nested-standard' }, fork)
  assert.equal(started.get(nestedId).parentSessionId, forkId)
  assert.equal(seen.get(nestedId)[0].service_tier, undefined, 'nested fork must observe its direct parent’s explicit Standard')

  fork.model.select({ provider: otherRoute.provider, model: otherRoute.model })
  assert.equal((await probe(fork)).service_tier, undefined)
  fork.model.select({ provider: route.provider, model: route.model })
  assert.equal(await baseline(fork), null, 'A → B → A may not revive inherited speed')
  assert.equal((await probe(fork)).service_tier, undefined)
  gates.get(forkId).resolve()

  const differentRoute = await startChild(async () => {
    await ctx.subagents.startActivation({ parent, provider: 'fork', name: 'other-model-fork', label: ordinary.description,
      agentOptions: { provider: otherRoute.provider, model: otherRoute.model },
      prompt: [{ type: 'text', text: ordinary.prompt }], signal: AbortSignal.timeout(10000), delivery: 'caller' })
  })
  assert.deepEqual(seen.get(differentRoute)[0], { model: otherRoute.model, prompt_cache_key: differentRoute },
    'programmatically forking to another model cannot take the current parent tier')

  holdNext = true
  const spawnId = await startTool('subagent', { name: 'manual-spawn' })
  const spawn = ctx.agents.get(spawnId)
  assert.ok(spawn)
  assert.equal(seen.get(spawnId)[0].service_tier, undefined)
  setChoice(spawn, 'fast')
  assert.equal((await probe(spawn)).service_tier, 'priority')
  assert.equal((await probe(parent)).service_tier, 'ultrafast')
  gates.get(spawnId).resolve()
  console.log('PASS: real fork wire tier inheritance (switch off), scoped manual override, nested and route isolation')

  // Completed children are restored for a subsequent message. An inherited
  // speed remains a snapshot; a later parent change is not reapplied at resume.
  const resumedId = await startTool('subagent_fork', { name: 'resumable-fork' })
  assert.equal(seen.get(resumedId)[0].service_tier, 'ultrafast')
  const originalRun = started.get(resumedId).runId
  await waitUntil('the original child residency must end before a cold resume', () => ended.has(originalRun))
  setChoice(parent, 'fast')
  await ctx.subagents.sendMessage(parent, resumedId, [{ type: 'text', text: 'Second offline task.' }], { signal: AbortSignal.timeout(10000) })
  await waitUntil('the resumed child must send a new model request', () => seen.get(resumedId).length > 1)
  assert.notEqual(started.get(resumedId).runId, originalRun)
  assert.equal(seen.get(resumedId).at(-1).service_tier, 'ultrafast')
  console.log('PASS: cold child restoration does not recapture the parent’s newer rate')

  // A PTC root exposes only its program entry directly. The subagent schema
  // must be extended inside the live bindings without touching the fork.
  const ptcAgent = (await ctx.agents.create({ sessionId: SessionId('delegate-test-ptc'),
    agentOptions: { provider: route.provider, model: route.model }, meta: { cwd: scratch } })).agent
  const ptc = new PtcToolRegistry(ptcAgent.ctx, { name: 'run_code' })
  ptc.mountRoot()
  const bindings = name => ptc.bindings(ptcAgent).filter(tool => tool.name === name)
  assert.deepEqual(ctx.tools.getAll(ptcAgent).map(tool => tool.name), ['run_code'])
  assert.deepEqual(bindings('subagent'), [native])
  update('delegateSpeed', true)
  await Promise.resolve()
  assert.equal(bindings('subagent').length, 1)
  assert.ok(bindings('subagent')[0].parameters.properties.speed)
  assert.deepEqual(bindings('subagent_fork'), [nativeFork])
  console.log('PASS: real PTC binding sees one extended subagent and the native fork')
} finally {
  for (const gate of gates.values()) gate.resolve()
  try { await ctx.fiber.dispose() }
  finally {
    globalThis.fetch = originalFetch
    await rm(scratch, { recursive: true, force: true })
  }
}
