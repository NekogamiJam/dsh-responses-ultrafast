import assert from 'node:assert/strict'
import test from 'node:test'
import { installForkSpeed } from '../fork-speed.js'
import { effectiveChoice, effectiveMode, nextChoices, speedChoice } from '../policy.js'

const fast = { provider: 'relay', model: 'gpt-model', baseURL: 'https://relay.invalid/v1', tiers: { fast: 'priority', ultrafast: 'ultrafast' } }

function setup() {
  const agents = new Map(), listeners = new Map(), cleanups = []
  let saved = []
  const make = (id, parent = null, selected = fast, createdAt = 1) => {
    const agent = { id, selected, epoch: 0, model: { current: () => agent.selected },
      session: { header: { origin: parent && 'subagent', parentSession: parent?.id, createdAt } } }
    agents.set(id, agent)
    return agent
  }
  const target = agent => ({ ...agent.selected, epoch: agent.epoch })
  const ctx = { agents: { get: id => agents.get(id) },
    subagents: { getProvider: name => ({ inheritsParentContext: name !== 'spawn', continuable: true }) },
    on(name, fn) { listeners.set(name, fn) }, effect(fn) { cleanups.push(fn()) } }
  const choice = agent => effectiveChoice(saved, target(agent), agent.id, forks.baseline(agent, target(agent)))
  const forks = installForkSpeed(ctx, { resolve: selected => selected,
    selection: agent => ({ epoch: agent.epoch, ...agent.selected }), parentChoice: choice })
  const start = (agent, { provider = 'fork', source = 'startup', parent = agent.session.header.parentSession, local = true } = {}) => {
    listeners.get('agent/created')({ agent, source })
    listeners.get('subagent/start')({ id: agent.id, provider, parentSessionId: parent, local })
  }
  const set = (agent, mode) => { saved = nextChoices(saved, target(agent), agent.id, mode, !!agent.session.header.parentSession) }
  return { make, start, set, choice, target, forks, close: () => cleanups.forEach(fn => fn()) }
}

test('a fresh native fork gets a snapshot of its direct parent choice, including a nested fork', () => {
  const f = setup()
  try {
    const parent = f.make('parent')
    const child = f.make('child', parent)
    f.set(parent, 'fast')
    f.start(child)
    assert.deepEqual(f.choice(child), speedChoice(f.target(child), 'child', 'fast'))
    assert.deepEqual(f.forks.retained(child.id), f.choice(child))
    f.set(parent, 'ultrafast')
    assert.equal(f.choice(child).mode, 'fast')
    f.set(child, 'standard')
    const grandchild = f.make('grand', child)
    f.start(grandchild)
    assert.equal(f.choice(grandchild), undefined, 'an explicit Standard blocks inheritance')
    f.set(child, 'ultrafast')
    const nestedPaid = f.make('nested-paid', child)
    f.start(nestedPaid)
    assert.equal(f.choice(nestedPaid).mode, 'ultrafast')
    assert.equal(f.choice(parent).mode, 'ultrafast')
    child.epoch += 2
    assert.equal(f.choice(child), undefined, 'moving away and back cannot revive the previous epoch')
  } finally { f.close() }
})

test('fresh fork inheritance rejects a mismatched route, parent or backend; resume never recaptures', () => {
  const f = setup()
  try {
    const parent = f.make('parent')
    f.set(parent, 'fast')
    for (const [id, options, model] of [
      ['spawn', { provider: 'spawn' }, fast],
      ['foreign-parent', { parent: 'other' }, fast],
      ['foreign-route', {}, { ...fast, model: 'gpt-different' }],
      ['old-resume', { source: 'resume' }, fast],
      ['external', { local: false }, fast],
    ]) {
      const child = f.make(id, parent, model)
      f.start(child, options)
      assert.equal(f.choice(child), undefined, id)
    }
    const child = f.make('fork', parent)
    f.start(child)
    f.set(parent, 'ultrafast')
    const resumed = f.make(child.id, parent)
    f.start(resumed, { source: 'resume' })
    assert.equal(f.choice(resumed).mode, 'fast')
    const reused = f.make(child.id, parent, fast, 2)
    f.start(reused, { source: 'resume' })
    assert.equal(f.choice(reused), undefined, 'an unrelated log cannot reuse a cached default')
  } finally { f.close() }
})

test('route-scoped Standard is a persistent child override, not a removal of the choice', () => {
  const route = { ...fast, epoch: 2 }
  const fallback = speedChoice(route, 'child', 'ultrafast')
  const saved = nextChoices([], route, 'child', 'standard', true)
  assert.equal(effectiveMode(saved, route, 'child', fallback), 'standard')
  assert.equal(effectiveMode([], route, 'child', fallback), 'ultrafast')
  assert.deepEqual(nextChoices(saved, route, 'child', 'standard'), [])
  assert.equal(effectiveMode(saved, { ...route, epoch: 3 }, 'child', fallback), 'standard')
})
