import { createServer } from 'node:http'
import { createHash, randomBytes, scrypt as derive, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { verify as verifyTwilio } from '../messaging/worker.mjs'
import { createSendbluePilot } from '../messaging/sendblue.mjs'
import spending from '../banking/spending.cjs'
import { greeting, workspaceReply } from '../messaging/workspace-replies.mjs'
import { createTinkDemo } from '../banking/tink-demo.mjs'
import { purchaseDecision } from '../banking/purchase-decision.mjs'

const scrypt = promisify(derive)
const token = () => randomBytes(32).toString('hex')
const digest = (value) => createHash('sha256').update(value).digest('hex')
const sessionLength = 8 * 60 * 60 * 1000
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/tink/return', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/kash8-logo.png', ['kash8-logo.png', 'image/png']],
  ['/style.css', ['style.css', 'text/css']],
])

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function fail(status, message) {
  throw new HttpError(status, message)
}

function amount(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 100_000_000_000) {
    fail(400, 'Enter a valid amount in minor units.')
  }
  return value
}

function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) fail(400, 'Enter a name of up to 100 characters.')
  return value.trim()
}

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(400, 'Enter a valid date.')
  const parsed = new Date(value)
  if (Number.isNaN(+parsed) || parsed.toISOString().slice(0, 10) !== value) fail(400, 'Enter a valid date.')
  return value
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 8192) fail(413, 'Request too large.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, 'Use JSON.')
  const body = await readBody(request)
  let result
  try { result = JSON.parse(body) } catch { fail(400, 'Invalid JSON.') }
  if (!result || typeof result !== 'object' || Array.isArray(result)) fail(400, 'Invalid request.')
  return result
}

export function createWeb({ origin, database, whatsapp = '', sms = '', twilioAuthToken = '', sendblueEnv = {}, sendblueFetch = fetch, allowSignup = false, pilotEmail = '', pilotCode = '', tink = {} }) {
  const inviteEmail = pilotEmail.trim().toLowerCase()
  if ((pilotEmail || pilotCode) && (allowSignup || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inviteEmail) ||
      !/^[a-f0-9]{64}$/.test(pilotCode))) {
    throw new Error('Configure a pilot email and a random 64-character hex code with public signup closed.')
  }
  const tinkDemo = createTinkDemo({ ...tink, origin })
  const url = new URL(origin)
  const secure = url.protocol === 'https:'
  if (url.origin !== origin || (!secure && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))) {
    throw new Error('Configure an HTTPS origin or a loopback development origin.')
  }
  const imessage = secure && Boolean(sendblueEnv.SENDBLUE_NUMBER) && !sms && !whatsapp
  if (sms && whatsapp) throw new Error('Configure one messaging sender per deployment.')
  const channel = imessage ? 'imessage' : sms ? 'sms' : 'whatsapp'
  const sender = imessage ? sendblueEnv.SENDBLUE_NUMBER.slice(1) : sms || whatsapp
  if (sender && !/^[1-9]\d{7,14}$/.test(sender)) throw new Error('Use an international sender number with digits only.')
  const messagingReady = Boolean(sender && secure && (imessage || twilioAuthToken))
  const links = channel + '_links'
  const pairings = channel + '_pairings'
  const channelLabel = imessage ? 'iMessage' : sms ? 'SMS' : 'WhatsApp'
  const cookieName = secure ? '__Host-kash8' : 'kash8-dev'
  const cookie = (value, age) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`
  const db = new DatabaseSync(database)
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, password TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (key TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL CHECK(kind IN ('personal','company')),
      name TEXT NOT NULL, currency TEXT NOT NULL, budget INTEGER NOT NULL DEFAULT 0, reserve INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_personal ON workspaces(owner) WHERE kind = 'personal';
    CREATE TABLE IF NOT EXISTS entries (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('income','expense','bill','invoice','transfer')),
      name TEXT NOT NULL, category TEXT NOT NULL, amount INTEGER NOT NULL, day TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ${links} (
      owner TEXT PRIMARY KEY REFERENCES users(id), phone TEXT UNIQUE NOT NULL, workspace TEXT NOT NULL REFERENCES workspaces(id)
    );
    CREATE TABLE IF NOT EXISTS ${pairings} (
      owner TEXT PRIMARY KEY REFERENCES users(id), phone TEXT NOT NULL,
      workspace TEXT NOT NULL REFERENCES workspaces(id), challenge TEXT UNIQUE NOT NULL,
      session TEXT NOT NULL REFERENCES sessions(key) ON DELETE CASCADE, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tink_attempts (
      state TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(key) ON DELETE CASCADE,
      workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS insights (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      answer TEXT NOT NULL, created INTEGER NOT NULL, saved INTEGER
    );
    CREATE INDEX IF NOT EXISTS insights_workspace ON insights(workspace, saved);
    CREATE INDEX IF NOT EXISTS entries_workspace_day ON entries(workspace, day);
  `)
  const sendblue = secure ? createSendbluePilot({ env: sendblueEnv, db, fetchImpl: sendblueFetch, ...(imessage && { answer: answerMessage }) }) : null
  const attempts = new Map()
  let pendingAuth = 0
  const cleanup = setInterval(() => {
    const now = Date.now()
    db.prepare('DELETE FROM insights WHERE saved IS NULL AND created < ?').run(now - 900_000)
    db.prepare('DELETE FROM tink_attempts WHERE (expires>=0 AND expires<=?) OR (expires<0 AND expires>=?)').run(now, -now + 600_000)
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now)
    db.prepare(`DELETE FROM ${pairings} WHERE expires <= ?`).run(now)
    for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key)
  }, 60_000).unref()
  const owned = (id, owner) => {
    const workspace = db.prepare('SELECT id,kind,name,currency,budget,reserve FROM workspaces WHERE id=? AND owner=?').get(id, owner)
    if (!workspace) fail(404, 'Workspace not found.')
    return workspace
  }

  async function authenticate(request, response, action, payload) {
    if (action === '/api/signup' && !allowSignup && !inviteEmail) fail(403, 'Registration is closed.')
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : ''
    const password = payload.password
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        typeof password !== 'string' || password.length < 12 || password.length > 128) {
      fail(400, 'Enter a valid email and a password of 12 to 128 characters.')
    }
    const now = Date.now()
    const ip = request.socket.remoteAddress || 'unknown'
    const keys = [`email:${email}`, `ip:${ip}`]
    if (attempts.size >= 10_000 || pendingAuth >= 8) fail(429, 'Try again shortly.')
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      let entry = attempts.get(key)
      if (!entry || entry.until <= now) entry = { until: now + 15 * 60_000, count: 0 }
      if (++entry.count > (i === 0 ? 8 : 40)) fail(429, 'Too many attempts. Try again later.')
      attempts.set(key, entry)
    }
    const user = db.prepare('SELECT * FROM users WHERE email=?').get(email)
    const signingUp = action === '/api/signup'
    if (signingUp && !allowSignup) {
      const code = payload.inviteCode
      if (!inviteEmail || email !== inviteEmail || typeof code !== 'string' || !/^[a-f0-9]{64}$/.test(code) ||
          !timingSafeEqual(Buffer.from(digest(code), 'hex'), Buffer.from(digest(pilotCode), 'hex'))) {
        fail(403, 'Registration is closed or the invitation is invalid.')
      }
    }
    const salt = signingUp ? token() : user?.salt ?? 'kash8-missing-user'
    pendingAuth++
    let hash
    try { hash = await scrypt(password, salt, 64) } finally { pendingAuth-- }
    const oldKey = /^([a-f0-9]{64})$/.exec((request.headers.cookie ?? '').split('; ').find((part) => part.startsWith(cookieName + '='))?.split('=')[1] ?? '')?.[1]
    const id = signingUp ? token() : user?.id
    if (signingUp) {
      if (!db.prepare('INSERT OR IGNORE INTO users VALUES (?,?,?,?)').run(id, email, salt, hash.toString('hex')).changes) {
        fail(409, 'Unable to create an account. Try signing in.')
      }
    } else if (!user || !timingSafeEqual(hash, Buffer.from(user.password, 'hex'))) {
      fail(401, 'Email or password incorrect.')
    }
    if (oldKey) db.prepare('DELETE FROM sessions WHERE key=?').run(digest(oldKey))
    const session = token()
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(session), id, now + sessionLength)
    response.setHeader('Set-Cookie', cookie(session, sessionLength / 1000))
    return { email }
  }

  function scopeSummary(workspace, period) {
    const today = new Date().toISOString().slice(0, 10)
    const window = period ? spending.reportingWindow(period, today)
      : { start: today.slice(0, 7) + '-01', endExclusive: new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10) }
    const month = period === 'yesterday' ? window.start : window.start.slice(0, 7)
    const entries = db.prepare('SELECT id,kind,name,category,amount,day FROM entries WHERE workspace=? ORDER BY day DESC, rowid DESC LIMIT 100').all(workspace.id)
    const totals = Object.fromEntries(db.prepare(`
      SELECT kind, SUM(amount) AS total FROM entries WHERE workspace=?
      AND ((kind IN ('bill','invoice')) OR (day >= ? AND day < ?))
      GROUP BY kind`).all(workspace.id, window.start, window.endExclusive).map(({ kind, total }) => [kind, total]))
    const income = totals.income ?? 0
    const expense = totals.expense ?? 0
    return { workspace, entries, month, income, expense, net: income - expense, bills: totals.bill ?? 0,
      invoices: totals.invoice ?? 0, left: workspace.budget - expense,
      categories: db.prepare(`SELECT category, SUM(amount) AS total FROM entries WHERE workspace=?
        AND kind='expense' AND day >= ? AND day < ? GROUP BY category ORDER BY total DESC`).all(workspace.id, window.start, window.endExclusive) }
  }

  function answerQuestion(workspace, question) {
    const period = /\blast month\b/i.test(question) ? 'last-month' : /\byesterday\b/i.test(question) ? 'yesterday' : undefined
    const answer = workspaceReply({ ...scopeSummary(workspace, period), period }, question)
    const hasDemo = db.prepare("SELECT 1 FROM entries WHERE workspace=? AND id LIKE 'tink-demo:%' LIMIT 1").get(workspace.id)
    return hasDemo ? answer + ' This workspace includes Tink Demo Bank data.' : answer
  }

  function offerInsight(workspace, question) {
    const answer = answerQuestion(workspace, question)
    const id = randomBytes(12).toString('hex')
    db.prepare('INSERT INTO insights (id,workspace,answer,created) VALUES (?,?,?,?)')
      .run(id, workspace.id, answer, Date.now())
    return { id, answer }
  }

  function saveInsight(workspace, id) {
    const now = Date.now()
    return Boolean(db.prepare(`
      UPDATE insights SET saved=COALESCE(saved,?) WHERE id=? AND workspace=?
      AND (saved IS NOT NULL OR created>=?)
    `).run(now, id, workspace.id, now - 900_000).changes)
  }

  function answerMessage(body, phone) {
    const challenge = /^LINK ([a-f0-9]{64})$/i.exec(body)?.[1]?.toLowerCase()
    let reply
    if (challenge) {
      const pairing = db.prepare(`
        DELETE FROM ${pairings} WHERE challenge=? AND phone=? AND expires>?
        AND session IN (SELECT key FROM sessions WHERE expires>?) RETURNING owner,phone,workspace
      `).get(digest(challenge), phone, Date.now(), Date.now())
      const result = pairing && db.prepare(`
        INSERT OR IGNORE INTO ${links} (owner,phone,workspace) VALUES (?,?,?)
        ON CONFLICT(owner) DO UPDATE SET phone=excluded.phone, workspace=excluded.workspace
        WHERE NOT EXISTS (SELECT 1 FROM ${links} WHERE phone=excluded.phone AND owner<>excluded.owner)
      `).run(pairing.owner, pairing.phone, pairing.workspace)
      reply = result?.changes ? greeting(owned(pairing.workspace, pairing.owner)) + ' You’re linked to Kash8. Ask me for a spending summary or check what’s due.' : 'This link could not be completed. Start again from Kash8.'
    } else if (/^(stop|unlink|disconnect)$/i.test(body)) {
      const link = db.prepare(`DELETE FROM ${links} WHERE phone=? RETURNING owner`).get(phone)
      if (link) db.prepare(`DELETE FROM ${pairings} WHERE owner=?`).run(link.owner)
      reply = channelLabel + ' disconnected from Kash8.'
    } else {
      const linked = db.prepare(`SELECT owner,workspace FROM ${links} WHERE phone=?`).get(phone)
      if (!linked) return 'Sign in to Kash8 to link this chat: ' + origin
      const workspace = owned(linked.workspace, linked.owner)
      if (!imessage) return greeting(workspace) + ' Open your signed-in Kash8 dashboard to view your finances: ' + origin
      const save = /^SAVE ([a-f0-9]{24})$/i.exec(body)
      if (save) {
        return greeting(workspace) + (saveInsight(workspace, save[1].toLowerCase())
          ? ' Saved to Insights in this workspace.'
          : ' That save code has expired or belongs to another workspace. Ask me again for a fresh answer.')
      }
      if (body.length > 500) return greeting(workspace) + ' Can you send that in 500 characters or fewer?'
      const { id, answer } = offerInsight(workspace, body)
      reply = answer + '\n\nTo keep this answer, text SAVE ' + id + ' within 15 minutes.'
    }
    return reply
  }

  async function inboundMessage(request) {
    if (!messagingReady || imessage) fail(503, 'Messaging unavailable.')
    if (request.method !== 'POST') fail(405, 'Method not allowed.')
    if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') fail(415, 'Use form encoding.')
    const fields = new URLSearchParams(await readBody(request))
    if (new Set(fields.keys()).size !== fields.size ||
        !await verifyTwilio(origin + '/webhooks/twilio', fields, request.headers['x-twilio-signature'], twilioAuthToken)) {
      fail(403, 'Webhook signature denied.')
    }
    const prefix = sms ? '+' : 'whatsapp:+'
    const from = fields.get('From') ?? ''
    const phone = from.startsWith(prefix) && /^[1-9]\d{7,14}$/.test(from.slice(prefix.length)) ? from.slice(prefix.length) : ''
    if (!phone || fields.get('To') !== prefix + sender) fail(403, 'Wrong sender or destination.')
    // The configured receiving number and channel must both match the verified webhook.
    const body = (fields.get('Body') ?? '').trim()
    const reply = answerMessage(body, phone)
    const escaped = reply.replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char])
    return '<Response><Message>' + escaped + '</Message></Response>'
  }

  async function route(request, response, path) {
    const method = request.method
    if (method !== 'GET' && request.headers.origin !== origin) fail(403, 'Request origin denied.')
    if (method === 'POST' && ['/api/signup', '/api/login'].includes(path)) {
      return authenticate(request, response, path, await readJson(request))
    }
    if (method === 'GET' && path === '/api/config') return { allowSignup, pilotInvitation: Boolean(inviteEmail && !db.prepare('SELECT 1 FROM users WHERE email=?').get(inviteEmail)) }
    const rawCookie = (request.headers.cookie ?? '').split(/;\s*/).find((part) => part.startsWith(cookieName + '='))?.split('=')[1]
    const sessionKey = /^[a-f0-9]{64}$/.test(rawCookie ?? '') ? digest(rawCookie) : ''
    const user = db.prepare('SELECT users.id,users.email FROM sessions JOIN users ON users.id=sessions.owner WHERE key=? AND expires>?')
      .get(sessionKey, Date.now())
    if (!user) fail(401, 'Sign in to continue.')
    if (method === 'POST' && path === '/api/logout') {
      db.prepare('DELETE FROM sessions WHERE key=?').run(sessionKey)
      response.setHeader('Set-Cookie', cookie('', 0))
      return {}
    }
    if (method === 'GET' && path === '/api/me') {
      return { tinkDemoReady: Boolean(tinkDemo), email: user.email, messagingChannel: channel, whatsappReady: messagingReady, whatsappLinked: Boolean(db.prepare(`SELECT 1 FROM ${links} WHERE owner=?`).get(user.id)), workspaces: db.prepare('SELECT id,kind,name,currency FROM workspaces WHERE owner=? ORDER BY kind DESC,name').all(user.id) }
    }
    if (method === 'DELETE' && path === '/api/whatsapp') {
      db.prepare(`DELETE FROM ${pairings} WHERE owner=?`).run(user.id)
      db.prepare(`DELETE FROM ${links} WHERE owner=?`).run(user.id)
      return {}
    }
    if (method === 'POST' && path === '/api/workspaces') {
      const body = await readJson(request)
      if (!['personal', 'company'].includes(body.kind) || !['GBP', 'EUR', 'USD'].includes(body.currency)) fail(400, 'Choose a workspace type and currency.')
      const name = body.kind === 'personal' && body.name === undefined ? 'Personal' : label(body.name)
      const id = token()
      if (!db.prepare('INSERT OR IGNORE INTO workspaces (id,owner,kind,name,currency) VALUES (?,?,?,?,?)')
        .run(id, user.id, body.kind, name, body.currency).changes) fail(409, 'You already have a Personal workspace.')
      return owned(id, user.id)
    }
    if (method === 'POST' && path === '/api/tink/complete') {
      if (!tinkDemo) fail(503, 'Tink Demo Bank is unavailable.')
      const { state, code } = await readJson(request)
      if (typeof state !== 'string' || !/^[a-f0-9]{64}$/.test(state) ||
          typeof code !== 'string' || !code || code.length > 1024) fail(400, 'Invalid Demo Bank return.')
      const attempt = db.prepare('UPDATE tink_attempts SET expires=-? WHERE state=? AND session=? AND expires>? RETURNING workspace')
        .get(Date.now(), digest(state), sessionKey, Date.now())
      if (!attempt) fail(400, 'Start a new Demo Bank connection from Accounts.')
      const workspace = owned(attempt.workspace, user.id)
      let rows
      try { rows = await tinkDemo.transactions(code, workspace.currency) }
      catch { fail(502, 'Tink could not finish the import. Start again from Accounts.') }
      if (!db.prepare('SELECT 1 FROM sessions WHERE key=? AND expires>?').get(sessionKey, Date.now())) fail(401, 'Sign in to continue.')
      if (!db.prepare('DELETE FROM tink_attempts WHERE state=? AND session=? AND expires<0').run(digest(state), sessionKey).changes) {
        fail(409, 'That import was cancelled. Start again from Accounts.')
      }
      const insert = db.prepare('INSERT INTO entries VALUES (?,?,?,?,?,?,?)')
      db.exec('BEGIN')
      try {
        db.prepare("DELETE FROM entries WHERE workspace=? AND id LIKE 'tink-demo:%'").run(workspace.id)
        for (const row of rows) insert.run('tink-demo:' + digest(workspace.id + row.id),
          workspace.id, row.kind, row.name, 'Demo Bank · Uncategorized', row.amount, row.day)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return { workspace: workspace.id, imported: rows.length }
    }
    const match = /^\/api\/workspaces\/([a-f0-9]{64})(?:\/(settings|entries|purchase|whatsapp|ask|profile|insights|tink)(?:\/([a-f0-9]{24}|[a-f0-9]{64}|tink-demo:[a-f0-9]{64}))?)?$/.exec(path)
    if (!match) fail(404, 'Unknown endpoint.')
    const [, workspaceId, resource, entryId] = match
    const workspace = owned(workspaceId, user.id)
    if (method === 'GET' && !resource) return scopeSummary(workspace)
    if (resource === 'tink' && !entryId) {
      if (!tinkDemo) fail(503, 'Tink Demo Bank is unavailable.')
      if (method === 'POST') {
        const state = token()
        db.prepare('DELETE FROM tink_attempts WHERE session=? OR workspace=?').run(sessionKey, workspace.id)
        db.prepare('INSERT INTO tink_attempts VALUES (?,?,?,?)').run(digest(state), sessionKey,
          workspace.id, Date.now() + 10 * 60_000)
        return { url: tinkDemo.url(state) }
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM tink_attempts WHERE workspace=?').run(workspace.id)
        db.prepare("DELETE FROM entries WHERE workspace=? AND id LIKE 'tink-demo:%'").run(workspace.id)
        return {}
      }
    }
    if (resource === 'insights') {
      if (method === 'GET' && !entryId) return db.prepare(`
        SELECT id, answer, created, saved FROM insights WHERE workspace=? AND saved IS NOT NULL
        ORDER BY saved DESC LIMIT 100
      `).all(workspace.id)
      if (method === 'POST' && entryId && saveInsight(workspace, entryId)) return { saved: true }
      fail(404, 'Insight not found or expired.')
    }
    if (method === 'POST' && resource === 'whatsapp' && !entryId) {
      if (!messagingReady) fail(503, 'A Kash8 messaging sender has not been configured.')
      const { phone } = await readJson(request)
      if (typeof phone !== 'string' || !/^[1-9]\d{7,14}$/.test(phone)) fail(400, 'Enter your mobile number with its country code, digits only.')
      if (imessage && '+' + phone !== sendblueEnv.SENDBLUE_TESTER) fail(403, 'Use the verified Sendblue pilot number.')
      if (imessage && workspace.kind === 'personal' && workspace.name === 'Personal') fail(400, 'Add your preferred name in Settings before linking.')
      const challenge = token()
      db.prepare(`INSERT INTO ${pairings} VALUES (?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET
        phone=excluded.phone,workspace=excluded.workspace,challenge=excluded.challenge,
        session=excluded.session,expires=excluded.expires`)
        .run(user.id, phone, workspaceId, digest(challenge), sessionKey, Date.now() + 5 * 60_000)
      if (sms || imessage) return { url: `sms:+${sender}`, code: 'LINK ' + challenge }
      return { url: `https://wa.me/${whatsapp}?text=${encodeURIComponent('LINK ' + challenge)}` }
    }
    if (method === 'DELETE' && resource === 'entries' && entryId) {
      if (!db.prepare('DELETE FROM entries WHERE workspace=? AND id=?').run(workspaceId, entryId).changes) fail(404, 'Entry not found.')
      return scopeSummary(workspace)
    }
    if (method === 'PATCH' && resource === 'entries' && entryId) {
      const body = await readJson(request)
      const settledOn = date(body.settledOn)
      const today = new Date().toISOString().slice(0, 10)
      if (settledOn > today) fail(400, 'The payment date cannot be in the future.')
      const change = db.prepare(`
        UPDATE entries SET kind = CASE kind WHEN 'bill' THEN 'expense' ELSE 'income' END, day=?
        WHERE workspace=? AND id=? AND kind IN ('bill','invoice')
      `).run(settledOn, workspaceId, entryId)
      if (!change.changes) fail(404, 'Unpaid entry not found.')
      return scopeSummary(workspace)
    }
    if (method !== 'POST' || entryId) fail(405, 'Method not allowed.')
    const body = await readJson(request)
    if (resource === 'profile') {
      db.prepare('UPDATE workspaces SET name=? WHERE id=?').run(label(body.name), workspaceId)
      return owned(workspaceId, user.id)
    }
    if (resource === 'ask') {
      if (typeof body.question !== 'string' || !body.question.trim() || body.question.length > 500) fail(400, 'Enter a question of up to 500 characters.')
      return offerInsight(workspace, body.question)
    }
    if (resource === 'settings') {
      db.prepare('UPDATE workspaces SET budget=?,reserve=? WHERE id=?').run(amount(body.budget), amount(body.reserve), workspaceId)
      return owned(workspaceId, user.id)
    }
    if (resource === 'entries') {
      const types = ['income', 'expense', 'bill', 'transfer', ...(workspace.kind === 'company' ? ['invoice'] : [])]
      if (!types.includes(body.kind)) fail(400, 'Choose a valid entry type.')
      db.prepare('INSERT INTO entries VALUES (?,?,?,?,?,?,?)').run(token(), workspaceId, body.kind,
        label(body.name), label(body.category), amount(body.amount), date(body.day))
      return scopeSummary(workspace)
    }
    if (resource === 'purchase') {
      if (workspace.kind !== 'personal') fail(400, 'Purchase checks are available in Personal.')
      return purchaseDecision({ commitment: 'one-off', cash: amount(body.cash), bills: amount(body.bills),
        buffer: workspace.reserve, price: amount(body.price) })
    }
    fail(404, 'Unknown endpoint.')
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    if (secure) response.setHeader('Strict-Transport-Security', 'max-age=31536000')
    try {
      const path = new URL(request.url, origin).pathname
      if (path === '/healthz' && request.method === 'GET') {
        db.prepare('SELECT 1').get()
        response.setHeader('Content-Type', 'application/json')
        response.end('{"ok":true}')
        return
      }
      if (path === '/webhooks/sendblue') {
        if (!sendblue) fail(503, 'Messaging unavailable.')
        if (request.method !== 'POST') fail(405, 'Method not allowed.')
        response.statusCode = await sendblue(request.headers['sb-signing-secret'], () => readJson(request))
        response.end()
        return
      }
      if (path === '/webhooks/twilio') {
        const xml = await inboundMessage(request)
        response.setHeader('Content-Type', 'application/xml; charset=utf-8')
        response.end(xml)
        return
      }
      const asset = request.method === 'GET' && assets.get(path)
      if (asset) {
        response.setHeader('Content-Type', asset[1])
        response.end(await readFile(new URL('public/' + asset[0], import.meta.url)))
        return
      }
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      response.end(JSON.stringify(await route(request, response, path)))
    } catch (error) {
      response.statusCode = error instanceof HttpError ? error.status : 500
      response.setHeader('Content-Type', 'application/json; charset=utf-8')
      response.end(JSON.stringify({ error: error instanceof HttpError ? error.message : 'An unexpected error occurred.' }))
    }
  })
  server.on('close', () => { clearInterval(cleanup); db.close() })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000)
  const renderOrigin = process.env.RENDER_EXTERNAL_URL
  const host = process.env.KASH8_WEB_HOST || (renderOrigin ? '0.0.0.0' : '127.0.0.1')
  process.umask(0o077)
  createWeb({ origin: process.env.KASH8_WEB_ORIGIN || renderOrigin || `http://127.0.0.1:${port}`,
    database: process.env.KASH8_WEB_DB || 'kash8.sqlite',
    whatsapp: process.env.KASH8_WHATSAPP_NUMBER,
    sms: process.env.KASH8_SMS_NUMBER,
    twilioAuthToken: process.env.TWILIO_AUTH_TOKEN,
    sendblueEnv: process.env,
    pilotEmail: process.env.KASH8_PILOT_EMAIL,
    pilotCode: process.env.KASH8_PILOT_CODE,
    tink: { link: process.env.TINK_DEMO_LINK, secret: process.env.TINK_CLIENT_SECRET },
    allowSignup: process.env.KASH8_ALLOW_SIGNUP === '1' }).listen(port, host, () => console.log(`Kash8 listening on ${host}:${port}`))
}
