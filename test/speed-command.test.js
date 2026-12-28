import assert from 'node:assert/strict'
import test from 'node:test'
import { speedCommand } from '../speed-host.js'
import { currentMode, nextChoices, speedRoute } from '../policy.js'

const model = { provider: 'test', model: 'gpt-test' }
const target = { ...model, baseURL: 'https://test.invalid/v1', tiers: { fast: 'fast', ultrafast: 'ultrafast' } }
const invocation = (id = 'one', rawInput = '') => ({ agent: { id, session: { header: {} } }, rawInput, signal: new AbortController().signal })
const state = (choices = []) => {
  let epoch = 4, tiers = target.tiers, revision = 7
  let beforeWrite
  const read = () => ({ route: speedRoute({ ...target, tiers }, { ...model, epoch }), choices, revision })
  const writes = []
  const change = speedCommand({ async mutate(ns, [{ op, path, value }], expected) {
    assert.equal(ns, 'responses-fast')
    assert.equal(op, 'set')
    assert.deepEqual(path, ['choices'])
    writes.push(expected)
    await beforeWrite?.()
    if (revision !== expected) throw Object.assign(new Error('conflict'), { code: 'SETTINGS_CONFLICT' })
    choices = value
    revision++
  } }, read)
  return {
    read, writes, change,
    choose: (tier, id) => change(invocation(id), tier),
    active: id => currentMode(choices, read().route, id),
    swap: () => { ++epoch },
    setTiers: value => { tiers = value },
    onWrite: callback => { beforeWrite = callback },
    externalChoice: (id, mode) => { choices = nextChoices(choices, read().route, id, mode); ++revision },
  }
}

test('two Codex-style toggles use the same saved choice the bolt reads', async () => {
  const rig = state()
  assert.equal(rig.active('one'), 'standard')
  for (const [tier, expected, text] of [
    ['fast', 'fast', 'Fast'], ['fast', 'standard', 'Standard'], ['ultrafast', 'ultrafast', 'UltraFast'],
    ['fast', 'fast', 'Fast'], ['ultrafast', 'ultrafast', 'UltraFast'], ['ultrafast', 'standard', 'Standard'],
  ]) {
    assert.deepEqual(await rig.choose(tier), { kind: 'success', text: `Speed: ${text}.` })
    assert.equal(rig.active('one'), expected)
    assert.equal(rig.active('two'), 'standard')
  }
})

test('unavailable tier, arguments, or child session leave the existing choice untouched', async () => {
  const rig = state()
  await rig.choose('fast')
  rig.setTiers({ fast: 'fast' })
  assert.equal((await rig.choose('ultrafast')).kind, 'error')
  assert.deepEqual(await rig.change(invocation('one', ' off'), 'fast'), { kind: 'error', text: 'Usage: /fast' })
  const child = invocation('child')
  child.agent.session.header.origin = 'subagent'
  assert.equal((await rig.change(child, 'fast')).kind, 'error')
  assert.equal(rig.active('one'), 'fast')
  assert.equal(rig.writes.length, 1)
})

test('retry preserves other sessions but does not invert a toggle after the original selection changes', async () => {
  const rig = state()
  rig.onWrite(() => { rig.onWrite(); rig.externalChoice('two', 'ultrafast') })
  assert.equal((await rig.choose('fast')).kind, 'success')
  assert.deepEqual(rig.writes, [7, 8])
  assert.equal(rig.active('two'), 'ultrafast')
  rig.onWrite(() => { rig.onWrite(); rig.externalChoice('one', 'ultrafast') })
  assert.equal((await rig.choose('fast')).kind, 'error')
  assert.equal(rig.active('one'), 'ultrafast')
  assert.deepEqual(rig.writes, [7, 8, 9])
})

test('a save already in flight cannot revive speed after switching away and back', async () => {
  const rig = state()
  const reached = Promise.withResolvers(), receipt = Promise.withResolvers()
  rig.onWrite(() => { reached.resolve(); return receipt.promise })
  const saved = rig.choose('fast')
  await reached.promise
  rig.swap()
  receipt.resolve()
  assert.equal((await saved).kind, 'error')
  assert.equal(rig.active('one'), 'standard')
  assert.equal(state(structuredClone(rig.read().choices)).active('one'), 'fast', 'same stored epoch can still restore the selection')
})
