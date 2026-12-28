// Shared by Host and Web; no I/O or credentials.
export const NS = 'responses-fast'
export const SELECTION = 'responsesSpeedSelection'
export const revisionConflict = code => code === 'SETTINGS_CONFLICT' || code === 'settings-conflict' || code === 'settings/conflict'
export const PROTOCOL = 'openai-responses'
export const BOUND = 256
export const MODES = ['standard', 'fast', 'ultrafast']
export const isGptModel = model => typeof model === 'string' && model.length <= 128 && /^(?:[a-z\d][a-z\d._-]*\/)*gpt-[a-z\d][a-z\d._-]*$/i.test(model)

export function officialTiers(model, official) {
  if (!isGptModel(model)) return undefined
  const id = model.toLowerCase().replace(/^openai\//, '')
  const fast = official?.fast.includes(id) ? 'fast' : undefined
  const ultrafast = official?.ultrafast.includes(id) ? 'ultrafast' : undefined
  return fast || ultrafast ? { fast, ultrafast } : undefined
}

export function endpoint(input) {
  if (typeof input !== 'string') return undefined
  try {
    const url = new URL(input)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) return undefined
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  } catch { return undefined }
}

export function getIn(data, path) {
  if (!Array.isArray(path)) return undefined
  return path.reduce((node, key) => node != null && Object.hasOwn(node, key) ? node[key] : undefined, data)
}

const validTier = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value) && !['default', 'auto'].includes(value)

export function tiersFor(route, rules, official) {
  const { provider, model, baseURL } = route
  if (!isGptModel(model)) return undefined
  const rule = rules?.find(x => x.provider === provider && x.model === model && endpoint(x.baseURL) === baseURL)
  if (rule) {
    if (rule.disabled) return undefined
    const fast = validTier(rule.fast) ? rule.fast : undefined
    const ultrafast = validTier(rule.ultrafast) && rule.ultrafast !== fast ? rule.ultrafast : undefined
    return fast || ultrafast ? { fast, ultrafast } : undefined
  }
  // A match describes the official model only; a compatible relay can set
  // its own wire values or suppress either tier through an exact rule.
  return officialTiers(model, official)
}

export function profileDetails(entry, views) {
  if (!entry || !Array.isArray(entry.settingsPath)) return undefined
  const ns = views?.find(row => row.ns === entry.settingsNs)
  const saved = getIn(ns?.value, entry.settingsPath)
  const defaults = getIn(ns?.base, entry.settingsPath)
  const api = saved?.api ?? defaults?.api
  // The built-in OpenAI provider uses Responses for its GPT text catalog.
  // Other providers must explicitly declare the protocol; never infer it
  // from a compatible URL or a model name.
  if (api !== PROTOCOL && !(api == null && entry.provider === 'openai' && entry.declared === false &&
        endpoint(entry.defaultBaseURL) === 'https://api.openai.com/v1')) return undefined
  const transport = saved?.transport ?? defaults?.transport
  if (transport != null && transport !== 'sse') return undefined
  const baseURL = endpoint(saved?.baseURL ?? defaults?.baseURL ?? entry.defaultBaseURL)
  if (!baseURL) return undefined
  const configured = saved?.models ?? defaults?.models
  const overrides = saved?.modelOverrides ?? defaults?.modelOverrides
  const models = (Array.isArray(configured) ? configured.map(row => row?.id) : Object.keys(overrides ?? {})).filter(isGptModel)
  return { baseURL, name: saved?.displayName ?? defaults?.displayName ?? entry.displayName ?? entry.provider,
    models, configured: !!(saved || defaults), explicitModels: Array.isArray(configured) }
}

export const resolveProfile = (entry, views) => profileDetails(entry, views)?.baseURL

export function routeFor(selection, baseURL, rules, official) {
  if (!selection?.provider || !selection.model || !baseURL) return undefined
  const { provider, model } = selection
  const route = { provider, model, baseURL }
  const tiers = tiersFor(route, rules, official)
  return tiers && { ...route, tiers }
}

export function resolveRoute(selection, directory, views, rules, official) {
  const entry = directory?.find(row => row.provider === selection?.provider)
  return routeFor(selection, resolveProfile(entry, views), rules, official)
}

export const sameModel = (a, b) => !!a && !!b && a.provider === b.provider && a.model === b.model
export const sameTarget = (a, b) => sameModel(a, b) && a.baseURL === b.baseURL
export const sameSpeedRoute = (a, b) => sameTarget(a, b) && a.epoch === b.epoch &&
  a.tiers.fast === b.tiers.fast && a.tiers.ultrafast === b.tiers.ultrafast

export function speedRoute(route, selection) {
  if (!route || !Number.isSafeInteger(selection?.epoch) || selection.epoch < 0 ||
      (selection.model !== null && !sameModel(route, selection))) return undefined
  return { ...route, epoch: selection.epoch }
}

export function editRule(rules, target, preset) {
  const { provider, model, baseURL } = target
  const matches = rule => rule.provider === provider && rule.model === model && endpoint(rule.baseURL) === baseURL
  const prior = rules.find(matches)
  if (preset === 'follow') return rules.filter(rule => !matches(rule))
  if (!['standard', 'fast', 'ultrafast', 'both'].includes(preset) || !provider || !isGptModel(model) || !baseURL || endpoint(baseURL) !== baseURL) {
    throw new Error('Invalid speed override')
  }
  const row = { provider, model, baseURL }
  const keepFast = preset === 'fast' || preset === 'both'
  const keepUltra = preset === 'ultrafast' || preset === 'both'
  if (preset === 'standard') {
    row.disabled = true
    if (prior?.fast) row.fast = prior.fast
    if (prior?.ultrafast) row.ultrafast = prior.ultrafast
  } else {
    if (keepFast) row.fast = validTier(prior?.fast) ? prior.fast : 'fast'
    if (keepUltra) row.ultrafast = validTier(prior?.ultrafast) ? prior.ultrafast : 'ultrafast'
    if (keepFast && row.fast === row.ultrafast) {
      if (row.ultrafast === 'ultrafast') row.fast = 'fast'
      else row.ultrafast = 'ultrafast'
    }
  }
  return [...rules.filter(rule => !matches(rule)), row]
}

export function currentMode(choices, route, sessionId) {
  const choice = choices.findLast(row => row.sessionId === sessionId && sameTarget(row, route))
  return choice && (choice.epoch ?? 0) === (route.epoch ?? 0) &&
    Object.hasOwn(route.tiers, choice.mode) && route.tiers[choice.mode] === choice.tier ? choice.mode : 'standard'
}

export function nextSpeedMode(tiers, mode) {
  const available = MODES.filter(candidate => candidate === 'standard' || tiers?.[candidate])
  return available[(available.indexOf(mode) + 1) % available.length]
}

export function nextChoices(choices, route, sessionId, mode) {
  if (typeof sessionId !== 'string' || !sessionId || !MODES.includes(mode) || (mode !== 'standard' && !route.tiers[mode])) throw new Error('Unavailable mode')
  const next = choices.filter(row => row.sessionId !== sessionId)
  if (mode !== 'standard') next.push({ sessionId, provider: route.provider, model: route.model, baseURL: route.baseURL,
    mode, tier: route.tiers[mode], ...(route.epoch === undefined ? {} : { epoch: route.epoch }) })
  return next.slice(-BOUND)
}
