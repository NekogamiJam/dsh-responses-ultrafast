// Official pricing data snapshot, verified 2026-12-27 (Asia/Shanghai).
// Used only when no successful refresh has been retained.
export const OFFICIAL_URL = 'https://developers.openai.com/api/docs/pricing.md'
export const CATALOG_PATH = '/api/dsh-responses-ultrafast/catalog'
export const bundledCatalog = Object.freeze({
  fast: Object.freeze([
    'gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.2-astra',
    'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna',
    'gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.2', 'gpt-5.1', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini',
  ]),
  ultrafast: Object.freeze(['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra', 'gpt-6.1-sol']),
  checkedAt: '2026-12-26T16:30:00Z', source: 'bundled',
})
