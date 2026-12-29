// Run against published DSH components (Node for CLI, Electron-as-Node for ASAR).
// No model request, profile read/write, or server startup.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'

const install = process.env.DSH_INSTALL_DIR
assert.ok(install, 'Set DSH_INSTALL_DIR to the installed @deepseek-ai/dsh directory')
const cliManifest = JSON.parse(readFileSync(join(install, 'package.json'), 'utf8'))
const require = createRequire(join(install, 'package.json'))
const { evaluatePluginCompatibility, getDshRuntimeVersion } = require('@deepseek-ai/dsh-app-boot')
const root = process.argv[2] ? pathToFileURL(resolve(process.argv[2]) + '/') : new URL('../', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
const current = getDshRuntimeVersion()
assert.equal(current, cliManifest.version)
if (process.env.DSH_VERSION) assert.equal(current, process.env.DSH_VERSION)
assert.equal(manifest.engines.dsh, '>=0.3.0-0 <0.5.0-0')
for (const version of [current, '0.3.0-0', '0.3.0', '0.3.1-alpha.1', '0.4.0', '0.4.1-alpha.1', '0.4.99']) {
  assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, `DSH must admit ${version}`)
}
for (const version of ['0.2.99', '0.5.0-0', '0.5.0-alpha.1', '0.5.0', '0.5.1-rc.1', '1.0.0']) {
  assert.equal(evaluatePluginCompatibility(manifest, {}, version)?.requirements['engines.dsh'], manifest.engines.dsh,
    `DSH must refuse ${version}`)
}

if (!process.resourcesPath) {
  // Simulate a linked bundle imported by the real standalone CLI entry, with
  // no shell-tool metadata provided by DSH and no Electron resources.
  delete process.env.DSH_INSTALL_DIR
  process.argv[1] = join(install, cliManifest.bin.dsh)
}
const { Config } = await import(new URL('index.js', root))
const initial = Config({})
assert.deepEqual(initial.choices.get(), [])
assert.deepEqual(initial.routes.get(), [])
let loaded
runInNewContext(readFileSync(new URL('client.js', root), 'utf8'), {
  window: { __ModuleLoader__: { load(entry) { loaded = entry } } },
})
const cordis = require('@deepseek-ai/cordis')
const client = loaded.factory(id => {
  if (id === '@deepseek-ai/cordis') return cordis
  if (id === 'react' || id === 'react-dom') return {} // The module is loaded, not rendered.
  throw new Error(`Unexpected client dependency ${id}`)
})
const association = current.startsWith('0.4.') ? ':' : '.'
for (const key of [`remote${association}settings`, `remote${association}llm`]) assert.ok(client.inject.includes(key), key)
const { Context } = cordis
const { SettingsForms, SettingsConflictError } = require('@deepseek-ai/dsh-settings')
const { SettingsController } = require('@deepseek-ai/dsh-api-settings-controller')
assert.equal(typeof SettingsForms.prototype.configure, 'function')
const ctx = new Context()
let revision = 1
const conflict = new SettingsConflictError('responses-fast', 1, 2)
assert.equal(conflict.code, 'SETTINGS_CONFLICT')
ctx.provide('settings')
ctx.set('settings', {
  describe: () => [{ ns: 'responses-fast', revision, value: { routes: [], choices: [] } }],
  async mutate(_ns, _operations, expectedRevision) {
    if (expectedRevision !== revision) throw conflict
    ++revision
  },
})
try {
  const settings = new SettingsController(ctx)
  const operations = [{ op: 'set', path: ['choices'], value: [] }]
  const receipt = await settings.mutate('responses-fast', operations, 1)
  assert.equal(receipt.ns, 'responses-fast')
  assert.equal(receipt.revision, 2)
  assert.deepEqual(receipt.value, { routes: [], choices: [] })
  await assert.rejects(settings.mutate('responses-fast', operations, 1), { code: 'settings/conflict' })
} finally { await ctx.fiber.dispose() }
console.log(`PASS DSH ${current} / ${manifest.version}: official version matcher, ${process.resourcesPath ? 'desktop' : 'linked CLI'} Host import, Client service keys and settings write contract`)
