import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const bundle = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const css = bundle.match(/const css = `([\s\S]*?)`/)?.[1]

// Verify the bundle's registration contract without rendering a client UI.
test('registers only the headless composer overlay and its own bundle configuration', () => {
  let entry
  runInNewContext(bundle, { AbortController, window: { __ModuleLoader__: { load(value) { entry = value } } } })
  assert.equal(entry.id, 'dsh-responses-ultrafast')
  const plugin = entry.factory(name => {
    if (name === 'react') return { createElement() { throw new Error('unexpected render during registration') } }
    if (name === 'react-dom') return { createPortal() { throw new Error('unexpected portal during registration') } }
    if (name === '@deepseek-ai/cordis') return {}
    throw new Error(`Unexpected module dependency: ${name}`)
  })
  const slotNames = []
  plugin.apply({
    remote: {},
    locale: { bind: () => () => '' },
    effect() {},
    slots: {
      inject(name, mount) { slotNames.push(`inject:${name}`); mount() },
      register(spec, view) { slotNames.push(`register:${spec.name}:${spec.id ?? spec.key}`); assert.equal(typeof view, 'function') },
    },
  })
  assert.deepEqual(slotNames, ['inject:plugins.bundle.config', 'register:plugins.bundle.config:dsh-responses-ultrafast',
    'inject:conversation.input.overlay', 'register:conversation.input.overlay:responses-fast'])
})

test('the shipped client coalesces rapid clicks and folds both receipts without waiting for the catalog', { timeout: 2000 }, async () => {
  const catalogRequest = Promise.withResolvers()
  const firstWrite = Promise.withResolvers()
  let entry, store, reads = 0, writes = 0, serverRevision = 7, serverChoices = [], delayedRead
  runInNewContext(bundle, { URL, AbortController, AbortSignal, setTimeout, clearTimeout,
    fetch: () => catalogRequest.promise, window: { __ModuleLoader__: { load(value) { entry = value } } } })
  const plugin = entry.factory(name => {
    if (name === 'react') return { createElement: (_component, props) => props, useSyncExternalStore: (_subscribe, get) => get() }
    if (name === 'react-dom') return {}
    if (name === '@deepseek-ai/cordis') return {}
    throw new Error(`Unexpected module: ${name}`)
  })
  const baseURL = 'https://relay.invalid/v1'
  const provider = 'relay', model = 'gpt-6.2-sol'
  plugin.apply({
    remote: {
      settings: {
        async describe() {
          reads++
          const previous = { revision: serverRevision, choices: serverChoices }
          if (delayedRead) await delayedRead.promise
          return { ok: true, value: { writable: true, namespaces: [
            { ns: 'test', value: { api: 'openai-responses', baseURL } },
            { ns: 'responses-fast', revision: previous.revision, value: { choices: previous.choices, routes: [] } },
          ] } }
        },
        async mutate(ns, [op], revision) {
          writes++
          assert.equal(ns, 'responses-fast')
          assert.equal(revision, serverRevision)
          if (writes === 1) await firstWrite.promise
          assert.equal(op.value[0].epoch, 12)
          assert.equal(op.value[0].tier, writes === 1 ? 'fast' : 'ultrafast')
          ++serverRevision
          serverChoices = op.value
          store.onSetting(ns, serverRevision) // before the Host write receipt resolves
          return { ok: true, value: { ns, revision: serverRevision, value: { choices: op.value, routes: [] } } }
        },
      },
      llm: { async listConfigurableProviders() { return { ok: true, value: [{ provider, settingsNs: 'test', settingsPath: [] }] } } },
    },
    locale: { bind: () => () => '' }, effect() {},
    slots: {
      inject(_name, mount) { mount() },
      register(spec, entry) { if (spec.key === 'dsh-responses-ultrafast') store = entry({ view: 'page' }).store },
    },
  })
  try {
    await store.refresh()
    const pending = store.refreshOfficial()
    const click = { owner: {}, sessionId: 'session', route: { provider, model, baseURL, epoch: 12, tiers: { fast: 'fast', ultrafast: 'ultrafast' } },
      stillCurrent: () => true }
    const done = store.clickSpeed(click)
    assert.equal(store.speed.status(click).preview, 'fast')
    for (const mode of ['ultrafast', 'standard', 'fast', 'ultrafast']) {
      store.clickSpeed(click)
      assert.equal(store.speed.status(click).preview, mode)
    }
    assert.equal(writes, 1)
    assert.equal(store.use().choices.length, 0)
    firstWrite.resolve()
    await done
    assert.equal(store.use().revision, 9)
    assert.equal(store.use().choices[0].tier, 'ultrafast')
    assert.equal(store.speed.status(click).preview, undefined)
    store.onSetting('responses-fast', 9) // echo received after the receipt, too
    assert.equal(reads, 1)
    assert.equal(writes, 2)
    // An external update can arrive during a read taken from the old state.
    delayedRead = Promise.withResolvers()
    const oldRead = store.refresh()
    serverRevision = 10
    serverChoices = []
    store.onSetting('responses-fast', 10)
    delayedRead.resolve()
    delayedRead = null
    await oldRead
    assert.equal(reads, 3, 'one follow-up read must be queued for the newer revision')
    await store.refresh()
    assert.equal(store.use().revision, 10)
    assert.equal(store.use().choices.length, 0)
    catalogRequest.resolve(new Response(null, { status: 503 }))
    await pending
  } finally {
    store.dispose()
    catalogRequest.resolve(new Response(null, { status: 503 }))
  }
})

test('both shipped languages cover client labels with matching placeholders', () => {
  const [en, zh] = ['en', 'zh'].map(lang =>
    JSON.parse(readFileSync(new URL(`../locale/${lang}.json`, import.meta.url), 'utf8')))
  const flatten = copy => Object.fromEntries(Object.entries(copy).flatMap(([group, labels]) =>
    Object.entries(labels).map(([key, value]) => [`${group}.${key}`, value])))
  const english = flatten(en), chinese = flatten(zh)
  assert.deepEqual(Object.keys(english).sort(), Object.keys(chinese).sort())
  const placeholders = value => [...value.matchAll(/\{([\w]+)\}/g)].map(([, key]) => key).sort()
  for (const [key, value] of Object.entries(english)) {
    assert.ok(value && chinese[key], key)
    assert.deepEqual(placeholders(value), placeholders(chinese[key]), key)
  }
  const clientKeys = [...bundle.matchAll(/\bt\('((?:settings|menu)\.[a-zA-Z]+)'/g)]
  for (const [, key] of clientKeys) assert.ok(english[key], key)
  assert.deepEqual(placeholders(english['settings.ruleCount']), ['count'])
})

test('the client has no speed submenu and reserves native checkmark space only on the first row', () => {
  assert.doesNotMatch(bundle, /popoverTarget|data-responses-fast-popover/)
  assert.ok(css)
  assert.deepEqual([...css.matchAll(/([^{}]+)\{[^{}]*padding-inline-end\s*:/g)]
    .map(match => match[1].trim()), [
    '[data-model-menu] > .scrollable:has(> [data-responses-fast-placement="corner"]) > button:first-child[role="menuitemradio"]',
  ])
})

test('inline bolt has no layout height, keeps its hit area, and uses the local text color', () => {
  assert.match(css, /\n\s*\[data-responses-fast-placement="inline"\]\s*\{\s*block-size:0; min-block-size:0;/)
  assert.match(css, /\[data-responses-fast-placement\] > button\s*\{[^}]*width:24px; height:24px;[^}]*color:inherit;/)
  assert.match(css, /\.dsh-claude-effort-head > \[data-responses-fast-placement="inline"\]\s*\{[^}]*color:var\(--dsw-alias-label-secondary, inherit\);/)
  assert.match(bundle, /fill: mode === 'standard' \? 'none' : 'currentColor', stroke: 'currentColor'/)
})

test('continuable child model pickers use the same bolt and scope their inherited speed read', () => {
  assert.doesNotMatch(bundle, /!child\s*&&\s*nativeHasModel/)
  assert.match(bundle, /useChildDefault\(child \? sessionId : null, route, view\?\.connection, childOpenState, childRunning, view\?\.delegateSpeed\)/)
  assert.match(bundle, /CHILD_DEFAULT_PATH\}\?sessionId=\$\{encodeURIComponent\(sessionId\)\}`,[\s\S]*?credentials: 'same-origin', cache: 'no-store', redirect: 'error'/)
  assert.match(bundle, /route\?\.baseURL, route\?\.epoch, connection, openState, delegateSpeed\]\)/)
  assert.match(bundle, /\}, \[request, running\]\)\s*return request && receipt\?\.request === request/)
  assert.match(bundle, /keepStandard: child, fallbackChoice: \(\) => latest\.current\?\.fallbackChoice/)
  assert.match(bundle, /eligible && state\.ready && surface && createPortal\(h\(SpeedControl,.+surface\.target\)/)
})

test('narrow settings use the panel width and keep model card tracks content-sized', () => {
  const settingsCss = bundle.match(/const speedSettingsCss = `([\s\S]*?)`/)?.[1]
  assert.ok(settingsCss)
  assert.match(settingsCss, /\[data-responses-fast-settings\]\s*\{[^}]*container:responses-fast-settings \/ inline-size;/)
  assert.match(settingsCss, /\.row\s*\{\s*display:flex; flex-wrap:wrap;/)
  assert.match(settingsCss, /@container responses-fast-settings \(max-width: 520px\)\s*\{\s*\[data-responses-fast-settings\] \.row\s*\{\s*display:grid; grid-template-columns:minmax\(0, 1fr\);\s*\}/)
  assert.match(settingsCss, /\.row > select\s*\{\s*box-sizing:border-box; width:100%; min-width:0;/)
  assert.match(settingsCss, /\.chip\s*\{\s*white-space:normal; overflow-wrap:anywhere;/)
})

test('the plugin-page subagent switch saves with revision checks and is off for legacy settings', async () => {
  let entry, store
  let committed = { routes: [], choices: [] }, revision = 4
  const writes = []
  runInNewContext(bundle, { AbortController, clearTimeout, window: { __ModuleLoader__: { load(value) { entry = value } } } })
  const plugin = entry.factory(name => name === 'react' ? {
    createElement: (_component, props) => props, useSyncExternalStore: (_subscribe, get) => get(),
  } : {})
  plugin.apply({
    remote: {
      settings: {
        async describe() { return { ok: true, value: { writable: true, namespaces: [{ ns: 'responses-fast', revision, value: committed }] } } },
        async mutate(_ns, operations, expected) {
          assert.equal(expected, revision)
          writes.push(operations.map(({ path }) => path[0]).join(','))
          for (const { path, value } of operations) committed = { ...committed, [path[0]]: value }
          return { ok: true, value: { revision: ++revision, value: committed } }
        },
      },
      llm: { async listConfigurableProviders() { return { ok: true, value: [] } } },
    },
    locale: { bind: () => () => '' }, effect() {},
    slots: {
      inject(_name, mount) { mount() },
      register(spec, view) { if (spec.key === 'dsh-responses-ultrafast') store = view({ view: 'page' }).store },
    },
  })
  try {
    await store.refresh()
    assert.equal(store.use().delegateSpeed, false)
    await store.saveSettings({ rules: null, delegateSpeed: true }, 4)
    assert.equal(store.use().delegateSpeed, true)
    await store.saveSettings({ rules: [], delegateSpeed: null }, 5)
    assert.equal(store.use().delegateSpeed, true, 'restoring official model rules leaves the switch untouched')
    await store.saveSettings({ rules: [], delegateSpeed: false }, 6)
    assert.equal(store.use().delegateSpeed, false)
    assert.deepEqual(writes, ['delegateSpeed', 'routes', 'routes,delegateSpeed'])
    assert.match(bundle, /role: 'switch', checked: delegateDraft \?\? state.delegateSpeed/)
  } finally { store.dispose() }
})
