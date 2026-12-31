import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { CHILD_DEFAULT_PATH, MODES, NS, effectiveChoice, resolveRoute, sameModel, speedRoute } from './policy.js'
import { bundledCatalog, CATALOG_PATH } from './official-snapshot.js'
import { createOfficialCatalog } from './official-catalog.js'
import { createSelectionProjection } from './selection.js'
import { registerSpeedCommands, speedCommand } from './speed-host.js'
import { installTransport } from './transport.js'
import { installDelegateSpeed } from './delegate-speed.js'
import { installForkSpeed } from './fork-speed.js'

// Use the host’s Schemastery instance so Config and volatile refs are native
// to its Cordis runtime. Linked bundles are often outside the CLI node_modules.
function hostPackage(packageId, dependency) {
  let entry
  if (process.argv[1]) {
    try { entry = realpathSync(process.argv[1]) } catch { /* An embedded launcher may not have a script path. */ }
  }
  const anchors = [
    process.env.DSH_INSTALL_DIR && resolve(process.env.DSH_INSTALL_DIR, 'package.json'),
    process.resourcesPath && join(process.resourcesPath, 'app.asar', 'dsh', 'package.json'),
    entry ?? (process.argv[1] && resolve(process.argv[1])),
    import.meta.url,
  ]
  let missing
  for (const anchor of anchors) {
    if (!anchor) continue
    const from = createRequire(anchor)
    let file
    try { file = from.resolve(packageId) } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND') throw error
      missing = error
      continue
    }
    return dependency ? createRequire(file)(dependency) : from(file)
  }
  throw new Error(`Unable to resolve ${packageId} from the DSH installation`, { cause: missing })
}
const z = hostPackage('@deepseek-ai/schemastery')
export const name = NS
export const inject = ['settings', 'llm', 'agents', 'sessionProjections']

const target = () => ({ provider: z.string().required(), model: z.string().required(), baseURL: z.string().required() })
export const Config = z.object({
  delegateSpeed: z.boolean().default(false).volatile(),
  routes: z.array(z.object({ ...target(), fast: z.string(), ultrafast: z.string(), disabled: z.boolean() })).default([]).volatile(),
  choices: z.array(z.object({ ...target(), sessionId: z.string().required(), mode: z.union(MODES).required(),
    tier: z.string().required(), epoch: z.number() })).default([]).volatile(),
})

export async function apply(ctx, config) {
  const modelSelection = await ctx.sessionProjections.register(
    createSelectionProjection(hostPackage('@deepseek-ai/dsh-session-projection', 'zod').z))
  ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber), 'Use the bundle’s own settings page')
  let delegates, forks
  let catalog = () => bundledCatalog
  const selection = agent => modelSelection.stateOf(agent.session)
  const routeFor = (selected, views = ctx.settings.describe({ redactSecrets: true })) =>
    resolveRoute(selected, ctx.llm.listConfigurableProviders(), views, config.routes.get(), catalog())
  const childBaseline = (agent, route) => forks?.baseline(agent, route) ?? delegates?.baseline(agent, route)
  const choiceFor = (agent, route, choices = config.choices.get()) =>
    effectiveChoice(choices, route, agent.id, agent.session.header.origin === 'subagent' ? childBaseline(agent, route) : undefined)

  ctx.inject(['webServer'], scope => {
    scope.effect(() => scope.webServer.register({ kind: 'exact', path: CHILD_DEFAULT_PATH, auth: 'required', resource(request, peer) {
      if (peer?.principal.kind !== 'owner' || peer.signal.aborted) return new Response(null, { status: 403,
        headers: { 'Cache-Control': 'no-store' } })
      const id = new URL(request.url).searchParams.get('sessionId')
      const validId = id && id.length <= 256
      const agent = validId ? ctx.agents.get(id) : undefined
      const selected = agent?.session.header.origin === 'subagent' ? agent.model.current() : undefined
      const route = selected && speedRoute(routeFor(selected), selection(agent))
      const choice = route ? childBaseline(agent, route) : !agent && validId ? forks?.retained(id) : undefined
      return Response.json({ choice: choice ?? null }, { headers: {
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      } })
    } }), 'Read the current child’s default speed')
  })
  ctx.inject(['webServer', 'dshHomePath'], scope => {
    scope.effect(() => {
      const official = createOfficialCatalog({ directory: scope.dshHomePath('cache', 'dsh-responses-ultrafast') })
      const dispose = scope.webServer.register({ kind: 'exact', path: CATALOG_PATH, async resource() {
        // Derived public document data only. Same authenticated resource
        // contract on HTTP and desktop; no provider metadata or write methods.
        return Response.json(official.snapshot(), { headers: {
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        } })
      } })
      catalog = official.snapshot
      official.start()
      return async () => { catalog = () => bundledCatalog; dispose(); await official.dispose() }
    }, 'Serve the public official speed catalog')
  })
  const selectionFor = (agent, selected = agent?.model.current()) => {
    if (!agent || agent.session.header.origin === 'subagent' || !selected) return {}
    const views = ctx.settings.describe({ redactSecrets: true })
    const route = routeFor(selected, views)
    return { route: speedRoute(route, selection(agent)),
      revision: views.find(row => row.ns === NS)?.revision, choices: config.choices.get() }
  }
  ctx.inject(['commands'], scope => {
    registerSpeedCommands(scope, speedCommand(ctx.settings, agent => ctx.agents.get(agent.id) === agent ? selectionFor(agent) : {}))
  })
  ctx.inject(['subagents'], scope => {
    const speed = installForkSpeed(scope, { resolve: routeFor, selection, parentChoice: choiceFor })
    forks = speed
    scope.effect(() => () => { if (forks === speed) forks = undefined })
  })
  ctx.inject(['tools', 'subagents'], scope => {
    const speed = installDelegateSpeed(scope, {
      enabled: () => config.delegateSpeed.get(),
      resolve: routeFor,
      selection,
    })
    delegates = speed
    scope.effect(() => () => { if (delegates === speed) delegates = undefined })
  })
  installTransport(ctx, options => {
    const agent = ctx.agents.get(options.sessionId)
    if (!sameModel(agent?.model.current(), options)) return
    const choices = config.choices.get()
    if (agent.session.header.origin !== 'subagent' && !choices.some(row => row.sessionId === options.sessionId && sameModel(row, options))) return
    const route = speedRoute(routeFor(options), selection(agent))
    if (!route) return
    const choice = choiceFor(agent, route, choices)
    if (choice && choice.mode !== 'standard') return { baseURL: route.baseURL, tier: choice.tier }
  })
}
