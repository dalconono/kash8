const linkPath = '/1.0/transactions/connect-accounts'

export function createTinkDemo({ origin, link, secret, fetchImpl = fetch }) {
  if (!link && !secret) return null
  const launch = new URL(link)
  const client = launch.searchParams.get('client_id')
  const provider = launch.searchParams.get('input_provider')
  if (launch.origin !== 'https://link.tink.com' || launch.pathname.replace(/\/$/, '') !== linkPath ||
      !client || !secret || !provider || !/(?:^|[-_])(?:demo|demobank)(?:[-_]|$)/i.test(provider)) {
    throw new Error('Configure a Tink Transactions Link pinned to a Demo Bank provider and its client secret.')
  }
  launch.searchParams.set('redirect_uri', origin + '/tink/return')

  function importError(stage, reason) {
    console.warn(`[Kash8 Tink Demo] ${stage}: ${reason}`)
    return new Error('Tink Demo Bank import failed.')
  }

  async function request(stage, url, options) {
    let response
    try {
      response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(10_000) })
    } catch (error) {
      throw importError(stage, error?.name === 'TimeoutError' ? 'timed out' : 'request failed')
    }
    if (!response.ok) throw importError(stage, `HTTP ${response.status}`)
    try {
      return await response.json()
    } catch {
      throw importError(stage, 'invalid JSON')
    }
  }

  return {
    url(state) {
      const target = new URL(launch)
      target.searchParams.set('state', state)
      return target.href
    },
    async transactions(code, currency) {
      const tokenResult = await request('token exchange', 'https://api.tink.com/api/v1/oauth/token', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: client, client_secret: secret,
          grant_type: 'authorization_code', code }),
      })
      const token = tokenResult?.access_token
      if (typeof token !== 'string' || !token) throw importError('token exchange', 'missing access token')
      const endpoint = new URL('https://api.tink.com/data/v2/transactions')
      endpoint.searchParams.set('pageSize', '100')
      endpoint.searchParams.set('statusIn', 'BOOKED')
      const rows = new Map()
      const visited = new Set()
      for (let page = 0; page < 50; page++) {
        const result = await request('transactions fetch', endpoint.href, { headers: { authorization: 'Bearer ' + token } })
        if (!Array.isArray(result?.transactions)) throw importError('transactions response', 'missing transaction list')
        for (const item of result.transactions) {
          if (item?.status !== 'BOOKED' || item.amount?.currencyCode !== currency) continue
          const { scale: rawScale, unscaledValue } = item.amount.value ?? {}
          const scale = typeof rawScale === 'string' && /^[0-9]$/.test(rawScale) ? Number(rawScale) : rawScale
          const day = item.dates?.booked
          if (!Number.isInteger(scale) || scale < 0 || scale > 9 || typeof unscaledValue !== 'string' ||
              !/^-?\d{1,18}$/.test(unscaledValue)) throw importError('transactions response', 'invalid amount fields')
          if (typeof item.id !== 'string' || !item.id) throw importError('transactions response', 'missing transaction ID')
          if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) throw importError('transactions response', 'invalid booked date')
          const divisor = 10n ** BigInt(scale)
          const scaled = BigInt(unscaledValue) * 100n
          if (scaled % divisor) throw importError('transactions response', 'unsupported amount precision')
          const minor = Number(scaled / divisor)
          if (!Number.isSafeInteger(minor) || Math.abs(minor) > 100_000_000_000) throw importError('transactions response', 'amount out of range')
          if (!minor) continue
          const description = item.descriptions?.display
          rows.set(item.id, { id: item.id, kind: minor < 0 ? 'expense' : 'income',
            name: typeof description === 'string' && description.trim() ? description.trim().slice(0, 100) : 'Bank transaction',
            amount: Math.abs(minor), day })
        }
        if (!result.nextPageToken) return [...rows.values()]
        if (typeof result.nextPageToken !== 'string') throw importError('transactions response', 'invalid page token')
        if (visited.has(result.nextPageToken)) throw importError('transactions response', 'Tink repeated a page token')
        visited.add(result.nextPageToken)
        endpoint.searchParams.set('pageToken', result.nextPageToken)
      }
      throw importError('transactions response', '50-page import limit reached')
    },
  }
}
