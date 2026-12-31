import { AsyncLocalStorage } from 'node:async_hooks'
import { MODES, NS, sameModel, sameTarget, speedChoice, speedRoute } from './policy.js'

const NAME = 'subagent'

function registration(tools, agent) {
  // DSH 0.3 PTC only exposes run_code through get(); its scoped registration
  // lookup was named registered before DSH 0.4 made it public.
  const lookup = tools.getRegistration ?? tools.registered ?? tools.get
  return lookup?.call(tools, NAME, agent)
}

function canWrap(tool) {
  const fields = tool?.parameters?.properties
  // Only extend the DSH delegation shape and never replace someone else's
  // speed field, or grant model selection where it was not already exposed.
  return tool?.name === NAME && typeof tool.execute === 'function' &&
    tool.guidance?.section === 'tool:subagent' && fields?.provider?.type === 'string' &&
    fields.model?.type === 'string' && !Object.hasOwn(fields, 'speed')
}

function nativeArgs(args) {
  if (!args || !Object.hasOwn(args, 'speed')) return args
  const { speed: _speed, ...rest } = args
  return Object.freeze(rest)
}

export function installDelegateSpeed(ctx, { enabled, resolve, selection }) {
  const activation = new AsyncLocalStorage()
  const wrappers = new Map()
  const choices = new Map()
  let closed = false, queued = false, writing = false

  const supportsSpawn = () => {
    const spawn = ctx.subagents.getProvider('spawn')
    return spawn?.continuable === true && spawn.capabilities.agentOptions && !spawn.inheritsParentContext
  }

  function write(action) {
    const previous = writing
    writing = true
    try { return action() } finally { writing = previous }
  }

  function detach(entry) {
    const dispose = entry.dispose
    entry.dispose = undefined
    if (dispose) write(dispose)
  }

  function attach(entry) {
    entry.dispose = write(() => entry.agent.ctx.tools.register(entry.definition))
  }

  function warn(error) { ctx.logger.warn('Could not update subagent speed registration: %s', error) }

  function makeEntry(agent, original) {
    const entry = { agent, original, dispose: undefined, definition: undefined }
    const callback = name => original[name] && ((args, ...rest) => original[name](nativeArgs(args), ...rest))
    entry.definition = {
      ...original,
      origin: original,
      parameters: { ...original.parameters, properties: { ...original.parameters.properties,
        speed: { type: 'string', enum: ['', ...MODES],
          description: 'Speed for this local subagent. Requires an explicit provider and model. Omit or use an empty string for normal delegation. Fast or UltraFast may cost more.' },
      } },
      output: { ...original.output,
        render: (args, value) => original.output.render(nativeArgs(args), value),
        ...(original.output.presentationMeta && { presentationMeta: (args, value) => original.output.presentationMeta(nativeArgs(args), value) }),
      },
      ...(original.isConcurrencySafe && { isConcurrencySafe: callback('isConcurrencySafe') }),
      ...(original.presentCall && { presentCall: callback('presentCall') }),
      ...(original.presentResult && { presentResult: callback('presentResult') }),
      ...(original.resolveHost && { resolveHost: callback('resolveHost') }),
      async execute(args, exec) {
        if (exec.agent !== agent || ctx.agents.get(agent.id) !== agent || wrappers.get(agent) !== entry || !entry.dispose) {
          throw new Error('The original subagent tool is no longer available to this agent.')
        }
        // A scoped registration takes precedence over inherited restrictions.
        // Re-probe without our own entry: even changes inside included tool
        // registries (which may not emit tools/change) cannot grant authority.
        detach(entry)
        if (registration(agent.ctx.tools, agent) !== original) {
          schedule()
          throw new Error('The original subagent tool is no longer available to this agent.')
        }
        if (enabled() && supportsSpawn()) attach(entry)
        const clean = nativeArgs(args)
        const mode = args && Object.hasOwn(args, 'speed') ? args.speed : ''
        if (mode === '') return original.execute(clean, exec)
        if (!enabled() || !supportsSpawn()) throw new Error('Subagent speed selection is disabled or unavailable.')
        if (!MODES.includes(mode)) throw new Error('subagent speed must be standard, fast, ultrafast, or an empty string.')
        if (typeof clean.provider !== 'string' || !clean.provider || typeof clean.model !== 'string' || !clean.model) {
          throw new Error('subagent speed requires an explicit provider and model.')
        }
        if (mode === 'standard') return original.execute(clean, exec)
        const route = resolve(clean)
        if (!route?.tiers[mode]) throw new Error('The selected subagent route does not offer this speed.')
        exec.signal.throwIfAborted()
        const intent = { agent, route, mode, tier: route.tiers[mode], open: true, child: undefined }
        try {
          // The original body still enforces model authorization, presets,
          // depth and admission. The normal registry already ran tool policy.
          const result = await activation.run(intent, () => original.execute(clean, exec))
          if (!intent.child) ctx.logger.warn('subagent started without a matching local speed binding')
          return result
        } catch (error) {
          if (intent.child && choices.get(intent.child.id)?.intent === intent) choices.delete(intent.child.id)
          throw error
        } finally { intent.open = false }
      },
    }
    return entry
  }

  function refresh() {
    queued = false
    if (closed) return
    const previous = new Map(wrappers)
    wrappers.clear()
    for (const entry of previous.values()) {
      try { detach(entry) } catch (error) { warn(error) }
    }
    if (!enabled() || !supportsSpawn()) { choices.clear(); return }
    for (const agent of ctx.agents.list()) {
      try {
        const original = registration(agent.ctx.tools, agent)
        if (!canWrap(original)) continue
        const prior = previous.get(agent)
        const entry = prior?.original === original ? prior : makeEntry(agent, original)
        attach(entry)
        wrappers.set(agent, entry)
      } catch (error) { warn(error) }
    }
  }

  function schedule() {
    if (closed || queued || writing || (!enabled() && !wrappers.size && !choices.size)) return
    queued = true
    queueMicrotask(refresh)
  }

  ctx.on('tools/change', schedule)
  ctx.on('agent/created', schedule, { global: true })
  ctx.on('settings/document-updated', ns => { if (ns === NS) schedule() }, { global: true })
  ctx.on('subagent/provider-added', schedule, { global: true })
  ctx.on('subagent/provider-removed', schedule, { global: true })
  ctx.on('subagent/start', run => {
    const intent = activation.getStore()
    if (!enabled() || !intent?.open || intent.child || !run.local || run.provider !== 'spawn' || run.parentSessionId !== intent.agent.id) return
    const child = ctx.agents.get(run.id)
    if (child?.session.header.origin !== 'subagent' || !sameModel(child.model.current(), intent.route)) return
    const target = speedRoute(intent.route, selection(child))
    if (!target) return
    intent.child = child
    choices.set(run.id, { intent, child, target, runId: run.runId })
  }, { global: true })
  ctx.on('subagent/end', run => {
    if (choices.get(run.id)?.runId === run.runId) choices.delete(run.id)
  }, { global: true })
  ctx.on('agent/disposed', ({ agent }) => {
    const entry = wrappers.get(agent)
    wrappers.delete(agent)
    if (entry) {
      try { detach(entry) } catch (error) { warn(error) }
    }
    if (choices.get(agent.id)?.child === agent) choices.delete(agent.id)
  }, { global: true })
  ctx.effect(() => {
    schedule()
    return () => {
      closed = true
      choices.clear()
      for (const entry of wrappers.values()) {
        try { detach(entry) } catch (error) { warn(error) }
      }
      wrappers.clear()
      activation.disable()
    }
  }, 'Own the scoped subagent speed registrations')

  function baseline(agent, current) {
    const choice = enabled() && choices.get(agent.id)
    if (agent !== choice?.child) return
    const { mode, tier } = choice.intent
    if (current && sameTarget(choice.target, current) && current.epoch === choice.target.epoch && current.tiers[mode] === tier) {
      return speedChoice(current, agent.id, mode)
    }
    choices.delete(agent.id)
  }

  return {
    baseline,
    select(options) {
      const agent = ctx.agents.get(options.sessionId)
      if (!sameModel(agent?.model.current(), options)) return
      const choice = baseline(agent, speedRoute(resolve(options), selection(agent)))
      if (choice) return { baseURL: choice.baseURL, tier: choice.tier }
    },
  }
}
