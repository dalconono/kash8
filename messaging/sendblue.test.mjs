import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createSendbluePilot } from './sendblue.mjs'

test('Sendblue pilot replies once to a verified test contact and ignores other messages', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const line = '+15550000001'
  const tester = '+447700900001'
  const secret = 's'.repeat(32)
  let calls = 0
  const receive = createSendbluePilot({
    db, env: { SENDBLUE_API_KEY: 'key', SENDBLUE_API_SECRET: 'api-secret',
      SENDBLUE_WEBHOOK_SECRET: secret, SENDBLUE_NUMBER: line, SENDBLUE_TESTER: tester },
    fetchImpl: async (url, options) => {
      calls++
      assert.equal(url, 'https://api.sendblue.com/api/send-message')
      const body = JSON.parse(options.body)
      assert.equal(body.number, tester)
      assert.equal(body.from_number, line)
      assert.match(body.content, /Sample data/)
      return Response.json({ status: 'QUEUED' })
    },
  })
  const event = { is_outbound: false, status: 'RECEIVED', message_type: 'message', service: 'iMessage',
    from_number: tester, sendblue_number: line, to_number: line, content: 'DINNER',
    message_handle: 'id-1', date_sent: new Date().toISOString() }
  assert.equal(await receive('wrong', () => assert.fail('Read unauthenticated event')), 403)
  for (const change of [{ from_number: line }, { group_id: 'group' }, { is_outbound: true }, { content: 'STOP' }]) {
    assert.equal(await receive(secret, async () => ({ ...event, ...change })), 204)
  }
  assert.equal(calls, 0)
  assert.deepEqual(await Promise.all([receive(secret, async () => event), receive(secret, async () => event)]), [204, 204])
  assert.equal(calls, 1)
})
