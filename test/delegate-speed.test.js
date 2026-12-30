import assert from 'node:assert/strict'
import test from 'node:test'
import { installDelegateSpeed } from '../delegate-speed.js'

const route = { provider: 'relay', model: 'gpt-demo', baseURL: 'https://relay.invalid/v1', tiers: { fast: 'fast', ultrafast: 'ultrafast' } }
const getRoute = ({ provider, model }) => provider === route.provider && model === route.model ? route : undefined
const tick = () => new Promise(resolve => queueMicrotask(resolve))

function setup() {
  const events = new Map(), agents = new Map(), own = new Map(), inherited = new Map(), warnings = [], cleanups = []
  const calls = [], firstRequests = []
  let enabled = false, behaviors = {}
  const emit = (event, data) => { for (const listener of events.get(event) ?? []) listener(data) }
  const tools = {
    getRegistration: (name, agent) => name === 'subagent' ? own.get(agent) ?? inherited.get(agent) : fork,
  }
  const add = (id, origin = 'user') => {
    const agent = { id, epoch: 0, selected: route,
      model: { current: () => agent.selected }, session: { header: { origin } }, ctx: { tools: {
        ...tools,
        register(definition) {
          assert.ok(!own.has(agent))
          own.set(agent, definition)
          emit('tools/change')
          return () => {
            assert.equal(own.get(agent), definition)
            own.delete(agent)
            emit('tools/change')
          }
        },
      } } }
    agents.set(id, agent)
    return agent
  }
  const parent = add('parent'), denied = add('denied')
  const def = {
    name: 'subagent', guidance: { section: 'tool:subagent' }, host: 'independent',
    parameters: { type: 'object', additionalProperties: false, required: ['prompt'], properties: {
      prompt: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' }, reasoning_effort: { type: 'string' },
    } },
    output: { schema: {}, render(args) { return args }, presentationMeta(args) { return args } },
    isConcurrencySafe: args => !Object.hasOwn(args, 'speed'),
    async execute(args, exec) {
      assert.ok(!Object.hasOwn(args, 'speed'))
      calls.push({ args, exec })
      if (behaviors.reject) throw new Error('Native permission denied')
      if (behaviors.barrier) await behaviors.barrier
      const id = args.prompt
      const child = add(id, 'subagent')
      if (behaviors.noise) {
        emit('subagent/start', { id, runId: `${id}-fork`, parentSessionId: parent.id, provider: 'fork', local: true })
        firstRequests.push(speeds.select({ ...route, sessionId: id }))
      }
      emit('subagent/start', { id, runId: id, parentSessionId: parent.id, provider: 'spawn', local: true })
      firstRequests.push(speeds.select({ ...route, sessionId: id }))
      if (behaviors.failAfterStart) throw new Error('Native inbox rejected')
      return { kind: 'activation', name: child.id }
    },
  }
  const fork = { ...def, name: 'subagent_fork' }
  inherited.set(parent, def)
  const ctx = {
    tools, agents: { get: id => agents.get(id), list: () => [...agents.values()] },
    subagents: { getProvider: name => name === 'spawn' ? { continuable: true, capabilities: { agentOptions: true }, inheritsParentContext: false } : undefined },
    logger: { warn: (...args) => warnings.push(args) },
    on(event, listener) { events.set(event, [...events.get(event) ?? [], listener]) },
    effect(fn) { cleanups.push(fn()) },
  }
  const speeds = installDelegateSpeed(ctx, { enabled: () => enabled, resolve: getRoute,
    selection: agent => ({ epoch: agent.epoch, ...agent.selected }) })
  const change = async value => { enabled = value; emit('settings/document-updated', 'responses-fast'); await tick() }
  const exec = { agent: parent, signal: new AbortController().signal }
  const args = (prompt, speed) => ({ prompt, provider: route.provider, model: route.model, ...(speed === undefined ? {} : { speed }) })
  return { get: (agent = parent) => tools.getRegistration('subagent', agent), fork, def, parent, denied, calls, firstRequests,
    own, inherited, agents, change, exec, args, emit, speeds, warnings, setBehaviors: value => { behaviors = value },
    close: () => cleanups.forEach(fn => fn()) }
}

test('only visible subagent is shadowed; omitted and empty speed preserve native dispatch', async () => {
  const f = setup()
  try {
    await tick()
    assert.equal(f.get(), f.def)
    assert.equal(f.own.size, 0)
    await f.change(true)
    const tool = f.get()
    assert.notEqual(tool, f.def)
    assert.equal(tool.origin, f.def)
    assert.equal(f.get(f.denied), undefined)
    assert.equal(f.denied.ctx.tools.getRegistration('subagent_fork', f.parent), f.fork)
    assert.deepEqual(tool.parameters.properties.speed.enum, ['', 'standard', 'fast', 'ultrafast'])
    assert.deepEqual(tool.parameters.required, f.def.parameters.required)
    const omission = f.args('first')
    const empty = { ...f.args('second', ''), reasoning_effort: '' }
    await tool.execute(omission, f.exec)
    await tool.execute(empty, f.exec)
    await tool.execute(f.args('third', 'standard'), f.exec)
    assert.equal(f.calls[0].args, omission)
    assert.deepEqual(f.calls[1], { args: { ...f.args('second'), reasoning_effort: '' }, exec: f.exec })
    assert.equal(tool.isConcurrencySafe(empty), true)
    assert.deepEqual(tool.output.render(empty), f.calls[1].args)
    assert.deepEqual(f.firstRequests, [undefined, undefined, undefined])
    assert.equal(f.get(), tool, 'keep the exact registration identity across authorized calls')
    await f.change(false)
    assert.equal(f.get(), f.def)
    await assert.rejects(tool.execute(f.args('stale', 'fast'), f.exec), /no longer available/)
  } finally { f.close() }
})

test('paid speed binds one live spawn before the first request and does not migrate', async () => {
  const f = setup()
  try {
    await f.change(true)
    const tool = f.get()
    const barrier = Promise.withResolvers()
    f.setBehaviors({ barrier: barrier.promise, noise: true })
    const a = tool.execute(f.args('a', 'fast'), f.exec)
    const b = tool.execute(f.args('b', 'ultrafast'), f.exec)
    assert.equal(f.speeds.select({ ...route, sessionId: f.parent.id }), undefined)
    barrier.resolve()
    await Promise.all([a, b])
    assert.deepEqual(f.firstRequests, [undefined, { baseURL: route.baseURL, tier: 'fast' },
      undefined, { baseURL: route.baseURL, tier: 'ultrafast' }])
    assert.equal(f.speeds.select({ ...route, sessionId: 'unrelated' }), undefined)
    f.agents.get('a').epoch++
    assert.equal(f.speeds.select({ ...route, sessionId: 'a' }), undefined)
    f.emit('subagent/end', { id: 'b', runId: 'wrong' })
    assert.equal(f.speeds.select({ ...route, sessionId: 'b' }).tier, 'ultrafast')
    f.emit('subagent/end', { id: 'b', runId: 'b' })
    assert.equal(f.speeds.select({ ...route, sessionId: 'b' }), undefined)
    assert.deepEqual(f.warnings, [])
  } finally { f.close() }
})

test('native denial, unannounced permission revocation and failed child admission do not leave speed bindings', async () => {
  const f = setup()
  try {
    await f.change(true)
    const tool = f.get()
    await assert.rejects(tool.execute({ prompt: 'bad', speed: 'fast' }, f.exec), /explicit provider and model/)
    await assert.rejects(tool.execute({ ...f.args('bad', 'fast'), model: 'other' }, f.exec), /does not offer/)
    f.setBehaviors({ reject: true })
    await assert.rejects(tool.execute(f.args('denied-by-native', 'fast'), f.exec), /Native permission denied/)
    assert.equal(f.speeds.select({ ...route, sessionId: 'denied-by-native' }), undefined)
    f.setBehaviors({ failAfterStart: true })
    await assert.rejects(tool.execute(f.args('rollback', 'fast'), f.exec), /Native inbox rejected/)
    assert.equal(f.speeds.select({ ...route, sessionId: 'rollback' }), undefined)
    f.inherited.delete(f.parent)
    await assert.rejects(tool.execute(f.args('denied-at-dispatch'), f.exec), /no longer available/)
    await tick()
    assert.equal(f.get(), undefined)
    assert.ok(!f.calls.some(({ args }) => args.prompt === 'denied-at-dispatch'))
  } finally { f.close() }
})
