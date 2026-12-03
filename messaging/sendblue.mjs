import { createHash, timingSafeEqual } from 'node:crypto'
import { replyTo } from './worker.mjs'

const hash = (text) => createHash('sha256').update(text).digest()
const phone = /^\+[1-9]\d{7,14}$/

export function createSendbluePilot({ env, db, fetchImpl = fetch, answer = replyTo }) {
  const { SENDBLUE_API_KEY: key, SENDBLUE_API_SECRET: apiSecret,
    SENDBLUE_WEBHOOK_SECRET: secret, SENDBLUE_NUMBER: line, SENDBLUE_TESTER: tester } = env
  if (![key, apiSecret, secret, line, tester].some(Boolean)) return null
  if (!key || !apiSecret || !secret || secret.length < 32 || !phone.test(line ?? '') ||
      !phone.test(tester ?? '') || line === tester) throw new Error('Configure all Sendblue pilot settings.')
  const expected = hash(secret)
  db.exec('CREATE TABLE IF NOT EXISTS sendblue_pilot_deliveries (id TEXT PRIMARY KEY, received INTEGER NOT NULL)')
  const claim = db.prepare('INSERT OR IGNORE INTO sendblue_pilot_deliveries VALUES (?,?)')
  const prune = db.prepare('DELETE FROM sendblue_pilot_deliveries WHERE received < ?')

  return async (header, readEvent) => {
    if (typeof header !== 'string' || !timingSafeEqual(expected, hash(header))) return 403
    const event = await readEvent()
    if (event.is_outbound !== false || event.status !== 'RECEIVED' || event.message_type !== 'message' ||
        event.service !== 'iMessage' || event.group_id || event.opted_out || event.from_number !== tester ||
        event.sendblue_number !== line || event.to_number !== line ||
        typeof event.content !== 'string' || !event.content.trim() ||
        typeof event.message_handle !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(event.message_handle)) return 204

    const message = event.content.trim()
    const optOut = /^(stop|unsubscribe|cancel|end|quit)$/i.test(message)
    if (optOut && answer === replyTo) return 204
    const now = Date.now()
    const sent = Date.parse(event.date_sent)
    if (!Number.isFinite(sent) || sent > now + 60_000 || sent < now - 86_400_000) return 204
    prune.run(now - 172_800_000)
    if (!claim.run(hash(event.message_handle).toString('hex'), now).changes) return 204

    // Never repeat an ambiguous outbound attempt automatically.
    try {
      const content = answer(optOut ? 'disconnect' : message, tester.slice(1))
      if (!content) return 204
      const response = await fetchImpl('https://api.sendblue.com/api/send-message', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json', 'sb-api-key-id': key, 'sb-api-secret-key': apiSecret },
        body: JSON.stringify({ number: tester, from_number: line, content }),
      })
      const result = response.ok ? await response.json() : null
      return result && !result.error_code && !['ERROR', 'FAILED', 'REJECTED'].includes(result.status) ? 204 : 502
    } catch {
      return 502
    }
  }
}
