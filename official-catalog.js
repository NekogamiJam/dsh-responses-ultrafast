import { execFile } from 'node:child_process'
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { bundledCatalog, OFFICIAL_URL } from './official-snapshot.js'
import { isGptModel } from './policy.js'

const MAX_BYTES = 512 * 1024
const TIMEOUT = 10_000
const SIX_HOURS = 6 * 60 * 60_000
const RETRY = 15 * 60_000

export function parsePricing(markdown) {
  const sections = { fast: new Set(), ultrafast: new Set() }
  const seen = new Set()
  let tier, fence, modelTable = false
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker) { if (!fence) fence = marker; else if (marker.startsWith(fence)) fence = undefined; continue }
    if (fence) continue
    if (/^\s{0,3}#{1,6}\s/.test(line)) {
      tier = /^\s{0,3}#{2,6}\s+(Fast|Ultrafast) pricing data\s*#*\s*$/i.exec(line)?.[1].toLowerCase()
      if (tier && seen.has(tier)) throw new Error('Duplicate official pricing section')
      if (tier) seen.add(tier)
      modelTable = false
      continue
    }
    if (!tier) continue
    const cells = /^\s*\|\s*([^|]+?)\s*\|(.+)$/.exec(line)
    if (!cells) { modelTable = false; continue }
    const cell = cells[1].trim()
    if (/^\*{0,2}model\*{0,2}$/i.test(cell)) { modelTable = true; continue }
    if (!modelTable || !/\$\s*\d/.test(cells[2])) continue
    const exact = /^`?(gpt-[a-z0-9][a-z0-9.-]*)`?(?:\s*\([^)]*\))?$/i.exec(cell)?.[1]
    const linked = /^\[[^\]]+\]\((?:https:\/\/developers\.openai\.com)?\/api\/docs\/models\/(gpt-[a-z0-9][a-z0-9.-]*?)(?:\.md)?\)(?:\s*\([^)]*\))?$/i.exec(cell)?.[1]
    const model = exact ?? linked
    if (isGptModel(model)) sections[tier].add(model.toLowerCase())
  }
  const catalog = Object.fromEntries(Object.entries(sections).map(([key, models]) => [key, [...models].sort()]))
  if (!validLists(catalog)) throw new Error('Official pricing sections could not be parsed')
  return catalog
}

const validLists = value => ['fast', 'ultrafast'].every(key => Array.isArray(value?.[key]) &&
  value[key].length > 0 && value[key].length <= 512 && value[key].every(isGptModel))

async function markdownBody(res) {
  if (!res.ok || !/^text\/(?:markdown|plain)(?:;|$)/i.test(res.headers.get('content-type') ?? '') || !res.body) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`Official pricing request failed (${res.status})`)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let size = 0, text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      size += value.byteLength
      if (size > MAX_BYTES) throw new Error('Official pricing page too large')
      text += decoder.decode(value, { stream: true })
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
}

const proxyNames = /^(?:https?_proxy|all_proxy|no_proxy)$/i
async function windowsSystemRequest(signal) {
  const root = process.env.SystemRoot
  if (!root || !isAbsolute(root)) throw new Error('Windows system HTTP client unavailable')
  // The fixed URL is the only input. Use the OS proxy when DSH did not
  // configure one; do not send an API key, provider URL, or model ID.
  const command = `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false); $ErrorActionPreference='Stop'; $r=Invoke-WebRequest -UseBasicParsing -Uri '${OFFICIAL_URL}' -TimeoutSec 8 -MaximumRedirection 0; if ($r.StatusCode -ne 200 -or $r.Headers['Content-Type'] -notmatch '^text/(markdown|plain)') { throw 'Unexpected official response' }; [Console]::Write($r.Content)`
  const { stdout } = await promisify(execFile)(join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
    { signal, timeout: TIMEOUT, maxBuffer: MAX_BYTES, windowsHide: true, env: { SystemRoot: root, WINDIR: root } })
  return stdout
}

export async function fetchPricing(signal, fetcher = globalThis.fetch, systemRequest = windowsSystemRequest) {
  try {
    const res = await fetcher(OFFICIAL_URL, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]),
      redirect: 'error', credentials: 'omit', headers: { Accept: 'text/markdown' } })
    return await markdownBody(res)
  } catch (error) {
    if (signal.aborted || process.platform !== 'win32' || Object.keys(process.env).some(name =>
      proxyNames.test(name) && process.env[name]?.trim() && !(name.toLowerCase() === 'no_proxy' && process.env[name].split(',').every(value => /^(localhost|127\.0\.0\.1|::1|0\.0\.0\.0)$/i.test(value.trim()))))) throw error
    return systemRequest(AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)]))
  }
}

async function readCache(path) {
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(MAX_BYTES + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > MAX_BYTES) throw new Error('Cached catalog too large')
    const saved = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'))
    if (!validLists(saved) || typeof saved.checkedAt !== 'string' || !Number.isFinite(Date.parse(saved.checkedAt)) ||
        Date.parse(saved.checkedAt) < Date.parse(bundledCatalog.checkedAt) || Date.parse(saved.checkedAt) > Date.now() + 60_000) throw new Error('Invalid cached catalog')
    return { fast: saved.fast, ultrafast: saved.ultrafast, checkedAt: saved.checkedAt, source: 'cache' }
  } finally { await file.close() }
}

export function createOfficialCatalog({ directory, pull = fetchPricing, interval = SIX_HOURS, retry = RETRY } = {}) {
  let catalog = bundledCatalog
  let inFlight, controller, timer, stopped = false
  const cachePath = directory && isAbsolute(directory) ? join(directory, 'official-catalog.json') : undefined
  const refresh = () => {
    if (stopped || inFlight) return inFlight
    clearTimeout(timer)
    const run = new AbortController()
    controller = run
    const runRefresh = async () => {
      if (cachePath && catalog === bundledCatalog) {
        try { const saved = await readCache(cachePath); if (!run.signal.aborted) catalog = saved } catch { /* optional cache */ }
      }
      if (run.signal.aborted) return
      try {
        const models = parsePricing(await pull(run.signal))
        if (run.signal.aborted) return
        catalog = { ...models, checkedAt: new Date().toISOString(), source: 'live' }
        if (cachePath) {
          const temp = `${cachePath}.${process.pid}.${Date.now()}.tmp`
          try {
            await mkdir(directory, { recursive: true })
            await writeFile(temp, JSON.stringify(catalog), { flag: 'wx', mode: 0o600 })
            await rename(temp, cachePath)
          } catch { /* A read-only cache directory must not discard live data. */ }
          finally { await rm(temp, { force: true }).catch(() => {}) }
        }
      } catch { if (!run.signal.aborted) catalog = { ...catalog, failed: true } }
    }
    inFlight = runRefresh().finally(() => {
      controller = undefined
      inFlight = undefined
      if (!stopped) {
        timer = setTimeout(refresh, catalog.failed ? retry : interval)
        timer.unref?.()
      }
    })
    return inFlight
  }
  return {
    snapshot: () => inFlight ? { ...catalog, refreshing: true } : catalog,
    start() { return refresh() },
    async dispose() { stopped = true; clearTimeout(timer); controller?.abort(); await inFlight },
  }
}
