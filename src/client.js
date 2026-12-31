window.__ModuleLoader__.load({
  id: 'dsh-responses-ultrafast',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const serviceKey = require('@deepseek-ai/cordis').normalizeServiceName ?? (key => key)
    const h = React.createElement
    /* shared policy */
    /* official snapshot */
    /* client strings */
    /* effort surfaces */
    /* speed settings */
    /* speed writer */

    const OVERLAY = 'conversation.input.overlay'
    const SETTINGS = 'plugins.bundle.config'
    const BOLT = 'M9.4 1.7 3.6 8.6h4.1l-.9 5.7 5.6-7.2h-4z'
    const ULTRA_BOLT = 'M9.4 1.5 3.1 7.1h3.6l-1.9 3h3.7l-1 4.4 6-6.3H9.9l2.1-3H8.5z'
    const speedGlyph = mode => h('svg', {
      viewBox: '0 0 16 16', width: 15, height: 15, 'aria-hidden': true, focusable: 'false',
      fill: mode === 'standard' ? 'none' : 'currentColor', stroke: 'currentColor', strokeWidth: 1.2,
      strokeLinecap: 'round', strokeLinejoin: 'round',
    }, h('path', { d: mode === 'ultrafast' ? ULTRA_BOLT : BOLT }))

    const css = `
      [data-responses-fast-placement] { display:inline-flex; flex:none; align-items:center;
        align-self:center; margin-inline-start:auto; line-height:1; }
      /* Keep the inline button's hit area without contributing to header height. */
      [data-responses-fast-placement="inline"] { block-size:0; min-block-size:0;
        vertical-align:middle; overflow:visible; }
      :has(> button:not([hidden])) > [data-responses-fast-placement="inline"] { margin-inline-start:0; }
      .dsh-claude-effort-head > [data-responses-fast-placement="inline"] {
        color:var(--dsw-alias-label-secondary, inherit); }
      [data-model-menu] > .scrollable:has(> [data-responses-fast-placement="corner"]) { position:relative; }
      [data-model-menu] > .scrollable:has(> [data-responses-fast-placement="corner"]) > button:first-child[role="menuitemradio"] {
        padding-inline-end:34px; }
      [data-responses-fast-placement="corner"] { position:absolute; inset-block-start:5px;
        inset-inline-end:1px; margin:0; z-index:1; }
      [data-responses-fast-placement] > button { width:24px; height:24px; padding:0; display:inline-grid;
        place-items:center; color:inherit; }
      [data-responses-fast-placement] button { background:none; border:0; border-radius:var(--dsw-radius-md, 6px);
        font:inherit; cursor:pointer; }
      [data-responses-fast-placement] button:not([aria-disabled="true"]):is(:hover,:focus-visible) {
        background:var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 9%, transparent)); }
      [data-responses-fast-placement] button:focus-visible {
        outline:1px solid var(--dsw-focus-ring-color, currentColor); outline-offset:-2px; }
      [data-responses-fast-placement] button[aria-disabled="true"] { opacity:.5; cursor:default; }
      [data-responses-fast-error] { position:absolute; max-width:180px; inset-inline-end:0;
        inset-block-start:100%; z-index:2; pointer-events:none; background:var(--dsw-alias-bg-module-platform, Canvas);
        padding:4px 6px; border-radius:var(--dsw-radius-md, 6px); font-size:12px; line-height:1.3; }
    `

    const EMPTY_DIRECTORY = { current: null, groups: [] }
    const emptySubscribe = () => () => {}
    const emptySnapshot = () => EMPTY_DIRECTORY

    async function read(remote) {
      const [settings, directory] = await Promise.all([remote.settings.describe(), remote.llm.listConfigurableProviders()])
      if (!settings.ok || !directory.ok) throw new Error('Settings unavailable')
      const own = settings.value.namespaces.find(view => view.ns === NS)
      if (!own) throw new Error('Plugin settings unavailable')
      const profiles = new Map()
      for (const row of directory.value) {
        const details = profileDetails(row, settings.value.namespaces)
        if (details) profiles.set(row.provider, details)
      }
      return { profiles, rules: own.value?.routes ?? [], choices: own.value?.choices ?? [],
        delegateSpeed: own.value?.delegateSpeed === true,
        providerNamespaces: new Set(directory.value.map(row => row.settingsNs)),
        revision: own.revision, writable: settings.value.writable }
    }

    async function readOfficial(signal) {
      const response = await fetch(CATALOG_PATH, { credentials: 'same-origin', signal, cache: 'no-store', redirect: 'error' })
      if (!response.ok || !/^application\/json/i.test(response.headers.get('content-type') ?? '')) throw new Error('Official catalog unavailable')
      const value = await response.json()
      if (!['live', 'cache', 'bundled'].includes(value?.source) || typeof value.checkedAt !== 'string' ||
          !Number.isFinite(Date.parse(value.checkedAt)) || ![value.fast, value.ultrafast].every(rows =>
            Array.isArray(rows) && rows.length > 0 && rows.length <= 512 && rows.every(isGptModel))) throw new Error('Invalid official catalog')
      return value
    }

    async function readChildDefault(sessionId, signal) {
      const response = await fetch(`${CHILD_DEFAULT_PATH}?sessionId=${encodeURIComponent(sessionId)}`,
        { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal })
      if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) throw new Error('Child speed unavailable')
      const { choice } = await response.json()
      if (choice === null) return null
      if (choice?.sessionId !== sessionId || !Number.isSafeInteger(choice.epoch) || choice.epoch < 0 ||
          !['fast', 'ultrafast'].includes(choice.mode) ||
          ![choice.provider, choice.model, choice.baseURL, choice.tier].every(value => typeof value === 'string' && value)) {
        throw new Error('Invalid child speed')
      }
      return choice
    }

    function createStore(remote) {
      const subscribers = new Set()
      const aborted = new AbortController()
      let snapshot = null, settings = null, groups = new Map(), official = bundledCatalog
      let live = true, connection = 0, catalogTicket = 0, openForms = 0, timer, pendingOfficial, pendingRead
      let notifiedRevision = -1, writes = 0, followupRead = 0
      let viewProfiles, viewGroups, mergedProfiles
      const publish = () => {
        if (settings && (settings.profiles !== viewProfiles || groups !== viewGroups)) {
          viewProfiles = settings.profiles
          viewGroups = groups
          mergedProfiles = new Map([...viewProfiles].flatMap(([provider, profile]) => {
            const group = groups.get(provider)
            if (!profile.configured && !group) return []
            const models = profile.explicitModels ? profile.models : [...new Set([...profile.models, ...(group?.models ?? [])])]
            return [[provider, { ...profile, name: group?.name ?? profile.name, models }]]
          }))
        }
        snapshot = settings && { ...settings, official, profiles: mergedProfiles, allProfiles: settings.profiles, connection }
        for (const fn of subscribers) fn()
      }
      const subscribe = fn => { subscribers.add(fn); return () => subscribers.delete(fn) }
      const refresh = () => {
        if (!live || pendingRead) return pendingRead
        const epoch = connection
        const readSettings = read(remote).then(next => {
          if (!live || epoch !== connection) return null
          // A read started before a write may arrive after its newer receipt.
          settings = settings && next.revision < settings.revision ? { ...next,
            revision: settings.revision, rules: settings.rules, choices: settings.choices,
            delegateSpeed: settings.delegateSpeed } : next
          publish()
          return settings
        }, () => null).finally(() => {
          if (pendingRead !== readSettings) return
          pendingRead = undefined
          const queued = followupRead
          followupRead = 0
          if (queued === 2 || (queued === 1 && notifiedRevision > (settings?.revision ?? -1))) void refresh()
        })
        pendingRead = readSettings
        return readSettings
      }
      const requestRefresh = (force = false) => {
        if (pendingRead) followupRead = Math.max(followupRead, force ? 2 : 1)
        void refresh()
      }
      const syncForWrite = async (rejectedRevision = -1) => {
        const current = await refresh()
        const fresh = state => state && state.revision > rejectedRevision && state.revision >= notifiedRevision
        if (!current || fresh(current)) return current
        const retry = await refresh()
        return fresh(retry) ? retry : null
      }
      const onSetting = (ns, revision) => {
        if (ns !== NS) {
          if (settings?.providerNamespaces.has(ns)) { requestRefresh(true); void refreshModels() }
          return
        }
        notifiedRevision = Math.max(notifiedRevision, revision)
        // Local saves already return the canonical namespace; skip the echo.
        if (!writes && revision > (settings?.revision ?? -1)) requestRefresh()
      }
      const mutate = async (operations, revision) => {
        if (!live) throw new Error('Settings unavailable')
        const epoch = connection
        ++writes
        try {
          const result = await remote.settings.mutate(NS, operations, revision)
          if (!live || epoch !== connection) throw new Error('Connection changed')
          if (result.ok && settings && result.value.revision >= settings.revision) {
            const { revision, value } = result.value
            settings = { ...settings, revision, rules: value?.routes ?? [], choices: value?.choices ?? [],
              delegateSpeed: value?.delegateSpeed === true }
            publish()
          }
          return result
        } catch (error) {
          if (live && epoch === connection) void refresh()
          throw error
        } finally {
          --writes
          if (!writes && live && notifiedRevision > (settings?.revision ?? -1)) requestRefresh()
        }
      }
      const refreshModels = async () => {
        if (!openForms) return
        const intent = ++catalogTicket
        const result = await Promise.resolve().then(() => remote.models.catalog()).catch(() => null)
        if (!live || intent !== catalogTicket || !result?.ok) return
        groups = new Map(result.value.groups.map(group => [group.id, { name: group.name, models: group.models.map(model => model.id).filter(isGptModel) }]))
        publish()
      }
      const refreshOfficial = () => {
        if (!live || pendingOfficial) return pendingOfficial
        clearTimeout(timer)
        const epoch = connection
        const pull = readOfficial(AbortSignal.any([aborted.signal, AbortSignal.timeout(5000)]))
          .catch(() => ({ ...official, refreshing: false, failed: true }))
          .then(value => {
            if (live && epoch === connection && JSON.stringify(value) !== JSON.stringify(official)) { official = value; publish() }
          })
          .finally(() => {
            if (pendingOfficial !== pull) return
            pendingOfficial = undefined
            if (live) timer = setTimeout(refreshOfficial, official.refreshing ? 2500 : 60_000)
          })
        pendingOfficial = pull
        return pull
      }
      const speed = createSpeedQueue({ publish, save: intent => persistSpeed({
        snapshot: () => settings && settings.revision >= notifiedRevision ? settings : null,
        reload: syncForWrite,
        catalog: () => official,
        mutate,
      }, intent) })
      const reset = () => {
        ++connection
        speed.reset()
        pendingRead = pendingOfficial = undefined
        notifiedRevision = -1
        followupRead = 0
        settings = null
        groups = new Map()
        ++catalogTicket
        official = bundledCatalog
        publish()
        void refresh(); void refreshOfficial(); void refreshModels()
      }
      const get = () => snapshot
      return {
        refresh, refreshOfficial, refreshModels, onSetting, reset, speed, use: () => React.useSyncExternalStore(subscribe, get),
        clickSpeed(intent) {
          if (!live || !settings?.writable) return
          return speed.click({ ...intent,
            active: effectiveMode(settings.choices, intent.route, intent.sessionId, intent.fallbackChoice?.()) })
        },
        mountSettings() {
          ++openForms
          void refreshModels()
          void refreshOfficial()
          return () => { --openForms; if (!openForms) ++catalogTicket }
        },
        async saveSettings({ rules, delegateSpeed }, expectedRevision) {
          if (!Number.isSafeInteger(expectedRevision)) throw new Error('Missing settings revision')
          const operations = []
          if (rules !== null) operations.push({ op: 'set', path: ['routes'], value: rules })
          if (delegateSpeed !== null) operations.push({ op: 'set', path: ['delegateSpeed'], value: delegateSpeed })
          const result = await mutate(operations, expectedRevision)
          if (!result.ok) {
            const { code } = result.error
            if (code === SETTINGS_CONFLICT) void refresh()
            throw Object.assign(new Error('Could not save plugin settings'), { code })
          }
        },
        dispose() { live = false; speed.reset(); aborted.abort(); clearTimeout(timer); subscribers.clear(); snapshot = null },
      }
    }

    function useChildDefault(sessionId, route, connection, openState, running, delegateSpeed) {
      const request = React.useMemo(() => sessionId && route ? { sessionId } : null,
        [sessionId, route?.provider, route?.model, route?.baseURL, route?.epoch, connection, openState, delegateSpeed])
      const [receipt, setReceipt] = React.useState(null)
      // A run edge can change the baseline without replacing the composer.
      // Preserve the last verified receipt for this route until it refreshes.
      React.useEffect(() => {
        if (!request) return
        const abort = new AbortController()
        let retry
        const load = () => {
          void readChildDefault(request.sessionId, AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]))
            .then(choice => { if (!abort.signal.aborted) setReceipt({ request, choice }) }, () => {
              if (!abort.signal.aborted) retry = setTimeout(load, 3000)
            })
        }
        load()
        return () => { abort.abort(); clearTimeout(retry) }
      }, [request, running])
      return request && receipt?.request === request ? receipt : null
    }

    function useMode({ store, directory, sessionId, useSession, useInput, useProjection }, anchor) {
      const source = directory?.store
      const subscribe = React.useCallback(listener => source?.subscribe(listener) ?? emptySubscribe(), [source])
      const get = React.useCallback(() => source?.getSnapshot() ?? emptySnapshot(), [source])
      const state = React.useSyncExternalStore(subscribe, get, get)
      const unavailable = useSession(speedSessionUnavailable)
      const child = useSession(session => session?.subagent != null)
      const childOpenState = useSession(session => session?.subagent ? session.openState : null)
      const childRunning = useSession(session => !!session?.subagent && session.running)
      const inputBusy = useInput(input => ['adjudicating', 'submitting', 'sending', 'inert'].includes(input?.phase))
      const view = store.use()
      const selection = useProjection(SELECTION)
      const current = state.current
      const nativeHasModel = state.groups?.some(group => group.id === current?.provider && group.models.some(model => model.id === current.model))
      const route = nativeHasModel && view?.writable
        ? speedRoute(routeFor(current, view.allProfiles.get(current.provider)?.baseURL, view.rules, view.official), selection) : undefined
      const childDefault = useChildDefault(child ? sessionId : null, route, view?.connection, childOpenState, childRunning, view?.delegateSpeed)
      // A completed A → B → A invalidates any queued clicks for the earlier A.
      const owner = React.useMemo(() => ({}), [store, sessionId, route?.provider, route?.model, route?.baseURL,
        route?.tiers.fast, route?.tiers.ultrafast, route?.epoch])
      React.useLayoutEffect(() => () => store.speed.forget(owner), [store, owner])
      const active = route ? effectiveMode(view.choices, route, sessionId, childDefault?.choice) : 'standard'
      const ready = !child || childDefault !== null
      const disabled = !!(!ready || unavailable || inputBusy || state.pending)
      const latest = React.useRef(null)
      latest.current = { route, disabled, fallbackChoice: childDefault?.choice }
      const { preview, failed } = store.speed.status({ owner, sessionId, route })
      const change = () => {
        if (!route || disabled) return
        store.clickSpeed({ owner, sessionId, route, keepStandard: child, fallbackChoice: () => latest.current?.fallbackChoice, stillCurrent: () => {
          const current = get()
          return anchor.current?.isConnected && !latest.current.disabled && !current.pending &&
            current.current?.provider === route.provider && current.current.model === route.model && sameSpeedRoute(latest.current.route, route)
        } })
      }
      return { route, ready, shown: preview ?? active, disabled, saving: preview != null, change, failed }
    }

    function SpeedControl({ t, surface, state, isPresent }) {
      const id = React.useId()
      const { route, shown, disabled, saving, change, failed } = state
      const next = nextSpeedMode(route.tiers, shown)
      const label = `${t('menu.speed')} · ${t(`menu.${shown}`)}`
      const nextHint = `${t('menu.next', { mode: t(`menu.${next}`) })} ${t('menu.cost')}`
      const hint = disabled ? t('menu.locked') : saving ? `${t('menu.saving')} ${nextHint}` : nextHint
      const onClick = event => {
        if (disabled || !isPresent()) { event.preventDefault(); return }
        change()
      }
      const onTriggerKey = event => {
        if (surface.placement !== 'corner') return
        // Move from the portaled button back to the native effort rows.
        if (['ArrowDown', 'ArrowUp', 'Escape'].includes(event.key)) {
          const items = [...surface.target.querySelectorAll(':scope > button[role="menuitemradio"]:not([disabled])')]
          const item = event.key === 'ArrowDown' ? items[0] : event.key === 'ArrowUp' ? items.at(-1) :
            items.find(row => row.getAttribute('aria-checked') === 'true') ?? items[0]
          if (!item) return
          event.preventDefault()
          event.stopPropagation()
          item.focus()
        }
      }
      return h('div', { 'data-responses-fast-placement': surface.placement },
        h('style', null, css),
        h('span', { id: `${id}-hint`, hidden: true }, hint),
        h('button', { type: 'button', 'data-responses-fast-bolt': '', 'aria-label': label,
          role: surface.placement === 'corner' ? 'menuitem' : undefined,
          title: `${label}. ${hint}`, 'aria-describedby': `${id}-hint`, 'aria-disabled': disabled || undefined,
          'aria-busy': saving || undefined, onKeyDown: onTriggerKey, onClick,
        }, speedGlyph(shown)),
        failed && h('span', { role: 'alert', 'data-responses-fast-error': '' }, t('menu.failed')))
    }

    function EffortOverlay(props) {
      const anchor = React.useRef(null)
      const [surface, setSurface] = React.useState(null)
      const state = useMode(props, anchor)
      const eligible = !!state.route
      React.useLayoutEffect(() => {
        if (!eligible) { setSurface(null); return }
        const composer = anchor.current?.closest('[data-composer-card]')
        if (composer) return observeEffortSurface(composer, setSurface)
      }, [eligible, props.sessionId])
      const isPresent = () => {
        const composer = anchor.current?.closest('[data-composer-card]')
        return !!composer && findEffortSurface(composer)?.target === surface?.target
      }
      return h(React.Fragment, null,
        h('span', { hidden: true, ref: anchor }),
        eligible && state.ready && surface && createPortal(h(SpeedControl, { t: props.t, surface, state, isPresent }), surface.target))
    }

    return {
      inject: ['slots', 'locale', 'remote', serviceKey('remote.settings'), serviceKey('remote.llm'), 'modelDirectories'],
      apply(ctx) {
        const store = createStore(ctx.remote)
        ctx.effect(() => ctx.locale.register(NS, copy), 'Responses speed translations')
        const t = ctx.locale.bind(NS)
        ctx.effect(() => {
          const onModels = () => { void store.refresh(); void store.refreshModels() }
          const off = ['llm/adapters-updated', 'llm/models-updated'].map(event => ctx.remote.$on(event, onModels))
          off.push(ctx.remote.$on('settings/document-updated', store.onSetting))
          off.push(ctx.on('connection/reset', store.reset))
          void store.refresh()
          void store.refreshOfficial()
          return () => { store.dispose(); for (const dispose of off) dispose() }
        }, 'Responses speed catalog and selection')
        ctx.slots.inject(SETTINGS, () => ctx.slots.register({ name: SETTINGS, key: 'dsh-responses-ultrafast', locale: NS }, props =>
          props.view === 'page' ? h(SpeedSettings, { store, t: props.t ?? t }) : null))
        ctx.slots.inject(OVERLAY, () => ctx.slots.register({ name: OVERLAY, id: NS, locale: NS }, props => {
          const { sessionId, useSession, useInput, useProjection } = props
          return h(EffortOverlay, { key: sessionId, sessionId, useSession, useInput, useProjection,
            store, t: props.t ?? t, directory: sessionId ? ctx.modelDirectories.directoryFor(sessionId) : undefined })
        }))
      },
    }
  },
})
