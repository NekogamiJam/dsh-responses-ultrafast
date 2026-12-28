import { NS, currentMode, nextChoices, revisionConflict, sameSpeedRoute } from './policy.js'

const labels = { standard: 'Standard', fast: 'Fast', ultrafast: 'UltraFast' }
const error = text => ({ kind: 'error', text })

export function registerSpeedCommands(ctx, change) {
  for (const tier of ['fast', 'ultrafast']) {
    try {
      ctx.commands.register({
        name: tier,
        description: `Toggle ${labels[tier]} for the current session and model.`,
        recordInput: false,
        handler: invocation => change(invocation, tier),
      })
    } catch (cause) {
      // A peer's registration wins; the other shortcut and the bolt stay usable.
      if (!(cause instanceof Error) || !cause.message.startsWith(`command "${tier}" is already registered`)) throw cause
      ctx.logger.warn(`Responses speed: /${tier} is already registered; keeping the existing command.`)
    }
  }
}

export function speedCommand(settings, read) {
  return async ({ agent, rawInput, signal }, tier) => {
    if (rawInput.trim()) return error(`Usage: /${tier}`)
    if (agent.session.header.origin === 'subagent') return error('Speed commands are available in ordinary sessions.')
    const label = labels[tier]
    let original, active, next
    for (let attempt = 0; attempt < 2; attempt++) {
      signal.throwIfAborted()
      const { route, choices, revision } = read(agent)
      if (original && !sameSpeedRoute(original, route)) return error('The model or its speed options changed. Try again.')
      if (!route?.tiers[tier]) return error(`${label} is unavailable for the current model and channel.`)
      if (!Number.isSafeInteger(revision)) return error('Speed settings could not be loaded. Try again.')
      const saved = currentMode(choices, route, agent.id)
      if (!original) {
        original = route
        active = saved
        next = active === tier ? 'standard' : tier
      } else if (saved !== active) {
        return error('The selected speed changed. Try again.')
      }
      try {
        await settings.mutate(NS, [{ op: 'set', path: ['choices'], value: nextChoices(choices, route, agent.id, next) }], revision)
      } catch (cause) {
        if (!attempt && revisionConflict(cause?.code)) continue
        return error('Could not save the speed. Try again.')
      }
      if (!sameSpeedRoute(route, read(agent).route)) return error('The model or its speed options changed. Try again.')
      return { kind: 'success', text: `Speed: ${labels[next]}.` }
    }
  }
}
