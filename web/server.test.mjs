import { createHmac } from 'node:crypto'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createWeb } from './server.mjs'

for (const channel of ['whatsapp', 'sms']) test(`web workspace isolation and ${channel} pairing`, async (t) => {
  const origin = 'https://kash8.example'
  const twilioAuthToken = 'server-only-secret'
  const server = createWeb({ origin, database: ':memory:', [channel]: '447700900123', twilioAuthToken, allowSignup: true })
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  async function request(path, { method = 'GET', body, cookie, source = origin } = {}) {
    return fetch(base + '/api' + path, { method, headers: {
      Origin: source, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }),
    }, ...(body && { body: JSON.stringify(body) }) })
  }
  async function signup(email) {
    const result = await request('/signup', { method: 'POST', body: { email, password: 'sample-password-12345' } })
    assert.equal(result.status, 200)
    assert.match(result.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/)
    return result.headers.get('set-cookie').split(';')[0]
  }
  assert.equal((await fetch(base)).status, 200)
  assert.equal((await request('/me')).status, 401)
  const cookie = await signup('first@example.com')
  const other = await signup('second@example.com')
  const make = (body) => request('/workspaces', { method: 'POST', body, cookie })
  const { id: personal } = await (await make({ kind: 'personal', currency: 'GBP' })).json()
  const { id: company } = await (await make({ kind: 'company', name: 'Studio', currency: 'GBP' })).json()
  assert.equal((await make({ kind: 'personal', currency: 'GBP' })).status, 409)
  const p = '/workspaces/' + personal
  const c = '/workspaces/' + company
  assert.equal((await request(c, { cookie: other })).status, 404)
  assert.equal((await request(c + '/settings', { cookie, source: 'https://elsewhere.example', method: 'POST', body: {} })).status, 403)
  const today = new Date().toISOString().slice(0, 10)
  const add = (path, kind, amount) => request(path + '/entries', { cookie, method: 'POST',
    body: { kind, amount, name: 'Test', category: 'General', day: today },
  })
  assert.equal((await add(p, 'expense', 900)).status, 200)
  assert.equal((await add(p, 'invoice', 1200)).status, 400)
  assert.equal((await add(c, 'invoice', 1200)).status, 200)
  assert.equal((await add(c, 'income', 5000)).status, 200)
  assert.equal((await add(c, 'expense', 2000)).status, 200)
  assert.equal((await add(c, 'transfer', 20000)).status, 200)
  const companyData = await (await request(c, { cookie })).json()
  assert.equal(companyData.net, 3000)
  assert.equal(companyData.invoices, 1200)
  const invoice = companyData.entries.find((entry) => entry.kind === 'invoice')
  const invoicePath = c + '/entries/' + invoice.id
  const settle = (session) => request(invoicePath, { cookie: session, method: 'PATCH', body: { settledOn: today } })
  assert.equal((await settle(other)).status, 404)
  const settled = await (await settle(cookie)).json()
  assert.equal(settled.net, 4200)
  assert.equal(settled.invoices, 0)
  assert.equal((await settle(cookie)).status, 404)
  const personalData = await (await request(p, { cookie })).json()
  assert.equal(personalData.expense, 900)
  assert.equal(personalData.invoices, 0)
  assert.equal((await request(c + '/entries/' + personalData.entries[0].id, { method: 'DELETE', cookie })).status, 404)
  assert.equal((await request(p + '/settings', { method: 'POST', cookie, body: { budget: 10000, reserve: 1000 } })).status, 200)
  const purchase = await (await request(p + '/purchase', { method: 'POST', cookie, body: { cash: 4000, bills: 1500, price: 2000 } })).json()
  assert.equal(purchase.status, 'over-budget')
  assert.equal(purchase.cashHeadroom, -500)
  const phone = '447700900444'
  const pair = () => request(c + '/whatsapp', { method: 'POST', cookie, body: { phone } })
  const handoff = await (await pair()).json()
  const pairingCode = ({ url, code }) => code ?? new URL(url).searchParams.get('text')
  if (channel === 'sms') assert.equal(handoff.url, 'sms:+447700900123')
  else assert.match(handoff.url, /^https:\/\/wa\.me\/447700900123\?text=/)
  const command = pairingCode(handoff)
  assert.match(command, /^LINK [a-f0-9]{64}$/)
  const prefix = channel === 'sms' ? '+' : 'whatsapp:+'
  const inbound = (body, from = phone, valid = true, to = '447700900123') => {
    const fields = { Body: body, From: prefix + from, To: prefix + to }
    const payload = Object.keys(fields).sort().reduce((value, key) => value + key + fields[key], origin + '/webhooks/twilio')
    const signature = createHmac('sha1', twilioAuthToken).update(payload).digest('base64')
    return fetch(base + '/webhooks/twilio', { method: 'POST',
      headers: { 'X-Twilio-Signature': valid ? signature : 'invalid' }, body: new URLSearchParams(fields) })
  }
  assert.equal((await inbound(command, phone, false)).status, 403)
  assert.equal((await inbound(command, phone, true, '447700900999')).status, 403)
  assert.match(await (await inbound(command, '447700900555')).text(), /could not be completed/)
  assert.match(await (await inbound(command)).text(), /linked to Kash8/)
  assert.match(await (await inbound(command)).text(), /could not be completed/)
  assert.equal((await (await request('/me', { cookie })).json()).whatsappLinked, true)
  assert.equal((await (await request('/me', { cookie: other })).json()).whatsappLinked, false)
  assert.match(await (await inbound('what is my balance')).text(), /signed-in Kash8 dashboard/)
  assert.equal((await request('/whatsapp', { method: 'DELETE', cookie })).status, 200)
  assert.equal((await (await request('/me', { cookie })).json()).whatsappLinked, false)
  const pending = pairingCode(await (await pair()).json())
  assert.equal((await request('/logout', { cookie, method: 'POST' })).status, 200)
  assert.equal((await request('/me', { cookie })).status, 401)
  assert.match(await (await inbound(pending)).text(), /could not be completed/)
  assert.equal((await request('/login', { method: 'POST', body: { email: 'first@example.com', password: 'sample-password-12345' } })).status, 200)
})

test('registration is closed by default', async (t) => {
  const origin = 'http://localhost:3000'
  const server = createWeb({ origin, database: ':memory:' })
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/signup`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'first@example.com', password: 'sample-password-12345' }),
  })
  assert.equal(response.status, 403)
})

test('Sendblue uses the name and records of the workspace linked from the website', async (t) => {
  const origin = 'https://kash8.example'
  const tester = '+447700900444'
  const line = '+15550000001'
  const secret = 's'.repeat(32)
  const deliveries = []
  const server = createWeb({
    origin, database: ':memory:', allowSignup: true,
    sendblueEnv: { SENDBLUE_API_KEY: 'key', SENDBLUE_API_SECRET: 'secret', SENDBLUE_WEBHOOK_SECRET: secret,
      SENDBLUE_NUMBER: line, SENDBLUE_TESTER: tester },
    sendblueFetch: async (_url, options) => {
      deliveries.push(JSON.parse(options.body).content)
      return Response.json({ status: 'QUEUED' })
    },
  })
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  let cookie
  const post = (path, data) => fetch(base + path, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
    body: JSON.stringify(data),
  })
  const registration = await post('/api/signup', { email: 'owner@example.com', password: 'example-password-123' })
  cookie = registration.headers.get('set-cookie').split(';')[0]
  const personal = await (await post('/api/workspaces', { kind: 'personal', name: 'Filippo', currency: 'GBP' })).json()
  const company = await (await post('/api/workspaces', { kind: 'company', name: 'Efficiencii', currency: 'GBP' })).json()
  const api = (workspace) => '/api/workspaces/' + workspace.id
  const pair = async (workspace) => (await (await post(api(workspace) + '/whatsapp', { phone: tester.slice(1) })).json()).code
  let id = 0
  const inbound = async (message) => {
    const result = await fetch(base + '/webhooks/sendblue', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'sb-signing-secret': secret }, body: JSON.stringify({
        is_outbound: false, status: 'RECEIVED', message_type: 'message', service: 'iMessage',
        from_number: tester, to_number: line, sendblue_number: line, content: message,
        message_handle: 'event-' + ++id, date_sent: new Date().toISOString(),
      }) })
    assert.equal(result.status, 204)
    return deliveries.at(-1)
  }
  await post(api(personal) + '/entries', { kind: 'expense', name: 'Dinner', category: 'Dining',
    amount: 5800, day: new Date().toISOString().slice(0, 10) })
  assert.match(await inbound(await pair(personal)), /^Hi Filippo\./)
  const personalReply = await inbound('How much did I spend on dining?')
  assert.match(personalReply, /^Hi Filippo\..*£58\.00/)
  const save = personalReply.match(/SAVE [a-f0-9]{24}/)[0]
  assert.match(await inbound(save), /^Hi Filippo\. Saved to Insights/)
  assert.match(await inbound(save), /Saved to Insights/)
  const saved = await (await fetch(base + api(personal) + '/insights', { headers: { cookie } })).json()
  assert.equal(saved.length, 1)
  assert.equal(saved[0].answer, personalReply.split('\n\n')[0])
  assert.match(await inbound(await pair(company)), /^Hi Efficiencii\./)
  assert.match(await inbound(save), /belongs to another workspace/)
  const companyInsights = await (await fetch(base + api(company) + '/insights', { headers: { cookie } })).json()
  assert.deepEqual(companyInsights, [])
  const companyReply = await inbound('What was our net profit?')
  assert.match(companyReply, /^Hi Efficiencii\..*complete accounting records.*no cash inflows or outflows/)
  assert.doesNotMatch(companyReply, /£58\.00|Filippo/)
  await post(api(company) + '/profile', { name: 'Efficiencii Studio' })
  assert.match(await inbound('Cash flow'), /^Hi Efficiencii Studio\./)
  await inbound('STOP')
  assert.match(await inbound('Cash flow'), /Sign in to Kash8/)
})

test('Tink Demo Bank imports once into the initiating workspace and can be removed', async (t) => {
  const origin = 'https://kash8.example'
  let pages = 0
  const day = new Date().toISOString().slice(0, 10)
  const server = createWeb({ origin, database: ':memory:', allowSignup: true, tink: {
    link: 'https://link.tink.com/1.0/transactions/connect-accounts?client_id=demo-app&market=GB&input_provider=gb-demo',
    secret: 'demo-secret',
    async fetchImpl(url, options) {
      if (url.endsWith('/oauth/token')) {
        assert.equal(options.body.get('grant_type'), 'authorization_code')
        return Response.json({ access_token: 'short-lived-token' })
      }
      assert.equal(options.headers.authorization, 'Bearer short-lived-token')
      pages++
      const row = { id: 'transfer-1', status: 'BOOKED',
        amount: { currencyCode: 'GBP', value: { scale: 2, unscaledValue: '-2850' } },
        dates: { booked: day }, descriptions: { display: 'Demo lunch' } }
      return url.includes('pageToken')
        ? Response.json({ transactions: [row, { ...row, id: 'pending', status: 'PENDING' }] })
        : Response.json({ transactions: [row], nextPageToken: 'next' })
    },
  } })
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  const request = (path, method = 'GET', cookie, body) => fetch(base + '/api' + path, {
    method, headers: { origin, ...(cookie && { cookie }), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  async function signup(email) {
    const result = await request('/signup', 'POST', undefined, { email, password: 'long-test-password-123' })
    return result.headers.get('set-cookie').split(';')[0]
  }
  const owner = await signup('owner@example.com')
  const other = await signup('other@example.com')
  const { id } = await (await request('/workspaces', 'POST', owner,
    { kind: 'personal', name: 'Filippo', currency: 'GBP' })).json()
  const path = '/workspaces/' + id
  const { url } = await (await request(path + '/tink', 'POST', owner)).json()
  const params = new URL(url).searchParams
  assert.equal(params.get('redirect_uri'), origin + '/tink/return')
  const data = { state: params.get('state'), code: 'demo-code' }
  assert.equal((await request('/tink/complete', 'POST', other, data)).status, 400)
  assert.equal((await request('/tink/complete', 'POST', owner, data)).status, 200)
  assert.equal((await request('/tink/complete', 'POST', owner, data)).status, 400)
  assert.equal(pages, 2)
  const summary = await (await request(path, 'GET', owner)).json()
  assert.equal(summary.expense, 2850)
  assert.equal(summary.entries.length, 1)
  const reply = await (await request(path + '/ask', 'POST', owner, { question: 'How much did I spend?' })).json()
  assert.match(reply.answer, /^Hi Filippo\..*£28\.50.*Demo Bank/)
  assert.equal((await request(path + '/tink', 'DELETE', owner)).status, 200)
  assert.equal((await (await request(path, 'GET', owner)).json()).expense, 0)
})

test('a pilot invitation creates only its intended account with public signup closed', async (t) => {
  const origin = 'https://kash8.example'
  const email = 'tester@example.com'
  const code = 'a'.repeat(64)
  const server = createWeb({ origin, database: ':memory:', pilotEmail: email, pilotCode: code })
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/api'
  const config = async () => (await fetch(base + '/config')).json()
  const auth = (path, address, inviteCode) => fetch(base + path, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: address, password: 'secure-test-password', inviteCode }),
  })
  assert.deepEqual(await config(), { allowSignup: false, pilotInvitation: true })
  assert.equal((await auth('/signup', 'other@example.com', code)).status, 403)
  assert.equal((await auth('/signup', email, 'b'.repeat(64))).status, 403)
  assert.equal((await auth('/signup', email, code)).status, 200)
  assert.equal((await auth('/signup', email, code)).status, 409)
  assert.deepEqual(await config(), { allowSignup: false, pilotInvitation: false })
  assert.equal((await auth('/login', email)).status, 200)
})
