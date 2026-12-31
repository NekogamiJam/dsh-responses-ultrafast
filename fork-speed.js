import { BOUND, sameModel, sameTarget, speedChoice, speedRoute } from './policy.js'

export function installForkSpeed(ctx, { resolve, selection, parentChoice }) {
  const fresh = new WeakSet()
  const inherited = new Map()

  // `subagent/start` is synchronous after the child becomes resident and
  // before its first task is submitted. Cold resumes emit it too, so only
  // a new Agent with a startup announcement can capture a parent's choice.
  ctx.on('agent/created', ({ agent, source }) => {
    if (source !== 'startup' || agent.session.header.origin !== 'subagent') return
    inherited.delete(agent.id)
    fresh.add(agent)
  }, { global: true })
  ctx.on('subagent/start', run => {
    if (!run.local) return
    const child = ctx.agents.get(run.id)
    if (!child || !fresh.delete(child)) return
    const backend = ctx.subagents.getProvider(run.provider)
    const header = child.session.header
    if (!backend?.inheritsParentContext || !backend.continuable || header.parentSession !== run.parentSessionId) return
    const parent = ctx.agents.get(run.parentSessionId)
    const selected = child.model.current()
    if (!parent || !sameModel(parent.model.current(), selected)) return
    const route = resolve(selected)
    const target = speedRoute(route, selection(child))
    const from = speedRoute(route, selection(parent))
    if (!target || !from) return
    const choice = parentChoice(parent, from)
    if (!choice || choice.mode === 'standard' || target.tiers[choice.mode] !== choice.tier) return
    inherited.set(child.id, { choice: speedChoice(target, child.id, choice.mode),
      createdAt: header.createdAt, parent: header.parentSession })
    if (inherited.size > BOUND) inherited.delete(inherited.keys().next().value)
  }, { global: true })
  ctx.effect(() => () => inherited.clear(), 'Own fork speed defaults')

  return {
    // The owner's browser can view a completed child before it is resident
    // again. The Client still matches this snapshot against its route/epoch.
    retained: id => inherited.get(id)?.choice,
    baseline(agent, route) {
      const row = inherited.get(agent.id)
      if (!row) return
      const header = agent.session.header
      const { choice } = row
      if (header.origin === 'subagent' && row.createdAt === header.createdAt && row.parent === header.parentSession &&
          sameTarget(choice, route) && choice.epoch === route.epoch && route.tiers[choice.mode] === choice.tier) return choice
    },
  }
}
