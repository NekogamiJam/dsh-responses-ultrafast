// Real DSH SessionProjectionRegistry + CommandRuntime verification for the
// speed selection projection and the /fast /ultrafast command registration.
// No model request, no profile access, no network: a bare Cordis Context over
// in-memory array session data, expected to pass on 0.3.0-rc.5 and 0.4.0-rc.1
// alike. DSH_INSTALL_DIR anchors the host components (as in runtime-compat.mjs).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { createSelectionProjection } from '../selection.js'
import { SELECTION, currentMode, nextChoices, speedRoute } from '../policy.js'
import { registerSpeedCommands } from '../speed-host.js'

const install = process.env.DSH_INSTALL_DIR
assert.ok(install, 'speed-host.mjs requires DSH_INSTALL_DIR pointing at the installed @deepseek-ai/dsh directory')
const host = createRequire(join(install, 'package.json'))
const cliVersion = JSON.parse(readFileSync(join(install, 'package.json'), 'utf8')).version

const { Context } = host('@deepseek-ai/cordis')
const { SessionId, buildSessionHeader, checkSessionLog } = host('@deepseek-ai/dsh-session')
const { SessionDataService, ArraySessionData } = host('@deepseek-ai/dsh-session-data')
const { SessionStore } = host('@deepseek-ai/dsh-session-store')
const { SessionProjectionRegistry } = host('@deepseek-ai/dsh-session-projection')
const { CommandRuntime } = host('@deepseek-ai/dsh-commands')
// The projection unit folds host session events with the host's own zod,
// resolved through dsh-session-projection's manifest so any install layout works.
const z = createRequire(host.resolve('@deepseek-ai/dsh-session-projection'))('zod').z

console.log(`DSH components: dsh ${cliVersion}, node ${process.versions.node}, electron ${process.versions.electron ?? 'n/a'}`)

const ctx = new Context()
try {
  new SessionDataService(ctx)
  new SessionProjectionRegistry(ctx)
  new SessionStore(ctx)
  new CommandRuntime(ctx)
  assert.ok(ctx.sessionData && ctx.sessionProjections && ctx.sessions && ctx.commands, 'all four host services must mount on one bare Context')
  assert.equal(typeof ctx.logger?.warn, 'function', 'ctx.logger.warn must exist for the duplicate-registration warning path')

  // Detached sessions cannot append in current DSH: every session must be
  // prepared, entered, and announced through the real store. A store-entered
  // session can later be left (detach) and reopened over the same data.
  const makeSession = id => {
    const header = buildSessionHeader(SessionId(id), {})
    const data = new ArraySessionData(checkSessionLog(header.id, header, undefined, undefined, 'snapshot'), ctx.sessionData)
    const session = ctx.sessions.prepare(data, { mode: 'create' })
    const leave = ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    return { session, data, leave }
  }

  // ---- Part 1: the dynamic unknown projection key through the real service.
  const projection = createSelectionProjection(z)
  assert.equal(projection.key, SELECTION)
  assert.equal(projection.stateVersion, 1)
  const handle = await ctx.sessionProjections.register(projection)

  const { session: projSession, data: projData, leave: leaveProj } = makeSession('speed-host-proj')
  const viewOf = target => ctx.sessionProjections.snapshot(target, [SELECTION]).values[SELECTION]

  // Before any event the view is the neutral baseline.
  assert.deepEqual(viewOf(projSession), { epoch: 0, provider: null, model: null, explicit: false })
  assert.deepEqual(handle.stateOf(projSession), viewOf(projSession))

  // A request establishes the session default before any recorded selection:
  // the baseline keeps epoch 0. (Host request/header reasons: initial, resume,
  // change, series — dsh-session RequestHeaderReason.)
  projSession.append('request/header', { header: { config: { provider: 'mock-a', model: 'gpt-a' } }, reason: 'initial' })
  assert.deepEqual(viewOf(projSession), { epoch: 0, provider: 'mock-a', model: 'gpt-a', explicit: false })

  // A -> B advances the epoch past the baseline.
  const seqB = projSession.seq
  projSession.append('model/selection', { provider: 'mock-b', model: 'gpt-b' })
  assert.deepEqual(viewOf(projSession), { epoch: seqB + 1, provider: 'mock-b', model: 'gpt-b', explicit: true })

  // B -> A advances again: the A->B->A round trip yields distinct epochs.
  const seqA = projSession.seq
  projSession.append('model/selection', { provider: 'mock-a', model: 'gpt-a' })
  assert.deepEqual(viewOf(projSession), { epoch: seqA + 1, provider: 'mock-a', model: 'gpt-a', explicit: true })

  // Re-selecting the same model (an effort change) keeps the epoch.
  projSession.append('model/selection', { provider: 'mock-a', model: 'gpt-a' })
  assert.deepEqual(viewOf(projSession), { epoch: seqA + 1, provider: 'mock-a', model: 'gpt-a', explicit: true })

  // After an explicit selection a retried older-step request cannot move it
  // back: its header differs from the previous one, so the reason is 'change'.
  projSession.append('request/header', { header: { config: { provider: 'mock-z', model: 'gpt-z' } }, reason: 'change' })
  assert.deepEqual(viewOf(projSession), { epoch: seqA + 1, provider: 'mock-a', model: 'gpt-a', explicit: true })

  // Unrelated events leave the selection alone.
  projSession.append('todo/write', { todos: [] })
  assert.deepEqual(viewOf(projSession), { epoch: seqA + 1, provider: 'mock-a', model: 'gpt-a', explicit: true })

  // Reopening the same log keeps the selection: no baseline reset, and the
  // epoch continues from the log end (restore prepends its own seed marker).
  leaveProj()
  const reopened = ctx.sessions.prepare(projData, { mode: 'restore' })
  ctx.sessions.enter(reopened)
  ctx.sessions.announce(reopened)
  assert.deepEqual(viewOf(reopened), { epoch: seqA + 1, provider: 'mock-a', model: 'gpt-a', explicit: true })
  assert.deepEqual(handle.stateOf(reopened), viewOf(reopened))
  const seqC = reopened.seq
  reopened.append('model/selection', { provider: 'mock-c', model: 'gpt-c' })
  assert.deepEqual(viewOf(reopened), { epoch: seqC + 1, provider: 'mock-c', model: 'gpt-c', explicit: true })
  assert.notEqual(seqC + 1, seqA + 1)
  console.log('PASS projection: reopening the log keeps the selection and the epoch continues')

  // The registry validates the wire view against the host zod schema on every
  // read; the unknown key is served healthy with its exact four-field shape.
  const snapshot = ctx.sessionProjections.snapshot(reopened, [SELECTION])
  assert.equal(typeof snapshot.asOfSeq, 'number')
  if (snapshot.meta?.[SELECTION]) {
    assert.equal(snapshot.meta[SELECTION].registered, true)
    assert.equal(snapshot.meta[SELECTION].error, false)
  }
  assert.deepEqual(Object.keys(viewOf(reopened)).sort(), ['epoch', 'explicit', 'model', 'provider'])
  console.log('PASS projection: dynamic unknown key served through the real SessionProjectionRegistry')

  // ---- Part 2: real command discovery and execution over the real registry.
  const { session: commandSession } = makeSession('speed-host-cmd')
  const commandAgent = { id: 'speed-host-cmd', session: commandSession }
  const seen = []
  const peerSeen = []
  const change = async (invocation, tier) => {
    assert.ok(invocation.agent === commandAgent, 'handler must receive the exact agent')
    assert.equal(typeof invocation.rawInput, 'string')
    assert.ok(invocation.signal instanceof AbortSignal)
    assert.ok(tier === 'fast' || tier === 'ultrafast')
    seen.push({ tier, rawInput: invocation.rawInput })
    return { kind: 'success', text: tier === 'fast' ? 'Speed: Fast.' : 'Speed: UltraFast.' }
  }
  registerSpeedCommands(ctx, change)

  // Discovery: exactly the two speed commands, descriptors only.
  const descriptors = ctx.commands.list(commandAgent)
  assert.deepEqual(descriptors.map(descriptor => descriptor.name), ['fast', 'ultrafast'])
  for (const descriptor of descriptors) {
    assert.deepEqual(Object.keys(descriptor).sort(), ['description', 'name'])
    assert.ok(descriptor.description.length > 0)
  }
  const definition = ctx.commands.find(commandAgent, 'fast')
  assert.equal(definition.recordInput, false)
  assert.equal(typeof definition.handler, 'function')

  // Execution without arguments.
  const run = await ctx.commands.execute(commandAgent, '/fast', [], AbortSignal.timeout(5000))
  assert.equal(run.result.kind, 'success', String(run.result.text))
  assert.equal(run.result.text, 'Speed: Fast.')
  assert.equal(typeof run.commandId, 'string')
  assert.ok(run.commandId.startsWith('cmd-'))
  assert.deepEqual(seen.at(-1), { tier: 'fast', rawInput: '' })

  // Free-form input passes through verbatim, including separator whitespace.
  const runAgain = await ctx.commands.execute(commandAgent, '/ultrafast now', [], AbortSignal.timeout(5000))
  assert.equal(runAgain.result.kind, 'success', String(runAgain.result.text))
  assert.deepEqual(seen.at(-1), { tier: 'ultrafast', rawInput: ' now' })
  assert.notEqual(runAgain.commandId, run.commandId)

  // Lifecycle records: recordInput:false omits args; done pairs the run id.
  const [recorded, done] = commandSession.snapshotEvents().slice(-2)
  assert.equal(recorded.type, 'command/run')
  assert.equal(recorded.data.name, 'ultrafast')
  assert.equal('args' in recorded.data, false)
  assert.deepEqual(recorded.data.source, { kind: 'user' })
  assert.equal(done.type, 'command/done')
  assert.equal(done.data.kind, 'success')
  assert.equal(done.data.text, 'Speed: UltraFast.')
  assert.equal(done.data.commandId, runAgain.commandId)
  assert.equal(recorded.data.commandId, runAgain.commandId)

  // Command execution never moves the selection projection.
  assert.deepEqual(viewOf(reopened), { epoch: seqC + 1, provider: 'mock-c', model: 'gpt-c', explicit: true })

  // Unknown names and non-command lines log nothing.
  const quiet = commandSession.seq
  assert.equal(await ctx.commands.execute(commandAgent, 'hello', [], AbortSignal.timeout(5000)), undefined)
  assert.equal(await ctx.commands.execute(commandAgent, '/standard', [], AbortSignal.timeout(5000)), undefined)
  assert.equal(commandSession.seq, quiet)
  console.log('PASS commands: real discovery (list/find) and execute over the real CommandRuntime')

  // A peer re-registering the same names keeps the first registration usable.
  registerSpeedCommands(ctx, async () => {
    peerSeen.push(1)
    return { kind: 'success', text: 'peer' }
  })
  assert.deepEqual(ctx.commands.list(commandAgent).map(descriptor => descriptor.name), ['fast', 'ultrafast'])
  const runPeer = await ctx.commands.execute(commandAgent, '/fast', [], AbortSignal.timeout(5000))
  assert.equal(runPeer.result.text, 'Speed: Fast.')
  assert.equal(peerSeen.length, 0)
  assert.deepEqual(seen.at(-1), { tier: 'fast', rawInput: '' })
  console.log('PASS commands: duplicate registration tolerates the real already-registered error')

  // ---- Part 3: the epoch flows from the real projection view into policy.
  const route = { provider: 'mock-c', model: 'gpt-c', baseURL: 'https://api.openai.com/v1',
    tiers: { fast: 'fast', ultrafast: 'ultrafast' } }
  const finalView = viewOf(reopened)
  const epochRoute = speedRoute(route, finalView)
  assert.deepEqual(epochRoute, { ...route, epoch: finalView.epoch })
  // A selection of another model never stamps the route.
  assert.equal(speedRoute(route, { epoch: 99, provider: 'mock-b', model: 'gpt-b', explicit: true }), undefined)
  // The request/header baseline (model null) still stamps epoch 0.
  assert.deepEqual(speedRoute(route, { epoch: 0, provider: null, model: null, explicit: false }), { ...route, epoch: 0 })

  const sessionId = commandAgent.id
  const choices = nextChoices([], epochRoute, sessionId, 'fast')
  assert.deepEqual(choices, [{ sessionId, provider: route.provider, model: route.model, baseURL: route.baseURL,
    mode: 'fast', tier: 'fast', epoch: epochRoute.epoch }])
  assert.equal(currentMode(choices, epochRoute, sessionId), 'fast')

  // After a model change (new epoch) the stale choice no longer applies,
  // and a different model on a fresh epoch behaves the same.
  const changed = speedRoute(route, { epoch: finalView.epoch + 1, provider: 'mock-c', model: 'gpt-c', explicit: true })
  assert.equal(currentMode(choices, changed, sessionId), 'standard')
  const away = speedRoute(route, { epoch: finalView.epoch + 2, provider: 'mock-a', model: 'gpt-a', explicit: true })
  assert.equal(currentMode(choices, away, sessionId), 'standard')

  // nextChoices replaces every row of the session (not just the same target)
  // and stamps the route epoch; rows of other sessions survive.
  const mixed = [
    { sessionId, provider: 'other', model: 'gpt-o', baseURL: 'https://relay.invalid/v1', mode: 'ultrafast', tier: 'ultrafast', epoch: 1 },
    { sessionId: 'other-session', provider: route.provider, model: route.model, baseURL: route.baseURL, mode: 'fast', tier: 'fast', epoch: 2 },
  ]
  const replaced = nextChoices(mixed, epochRoute, sessionId, 'ultrafast')
  assert.equal(replaced.length, 2)
  assert.equal(replaced[0].sessionId, 'other-session')
  assert.deepEqual(replaced[1], { sessionId, provider: route.provider, model: route.model, baseURL: route.baseURL,
    mode: 'ultrafast', tier: 'ultrafast', epoch: epochRoute.epoch })
  // A route without an epoch (a pre-projection caller) omits the field.
  assert.equal('epoch' in nextChoices([], route, sessionId, 'fast')[0], false)
  // Standard removes the session's rows.
  assert.deepEqual(nextChoices(replaced, epochRoute, sessionId, 'standard'), [replaced[0]])
  console.log('PASS policy: epoch flows from the real projection view into route, choices, and currentMode')

  // ---- Part 4: disposal removes the dynamic key from the live service.
  await handle.dispose()
  assert.equal(ctx.sessionProjections.snapshot(reopened, [SELECTION]).values[SELECTION], undefined)
  console.log('PASS lifecycle: dispose removes the dynamic key from service snapshots')

  console.log(`PASS DSH ${cliVersion}: real SessionProjection + CommandRuntime integration`)
} finally {
  await ctx.fiber.dispose()
}
