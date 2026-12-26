import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createOfficialCatalog, fetchPricing, parsePricing } from '../official-catalog.js'
import { bundledCatalog, OFFICIAL_URL } from '../official-snapshot.js'

const pricing = [
  '# API Pricing', '### Standard pricing data', '| Model | Input |', '| --- | --- |', '| gpt-standard | $2 |',
  '### Fast pricing data', '', '| Model | Input |', '| --- | --- |',
  '| gpt-fast | $2 |', '| `gpt-context` (<272K context length) | $2 |', '',
  '| Model | Input |', '| --- | --- |', '| [GPT Linked](/api/docs/models/gpt-linked.md) | $2 |',
  '| gpt-fast | $2 |', '| o3 | $2 |',
  '```markdown', '### Fast pricing data', '| Model | Input |', '| gpt-fence | $1 |', '```',
  '### Ultrafast pricing data', '| Model | Input |', '| --- | --- |', '| gpt-fast | $4 |',
  '### Batch pricing data', '| Model | Input |', '| --- | --- |', '| gpt-batch | $2 |',
].join('\n')

const expected = { fast: ['gpt-context', 'gpt-fast', 'gpt-linked'], ultrafast: ['gpt-fast'] }

test('parse only official pricing sections, across multiple tables and context suffixes', () => {
  assert.deepEqual(parsePricing(pricing), expected)
  assert.deepEqual(parsePricing(pricing.replaceAll('\n', '\r\n')), expected)
  assert.throws(() => parsePricing('# Access blocked\n| gpt-fake | $2 |'))
  assert.throws(() => parsePricing(pricing.replace('### Ultrafast pricing data', '### Other pricing data')))
  assert.throws(() => parsePricing(pricing + '\n### Fast pricing data\n'))
})

test('fetch reads only a fixed public URL with no account credentials or redirects', async () => {
  const result = await fetchPricing(new AbortController().signal, async (url, options) => {
    assert.equal(url, OFFICIAL_URL)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.deepEqual(options.headers, { Accept: 'text/markdown' })
    return new Response(pricing, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } })
  }, () => assert.fail('unexpected alternate transport'))
  assert.equal(result, pricing)
})

test('cache retains only successful official syncs; a failed refresh does not replace defaults', async () => {
  const directory = await mkdtemp(fileURLToPath(new URL('.runtime-cache-', import.meta.url)))
  const live = createOfficialCatalog({ directory, pull: async () => pricing })
  const broken = createOfficialCatalog({ directory, pull: async () => '<html>403</html>' })
  try {
    assert.equal(live.snapshot(), bundledCatalog)
    await live.start()
    assert.equal(live.snapshot().source, 'live')
    await live.dispose()
    await broken.start()
    assert.equal(broken.snapshot().source, 'cache')
    assert.deepEqual(broken.snapshot().fast, expected.fast)
    assert.equal(broken.snapshot().failed, true)
  } finally {
    await live.dispose()
    await broken.dispose()
    await rm(directory, { recursive: true, force: true })
  }
})
