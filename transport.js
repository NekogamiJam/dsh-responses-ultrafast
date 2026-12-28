import { AsyncLocalStorage } from 'node:async_hooks'
import { endpoint } from './policy.js'

const sameCall = (a, b) => a.provider === b.provider && a.model === b.model && a.sessionId === b.sessionId && !b.purpose
const badRequest = () => new Error('dsh-responses-ultrafast: Could not apply the selected service tier to this request. Switch to Standard and verify the provider’s Responses URL and model ID.')

// DSH 0.3/0.4 drop samplingParams at the adapter boundary. Keep the shim
// transparent except inside the selected stream and one confirmed URL/model.
export function installTransport(ctx, select) {
  const scope = new AsyncLocalStorage()
  let enabled = false

  async function* underScope(call, next) {
    const iterator = scope.run(call, () => next()[Symbol.asyncIterator]())
    try {
      while (true) {
        const result = await scope.run(call, () => iterator.next())
        if (result.done) return
        yield result.value
      }
    } finally {
      if (call) call.closed = true
      if (iterator.return) await scope.run(call, () => iterator.return())
    }
  }

  ctx.on('llm/stream', (options, next) => {
    if (!enabled) return next()
    const selected = options.sessionId && !options.purpose ? select(options) : undefined
    if (selected) return underScope({ options, selected }, next)
    return scope.getStore() ? underScope(null, next) : next()
  }, { global: true })
  ctx.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    const call = scope.getStore()
    if (enabled && call && !call.closed && sameCall(call.options, request)) {
      if (endpoint(request.baseURL) !== call.selected.baseURL) throw badRequest()
      call.url = `${call.selected.baseURL}/responses`
    }
    return next()
  }, { global: true })

  ctx.effect(() => {
    const previous = globalThis.fetch
    if (typeof previous !== 'function') return
    enabled = true
    async function offerTier(input, init) {
      const call = enabled && scope.getStore()
      if (!call?.url || call.closed) return previous(input, init)
      const request = input instanceof Request ? input : undefined
      const url = typeof input === 'string' ? input : request?.url ?? (input instanceof URL ? input.href : undefined)
      if (!url || (init?.method ?? request?.method)?.toUpperCase() !== 'POST') return previous(input, init)
      let normalized
      try { normalized = new URL(url).href } catch { return previous(input, init) }
      if (normalized !== call.url) return previous(input, init)
      const headers = new Headers(init?.headers ?? request?.headers)
      if (!/^application\/json(?:\s*;|$)/i.test(headers.get('content-type') ?? '')) throw badRequest()
      let body
      try {
        const raw = init?.body ?? (request && await request.clone().text())
        if (typeof raw !== 'string') throw badRequest()
        body = JSON.parse(raw)
      } catch { throw badRequest() }
      if (!body || Array.isArray(body) || body.model !== call.options.model) throw badRequest()
      if (body.service_tier === call.selected.tier) return previous(input, { ...init, redirect: 'error' })
      body.service_tier = call.selected.tier
      headers.delete('content-length')
      return previous(input, { ...init, headers, body: JSON.stringify(body), redirect: 'error' })
    }
    globalThis.fetch = offerTier
    return () => {
      enabled = false
      if (globalThis.fetch === offerTier) globalThis.fetch = previous
      scope.disable()
    }
  }, 'Apply selected service tier only to the matching pi-ai HTTP Responses stream')
}
