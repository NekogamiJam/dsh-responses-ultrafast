// Test a real DSH tools registry, subagent tool, local lifecycle and Agent loop.
// The only model is an offline adapter; Session storage is test-owned.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createSelectionProjection } from '../selection.js'

const install = process.env.DSH_INSTALL_DIR
assert.ok(install, 'delegate-runtime.mjs requires DSH_INSTALL_DIR')
const host = createRequire(join(install, 'package.json'))
const { Context } = host('@deepseek-ai/cordis')
const { LlmAdapter } = host('@deepseek-ai/dsh-llm')
const { SessionId } = host('@deepseek-ai/dsh-session')
const { PtcToolRegistry } = host('@deepseek-ai/dsh-tool-registry-ptc')
const z = createRequire(host.resolve('@deepseek-ai/dsh-session-projection'))('zod').z
const ctx = new Context()
const scratch = await mkdtemp(fileURLToPath(new URL('.delegate-runtime-', import.meta.url)))
const route = { provider: 'offline', model: 'gpt-test', baseURL: 'https://responses.invalid/v1',
  tiers: { fast: 'priority', ultrafast: 'ultrafast' } }
const model = { provider: route.provider, id: route.model, name: 'Offline', context: { contextWindow: 32000 }, defaultMaxTokens: 2048 }
const seen = new Map()
const started = new Map()
let delegate
let enabled = false

class Offline extends LlmAdapter {
  providerInfo(provider) { return { id: provider, name: 'Offline' } }
  async listModels() { return [model] }
  async resolveModel(_provider, id) {
    assert.equal(id, route.model)
    return model
  }
  async *stream(options) {
    seen.set(options.sessionId, delegate?.select(options))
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
  await plugin('dsh-subagent')
  await plugin('dsh-subagent-spawn-in-process', { providerName: 'spawn' })
  await plugin('dsh-subagent-fork-in-process', { providerName: 'fork' })
  await plugin('dsh-tool-subagent', { provider: 'spawn', toolName: 'subagent', modelSelection: true })
  await plugin('dsh-tool-subagent', { provider: 'fork', toolName: 'subagent_fork' })
  ctx.llm.registerAdapter([route.provider], new Offline())
  const projection = await ctx.sessionProjections.register(createSelectionProjection(z))

  ctx.on('subagent/start', info => { started.set(info.id, info) }, { global: true })
  const init = await ctx.agents.create({ sessionId: SessionId('delegate-test-parent'),
    agentOptions: { provider: route.provider, model: route.model }, meta: { cwd: scratch } })
  const parent = init.agent
  const native = ctx.tools.get('subagent', parent)
  const nativeFork = ctx.tools.get('subagent_fork', parent)
  assert.ok(native?.parameters?.properties?.provider)
  assert.ok(nativeFork)

  const { installDelegateSpeed } = await import('../delegate-speed.js')
  delegate = installDelegateSpeed(ctx, {
    enabled: () => enabled,
    resolve: target => target.model === route.model && [route.provider, 'not-allowed'].includes(target.provider)
      ? { ...route, provider: target.provider } : undefined,
    selection: agent => projection.stateOf(agent.session),
  })
  assert.equal(ctx.tools.get('subagent', parent), native, 'disabled leaves the original tool exposed')

  // A scope that already denied the native tool must not gain the plugin one.
  const blockBeforeEnable = parent.ctx.tools.restrict({ deny: ['subagent'] })
  enabled = true
  ctx.emit('settings/document-updated', 'responses-fast', 1)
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
  const invoke = async (args) => {
    const result = await ctx.tools.execute({ agent: parent, signal: AbortSignal.timeout(10000), calls: [{
      type: 'tool-call', id: `delegate-call-${++calls}`, name: 'subagent', arguments: JSON.stringify(args),
    }] })
    return result.results[0].result
  }
  const ordinary = { description: 'Offline test task', prompt: 'Reply offline.' }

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

  for (const [suffix, extra, tier] of [
    ['omitted', {}, undefined],
    ['empty', { speed: '' }, undefined],
    ['paid', { speed: 'fast', provider: route.provider, model: route.model }, { baseURL: route.baseURL, tier: 'priority' }],
  ]) {
    const before = new Set(started.keys())
    const result = await invoke({ ...ordinary, name: `child-${suffix}`, ...extra })
    assert.equal(result.isError, false, JSON.stringify(result.content))
    const child = [...started.keys()].find(id => !before.has(id))
    assert.ok(child, 'the real local backend must publish a child before the tool returns')
    const deadline = Date.now() + 4000
    while (!seen.has(child) && Date.now() < deadline) await delay(10)
    assert.ok(seen.has(child), 'the real Agent loop must start the child model request')
    assert.deepEqual(seen.get(child), tier)
  }

  enabled = false
  ctx.emit('settings/document-updated', 'responses-fast', 2)
  await Promise.resolve()
  assert.equal(ctx.tools.get('subagent', parent), native)
  assert.equal(ctx.tools.get('subagent_fork', parent), nativeFork)
  console.log('PASS: real DSH permissions, same-name shadow, native empty behavior and first local child stream')

  // A PTC root exposes only its program entry directly. The subagent schema
  // must be extended inside the live bindings without touching the fork.
  const ptcAgent = (await ctx.agents.create({ sessionId: SessionId('delegate-test-ptc'),
    agentOptions: { provider: route.provider, model: route.model }, meta: { cwd: scratch } })).agent
  const ptc = new PtcToolRegistry(ptcAgent.ctx, { name: 'run_code' })
  ptc.mountRoot()
  const bindings = name => ptc.bindings(ptcAgent).filter(tool => tool.name === name)
  assert.deepEqual(ctx.tools.getAll(ptcAgent).map(tool => tool.name), ['run_code'])
  assert.deepEqual(bindings('subagent'), [native])
  enabled = true
  ctx.emit('settings/document-updated', 'responses-fast', 3)
  await Promise.resolve()
  assert.equal(bindings('subagent').length, 1)
  assert.ok(bindings('subagent')[0].parameters.properties.speed)
  assert.deepEqual(bindings('subagent_fork'), [nativeFork])
  console.log('PASS: real PTC binding sees one extended subagent and the native fork')
} finally {
  try { await ctx.fiber.dispose() }
  finally { await rm(scratch, { recursive: true, force: true }) }
}
