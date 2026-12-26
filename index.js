import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { NS, currentMode, resolveRoute } from './policy.js'
import { bundledCatalog, CATALOG_PATH } from './official-snapshot.js'
import { createOfficialCatalog } from './official-catalog.js'
import { installTransport } from './transport.js'

// Use the host’s Schemastery instance so Config and volatile refs are native
// to its Cordis runtime. Linked bundles are often outside the CLI node_modules.
function hostSchema() {
  const packageId = '@deepseek-ai/schemastery'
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
    return from(file)
  }
  throw new Error(`Unable to resolve ${packageId} from the DSH installation`, { cause: missing })
}
const z = hostSchema()
export const name = NS
export const inject = ['settings', 'llm']

const target = () => ({ provider: z.string().required(), model: z.string().required(), baseURL: z.string().required() })
export const Config = z.object({
  routes: z.array(z.object({ ...target(), fast: z.string(), ultrafast: z.string(), disabled: z.boolean() })).default([]).volatile(),
  choices: z.array(z.object({ ...target(), sessionId: z.string().required(), mode: z.union(['fast', 'ultrafast']).required(), tier: z.string().required() })).default([]).volatile(),
})

export function apply(ctx, config) {
  if (typeof ctx.settings.configure === 'function') {
    ctx.effect(() => ctx.settings.configure({ auto: false }, ctx.fiber), 'Use the bundle’s own settings page')
  }
  const homePath = ctx.get('dshHomePath')
  const home = process.env.DSH_HOME
  const directory = typeof homePath === 'function' ? homePath('cache', 'dsh-responses-ultrafast') :
    join(home && isAbsolute(home) ? home : join(homedir(), '.dsh'), 'cache', 'dsh-responses-ultrafast')
  let catalog = () => bundledCatalog
  ctx.inject(['webServer'], scope => {
    scope.effect(() => {
      const official = createOfficialCatalog({ directory })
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
  installTransport(ctx, options => {
    const choices = config.choices.get()
    if (!choices.some(x => x.sessionId === options.sessionId && x.provider === options.provider && x.model === options.model)) return
    const views = ctx.settings.describe({ redactSecrets: true })
    const route = resolveRoute(options, ctx.llm.listConfigurableProviders(), views, config.routes.get(), catalog())
    if (!route) return
    const mode = currentMode(choices, route, options.sessionId)
    if (mode !== 'standard') return { baseURL: route.baseURL, tier: route.tiers[mode] }
  })
}
