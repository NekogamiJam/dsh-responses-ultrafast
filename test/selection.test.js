import assert from 'node:assert/strict'
import test from 'node:test'
import { currentMode, nextChoices, speedRoute } from '../policy.js'
import { foldSelection, initialSelection } from '../selection.js'

const model = { provider: 'relay', model: 'gpt-a' }
const baseURL = 'https://relay.invalid/v1'
const tiers = { fast: 'fast', ultrafast: 'ultrafast' }
const baseline = { ...model, baseURL, tiers }
const select = (seq, data) => ({ type: 'model/selection', seq, data })
const request = (seq, config) => ({ type: 'request/header', seq, data: { header: { config } } })
const replay = events => events.reduce(foldSelection, initialSelection())

test('a default route, reasoning-only change and reopened session keep a confirmed speed', () => {
  const first = speedRoute(baseline, initialSelection())
  const saved = nextChoices([], first, 'original', 'fast')
  const log = [request(2, model), select(6, { ...model, reasoningEffort: 'high' })]
  const reopened = speedRoute(baseline, replay(JSON.parse(JSON.stringify(log))))
  assert.equal(currentMode(saved, reopened, 'original'), 'fast')
  assert.equal(currentMode(saved, reopened, 'new'), 'standard')
})

test('switching model or provider and back without a request resets the previous paid tier', () => {
  const log = [select(1, model)]
  const saved = nextChoices([], speedRoute(baseline, replay(log)), 'original', 'ultrafast')
  for (const next of [{ ...model, model: 'gpt-b' }, { ...model, provider: 'other' }]) {
    const away = [...log, select(2, next)]
    const other = speedRoute({ ...baseline, ...next }, replay(away))
    assert.equal(currentMode(saved, other, 'original'), 'standard')
    assert.equal(speedRoute(baseline, replay(away)), undefined)
    const back = speedRoute(baseline, replay([...away, select(3, model)]))
    assert.equal(currentMode(saved, back, 'original'), 'standard')
    assert.equal(currentMode(nextChoices(saved, back, 'original', 'fast'), back, 'original'), 'fast')
  }
})

test('late request headers from a previously selected model do not override the current route', () => {
  const next = { ...model, model: 'gpt-b' }
  const selected = replay([request(1, model), select(2, next)])
  assert.equal(foldSelection(selected, request(3, model)), selected)
  assert.equal(foldSelection(selected, select(4, { ...next, reasoningEffort: 'high' })), selected)
})
