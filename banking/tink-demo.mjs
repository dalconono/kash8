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

  async function request(url, options) {
    const response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error('Tink request failed.')
    return response.json()
  }

  return {
    url(state) {
      const target = new URL(launch)
      target.searchParams.set('state', state)
      return target.href
    },
    async transactions(code, currency) {
      const { access_token: token } = await request('https://api.tink.com/api/v1/oauth/token', {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: client, client_secret: secret,
          grant_type: 'authorization_code', code }),
      })
      if (typeof token !== 'string' || !token) throw new Error('Tink access token missing.')
      const endpoint = new URL('https://api.tink.com/data/v2/transactions')
      const rows = new Map()
      const visited = new Set()
      for (let page = 0; page < 20; page++) {
        const result = await request(endpoint.href, { headers: { authorization: 'Bearer ' + token } })
        for (const item of result.transactions) {
          if (item.status !== 'BOOKED' || item.amount?.currencyCode !== currency) continue
          const { scale, unscaledValue } = item.amount.value ?? {}
          const day = item.dates?.booked
          if (!Number.isInteger(scale) || scale < 0 || scale > 9 || typeof unscaledValue !== 'string' ||
              !/^-?\d{1,18}$/.test(unscaledValue) || typeof item.id !== 'string' || !item.id ||
              !/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) throw new Error('Invalid Tink transaction.')
          const divisor = 10n ** BigInt(scale)
          const scaled = BigInt(unscaledValue) * 100n
          if (scaled % divisor) throw new Error('Unsupported transaction precision.')
          const minor = Number(scaled / divisor)
          if (!Number.isSafeInteger(minor) || Math.abs(minor) > 100_000_000_000) throw new Error('Invalid Tink amount.')
          if (!minor) continue
          const description = item.descriptions?.display
          rows.set(item.id, { id: item.id, kind: minor < 0 ? 'expense' : 'income',
            name: typeof description === 'string' && description.trim() ? description.trim().slice(0, 100) : 'Bank transaction',
            amount: Math.abs(minor), day })
        }
        if (!result.nextPageToken) return [...rows.values()]
        if (visited.has(result.nextPageToken)) break
        visited.add(result.nextPageToken)
        endpoint.searchParams.set('pageToken', result.nextPageToken)
      }
      throw new Error('Tink returned too many transaction pages.')
    },
  }
}
