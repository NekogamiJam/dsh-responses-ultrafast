// Plugin settings control: per-provider, per-exact-model speed overrides.
// Owns only the edit draft; the store owns data. React, h and the policy
// helpers (officialTiers, isGptModel, endpoint) come from the surrounding
// factory scope.
const speedSettingsCss = `
  [data-responses-fast-settings] { display:flex; flex-direction:column; gap:10px; min-width:0;
    font:inherit; color:inherit; }
  [data-responses-fast-settings] p { margin:0; }
  [data-responses-fast-settings] .vh { position:absolute; width:1px; height:1px; margin:-1px; padding:0;
    overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; border:0; }
  [data-responses-fast-settings] .intro { font-size:12.5px; line-height:1.5; opacity:.75; }
  [data-responses-fast-settings] .callout { font-size:12.5px; line-height:1.5; padding:8px 10px;
    border-radius:var(--dsw-radius-md, 6px);
    background:var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 8%, transparent)); }
  [data-responses-fast-settings] .callout.warn { font-weight:600; }
  [data-responses-fast-settings] .conflict { display:flex; flex-wrap:wrap; align-items:center; gap:6px 10px; }
  [data-responses-fast-settings] .conflict p { flex:1 1 16em; }
  [data-responses-fast-settings] .provider { display:flex; flex-wrap:wrap; align-items:center; gap:6px 10px; }
  [data-responses-fast-settings] .provider label { font-size:12.5px; opacity:.75; }
  [data-responses-fast-settings] .provider .baseUrl { flex-basis:100%; font-size:12px; opacity:.6;
    overflow-wrap:anywhere; }
  [data-responses-fast-settings] select, [data-responses-fast-settings] input { font:inherit; color:inherit;
    padding:5px 8px; border-radius:var(--dsw-radius-md, 6px); max-width:100%;
    border:1px solid color-mix(in srgb, currentColor 25%, transparent);
    background:var(--dsw-alias-bg-module-platform, Canvas); }
  [data-responses-fast-settings] select { min-width:11em; }
  [data-responses-fast-settings] select:disabled, [data-responses-fast-settings] input:disabled {
    opacity:.5; cursor:default; }
  [data-responses-fast-settings] select:focus-visible, [data-responses-fast-settings] input:focus-visible,
  [data-responses-fast-settings] button:focus-visible {
    outline:1px solid var(--dsw-focus-ring-color, currentColor); outline-offset:1px; }
  [data-responses-fast-settings] .rows { display:flex; flex-direction:column; gap:6px; }
  [data-responses-fast-settings] .row { display:flex; flex-wrap:wrap; align-items:center;
    justify-content:space-between; gap:6px 12px; padding:8px 10px;
    border-radius:var(--dsw-radius-md, 6px);
    background:var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 6%, transparent)); }
  [data-responses-fast-settings] .rowhead { display:flex; flex-direction:column; gap:4px; min-width:0;
    flex:1 1 14em; }
  [data-responses-fast-settings] .model { font-weight:600; overflow-wrap:anywhere; }
  [data-responses-fast-settings] .chips { display:flex; flex-wrap:wrap; gap:4px; font-size:12px; }
  [data-responses-fast-settings] .chip { padding:1px 7px; border-radius:999px; white-space:nowrap;
    background:color-mix(in srgb, currentColor 10%, transparent); opacity:.85; }
  [data-responses-fast-settings] .chip.muted { opacity:.6; }
  [data-responses-fast-settings] .add { display:flex; flex-wrap:wrap; align-items:center; gap:6px; }
  [data-responses-fast-settings] .add input { flex:1 1 14em; min-width:0; }
  [data-responses-fast-settings] .addError { flex-basis:100%; font-size:12px; opacity:.85; }
  [data-responses-fast-settings] .meta { font-size:12px; opacity:.6; overflow-wrap:anywhere; }
  [data-responses-fast-settings] .bar { display:flex; flex-wrap:wrap; align-items:center;
    justify-content:flex-end; gap:8px; }
  [data-responses-fast-settings] .bar .notice, [data-responses-fast-settings] .bar .confirm {
    flex:1 1 100%; font-size:12.5px; line-height:1.5; }
  [data-responses-fast-settings] .notice.error { font-weight:600; }
  [data-responses-fast-settings] .unsaved { font-size:12px; opacity:.85; }
  [data-responses-fast-settings] button { font:inherit; color:inherit; padding:6px 12px; cursor:pointer;
    border:1px solid color-mix(in srgb, currentColor 25%, transparent);
    border-radius:var(--dsw-radius-md, 6px); background:none; }
  [data-responses-fast-settings] button:hover:not(:disabled) {
    background:color-mix(in srgb, currentColor 9%, transparent); }
  [data-responses-fast-settings] button:disabled { opacity:.5; cursor:default; }
  [data-responses-fast-settings] button.primary { font-weight:600;
    background:color-mix(in srgb, currentColor 12%, transparent); }
  @media (max-width: 520px) {
    [data-responses-fast-settings] .row { flex-direction:column; align-items:stretch; }
    [data-responses-fast-settings] .row select { width:100%; min-width:0; }
    [data-responses-fast-settings] .bar { justify-content:flex-start; }
    [data-responses-fast-settings] .bar button { flex:1 1 auto; }
  }
`

function speedPresetOf(rule) {
  if (!rule) return 'follow'
  if (rule.disabled) return 'standard'
  const fast = typeof rule.fast === 'string' && rule.fast
  const ultrafast = typeof rule.ultrafast === 'string' && rule.ultrafast
  if (fast && ultrafast) return 'both'
  if (fast) return 'fast'
  if (ultrafast) return 'ultrafast'
  return 'standard'
}

function speedFormatWhen(value) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString()
}

function SpeedSettings({ store, t }) {
  const state = store.use()
  const [draft, setDraft] = React.useState(null) // null = pristine, otherwise the edited rules
  const [editRevision, setEditRevision] = React.useState(null)
  const [conflicted, setConflicted] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [notice, setNotice] = React.useState(null)
  const [confirmReset, setConfirmReset] = React.useState(false)
  const [handAdded, setHandAdded] = React.useState({}) // per provider, session-only
  const [providerId, setProviderId] = React.useState(null)
  const [modelInput, setModelInput] = React.useState('')
  const [addError, setAddError] = React.useState(null)
  const [everLoaded, setEverLoaded] = React.useState(false)
  React.useEffect(() => store.mountSettings(), [store])
  React.useEffect(() => { if (state) setEverLoaded(true) }, [state])
  const selectId = React.useId()
  const addId = React.useId()

  const profiles = state && (state.profiles instanceof Map
    ? state.profiles
    : new Map(Object.entries(state.profiles ?? {})))
  const providers = profiles ? [...profiles.entries()] : []
  const rules = state && Array.isArray(state.rules) ? state.rules : []
  const officialInfo = (state && state.official) || {}
  const writable = !!(state && state.writable)
  const activeId = providerId && profiles?.has(providerId) ? providerId : providers[0]?.[0] ?? null
  const profile = activeId != null ? profiles.get(activeId) : undefined
  const baseURL = typeof profile?.baseURL === 'string' ? profile.baseURL : ''
  const currentRules = draft ?? rules
  const busy = saving || !state
  const locked = busy || !writable || conflicted

  const ruleFor = model => currentRules.find(rule =>
    rule.provider === activeId && rule.model === model && endpoint(rule.baseURL) === endpoint(baseURL))

  const rows = (() => {
    if (!profile) return []
    const seen = new Set()
    const result = []
    for (const model of Array.isArray(profile.models) ? profile.models : []) {
      if (!isGptModel(model) || seen.has(model)) continue
      seen.add(model)
      result.push({ model, source: 'listed' })
    }
    for (const rule of currentRules) {
      if (rule.provider !== activeId || !isGptModel(rule.model) || seen.has(rule.model)) continue
      if (endpoint(rule.baseURL) !== endpoint(baseURL)) continue
      seen.add(rule.model)
      result.push({ model: rule.model, source: 'legacy' })
    }
    for (const model of handAdded[activeId] ?? []) {
      if (seen.has(model)) continue
      seen.add(model)
      result.push({ model, source: 'hand' })
    }
    return result
  })()

  const setPreset = (model, next) => {
    if (!state || locked) return
    setNotice(null)
    setEditRevision(prev => prev ?? state.revision ?? null)
    setDraft(prev => editRule(prev ?? rules, { provider: activeId, model, baseURL }, next))
  }

  const save = async () => {
    if (!state || !writable || saving || conflicted || draft === null) return
    setSaving(true)
    setNotice(null)
    try {
      // Only the revision captured when editing started. After a conflict the
      // draft is never re-based onto newer rules; saving stays locked until
      // the draft is discarded and re-edited, so another window's changes
      // cannot be silently overwritten.
      await store.saveRules(draft, editRevision)
      setDraft(null)
      setEditRevision(null)
      setConfirmReset(false)
      setNotice({ kind: 'ok', key: 'settings.saved' })
    } catch (error) {
      if (error && error.code === 'settings-conflict') setConflicted(true)
      else setNotice({ kind: 'error', key: 'settings.saveFailed' })
    } finally {
      setSaving(false)
    }
  }

  const restoreDefaults = async () => {
    if (!state || !writable || saving || conflicted) return
    setConfirmReset(false)
    const backup = { draft, editRevision }
    setSaving(true)
    setNotice(null)
    try {
      await store.saveRules([], editRevision ?? state.revision) // clears everything, hidden rules included
      setDraft(null)
      setEditRevision(null)
      setNotice({ kind: 'ok', key: 'settings.restored' })
    } catch (error) {
      setDraft(backup.draft)
      setEditRevision(backup.editRevision)
      if (error && error.code === 'settings-conflict') setConflicted(true)
      else setNotice({ kind: 'error', key: 'settings.restoreFailed' })
    } finally {
      setSaving(false)
    }
  }

  const discardDraft = () => {
    setConflicted(false)
    setConfirmReset(false)
    setNotice(null)
    setDraft(null)
    setEditRevision(null)
    void store.refresh()
  }

  const addModel = event => {
    event.preventDefault()
    if (!profile || locked) return
    const id = modelInput.trim()
    if (!isGptModel(id)) { setAddError('invalid'); return }
    if (rows.some(row => row.model === id)) { setAddError('duplicate'); return }
    setAddError(null)
    setModelInput('')
    setHandAdded(prev => ({ ...prev, [activeId]: [...(prev[activeId] ?? []), id] }))
  }

  if (!state) {
    return h('section', { 'data-responses-fast-settings': '', 'aria-busy': true },
      h('style', null, speedSettingsCss),
      h('p', { className: 'callout', role: 'status' }, everLoaded ? t('settings.unloaded') : t('settings.loading')),
      h('div', { className: 'bar' },
        h('button', { type: 'button', onClick: () => { void store.refresh() } }, t('settings.retry'))))
  }

  const officialVia = ({ live: 'settings.officialLive', cache: 'settings.officialCache',
    bundled: 'settings.officialBundled' })[officialInfo.source] ?? 'settings.officialBundled'
  const when = speedFormatWhen(officialInfo.checkedAt)

  const tierChips = tiers => tiers && [
    tiers.fast ? h('span', { key: 'of', className: 'chip' }, `${t('settings.officialPrefix')} ${t('menu.fast')}`) : null,
    tiers.ultrafast ? h('span', { key: 'ou', className: 'chip' }, `${t('settings.officialPrefix')} ${t('menu.ultrafast')}`) : null,
  ]

  return h('section', { 'data-responses-fast-settings': '', 'aria-label': t('settings.sectionLabel'),
    'aria-busy': saving || undefined },
    h('style', null, speedSettingsCss),
    h('h3', { style: { margin: 0 } }, t('settings.sectionLabel')),
    h('p', { className: 'intro' }, t('settings.intro')),
    officialInfo.refreshing && h('p', { className: 'meta', role: 'status' }, t('settings.refreshing')),
    !writable && h('p', { className: 'callout' }, t('settings.readonly')),
    conflicted && h('div', { className: 'callout warn conflict', role: 'alert' },
      h('p', null, t('settings.conflict')),
      h('button', { type: 'button', onClick: discardDraft }, t('settings.discardDraft'))),
    officialInfo.failed && h('p', { className: 'callout warn' },
      t('settings.officialFailed', { via: t(officialVia) })),
    providers.length === 0
      ? h('p', { className: 'callout' }, t('settings.empty'))
      : h(React.Fragment, null,
        h('div', { className: 'provider' },
          providers.length > 1
            ? h(React.Fragment, null,
              h('label', { htmlFor: selectId }, t('settings.providerLabel')),
              h('select', { id: selectId, value: activeId ?? '', disabled: busy,
                onChange: event => { setProviderId(event.target.value); setAddError(null) } },
                providers.map(([id, entry]) => h('option', { key: id, value: id }, entry?.name || id))))
            : h('p', null, h('strong', null, profile?.name || activeId)),
          baseURL && h('p', { className: 'baseUrl' }, t('settings.baseNote', { baseURL }))),
        rows.length === 0
          ? h('p', { className: 'callout' }, t('settings.noModels'))
          : h('div', { className: 'rows', role: 'list' }, rows.map(row => {
            const rule = ruleFor(row.model)
            const preset = speedPresetOf(rule)
            const official = officialTiers(row.model, officialInfo)
            const tiersText = official
              ? [official.fast && t('menu.fast'), official.ultrafast && t('menu.ultrafast')].filter(Boolean).join(' · ')
              : ''
            return h('div', { key: row.model, role: 'listitem', className: 'row' },
              h('div', { className: 'rowhead' },
                h('span', { className: 'model' }, row.model),
                h('span', { className: 'chips' },
                  official ? tierChips(official) : h('span', { className: 'chip muted' }, t('settings.officialNone')),
                  row.source === 'legacy' && h('span', { className: 'chip muted' }, t('settings.legacyRule')),
                  row.source === 'hand' && h('span', { className: 'chip muted' }, t('settings.handAdded')),
                  preset === 'follow' && (official
                    ? h('span', { className: 'chip muted' }, t('settings.effectTiers', { tiers: tiersText }))
                    : h('span', { className: 'chip muted' }, t('settings.effectStandard'))),
                  rule && !rule.disabled && rule.fast && rule.fast !== 'fast' &&
                    h('span', { className: 'chip muted' }, t('settings.wireFast', { value: rule.fast })),
                  rule && !rule.disabled && rule.ultrafast && rule.ultrafast !== 'ultrafast' &&
                    h('span', { className: 'chip muted' }, t('settings.wireUltrafast', { value: rule.ultrafast })))),
              h('select', { 'aria-label': t('settings.overrideAria', { model: row.model }),
                value: preset, disabled: locked,
                onChange: event => setPreset(row.model, event.target.value) },
                h('option', { value: 'follow' }, t('settings.follow')),
                h('option', { value: 'standard' }, t('settings.standardOnly')),
                h('option', { value: 'fast' }, t('settings.fastOnly')),
                h('option', { value: 'ultrafast' }, t('settings.ultrafastOnly')),
                h('option', { value: 'both' }, t('settings.bothTiers'))))
          })),
        h('form', { className: 'add', onSubmit: addModel },
          h('label', { className: 'vh', htmlFor: addId }, t('settings.addLabel')),
          h('input', { id: addId, value: modelInput, autoComplete: 'off', spellCheck: false,
            placeholder: t('settings.addPlaceholder'), disabled: locked,
            onChange: event => { setModelInput(event.target.value); setAddError(null) } }),
          h('button', { type: 'submit', disabled: locked || !isGptModel(modelInput.trim()) },
            t('settings.add')),
          addError === 'invalid' && h('p', { className: 'addError', role: 'alert' }, t('settings.addInvalid')),
          addError === 'duplicate' && h('p', { className: 'addError', role: 'alert' }, t('settings.addDuplicate')))),
        h('p', { className: 'meta' },
          t(officialVia),
          when ? ` · ${t('settings.checkedAt', { when })}` : '',
          ` · `,
          rules.length ? t('settings.ruleCount', { count: rules.length }) : t('settings.ruleCountZero')),
        confirmReset
          ? h('div', { className: 'bar' },
            h('p', { className: 'confirm' },
              h('strong', null, t('settings.restoreConfirmTitle')), ' ', t('settings.restoreConfirmBody')),
            h('button', { type: 'button', className: 'primary', onClick: restoreDefaults,
              disabled: locked }, t('settings.restoreGo')),
            h('button', { type: 'button', onClick: () => setConfirmReset(false), disabled: busy },
              t('settings.cancel')))
          : h('div', { className: 'bar' },
            notice && h('p', { role: notice.kind === 'ok' ? 'status' : 'alert',
              className: `notice ${notice.kind}` }, t(notice.key, notice.params)),
            draft !== null && h('span', { className: 'unsaved' }, t('settings.unsaved')),
            h('button', { type: 'button', onClick: () => setConfirmReset(true),
              disabled: locked }, t('settings.restore')),
            h('button', { type: 'button', className: 'primary', onClick: () => { void save() },
              disabled: locked || draft === null },
              saving ? t('settings.saving') : t('settings.save'))))
}
