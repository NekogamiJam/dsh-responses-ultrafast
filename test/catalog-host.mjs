// Exercise the bundle's actual Cordis registration and resource with a fake
// upstream. Never access a profile or make any external request.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOG_PATH, OFFICIAL_URL } from '../official-snapshot.js'
import { CHILD_DEFAULT_PATH } from '../policy.js'

const require = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const { Context } = require('@deepseek-ai/cordis')
const { apply, Config, inject } = await import('../index.js')
const dir = await mkdtemp(fileURLToPath(new URL('.runtime-host-', import.meta.url)))
const ctx = new Context()
let resource, childResource, ended = false
const saved = globalThis.fetch
const upstream = globalThis.fetch = async url => {
  assert.equal(url, OFFICIAL_URL)
  return new Response(['# API pricing', '### Fast pricing data', '| Model | In |', '| --- | --- |',
    '| gpt-new | $1 |', '### Ultrafast pricing data', '| Model | In |', '| --- | --- |', '| gpt-new | $2 |'].join('\n'),
    { headers: { 'Content-Type': 'text/markdown' } })
}
for (const [key, value] of Object.entries({
  settings: { describe: () => [], configure: () => () => {} }, llm: { listConfigurableProviders: () => [] },
  agents: { get: () => undefined }, sessionProjections: { register: async () => ({}) },
  dshHomePath: () => dir, webServer: { register(spec) {
    assert.equal(spec.kind, 'exact')
    if (spec.path === CHILD_DEFAULT_PATH) {
      assert.equal(spec.auth, 'required')
      childResource = spec.resource
      return () => { childResource = undefined }
    }
    assert.equal(spec.path, CATALOG_PATH)
    resource = spec.resource
    return () => { ended = true }
  } },
})) { ctx.provide(key); ctx.set(key, value) }
try {
  ctx.plugin({ name: 'offline-catalog-test', inject, apply: child => apply(child, Config({})) })
  for (let attempt = 0; attempt < 100 && !resource; attempt++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(typeof resource, 'function')
  assert.equal(typeof childResource, 'function')
  const lookup = new Request(`https://test.invalid${CHILD_DEFAULT_PATH}?sessionId=missing`)
  assert.equal((await childResource(lookup)).status, 403)
  assert.equal((await childResource(lookup, { principal: { kind: 'guest' } })).status, 403)
  const child = await childResource(lookup, { principal: { kind: 'owner' }, signal: new AbortController().signal })
  assert.equal(child.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await child.json(), { choice: null })
  let snapshot
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await resource(new Request(`https://test.invalid${CATALOG_PATH}`))
    assert.equal(result.headers.get('cache-control'), 'no-store')
    snapshot = await result.json()
    if (!snapshot.refreshing) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(snapshot.source, 'live')
  assert.deepEqual(snapshot.fast, ['gpt-new'])
  assert.deepEqual(snapshot.ultrafast, ['gpt-new'])
  console.log('PASS: Cordis mounts the public-catalog resource, refreshes, and exposes the fresh catalog without provider data')
} finally {
  await ctx.fiber.dispose()
  const restored = globalThis.fetch === upstream
  globalThis.fetch = saved
  await rm(dir, { recursive: true, force: true })
  if (resource) assert.equal(ended, true)
  assert.equal(restored, true)
}
