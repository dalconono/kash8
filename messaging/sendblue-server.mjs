import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { createSendbluePilot } from './sendblue.mjs'

process.umask(0o077)
const port = Number(process.env.PORT || 3000)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.')

const db = new DatabaseSync(process.env.SENDBLUE_DB || 'sendblue-pilot.sqlite')
const receive = createSendbluePilot({ env: process.env, db })

const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('X-Content-Type-Options', 'nosniff')
  if (request.method === 'GET' && request.url === '/healthz') {
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ status: 'ok', configured: Boolean(receive) }))
    return
  }
  if (request.url !== '/webhooks/sendblue') return response.writeHead(404).end()
  if (request.method !== 'POST') return response.writeHead(405, { Allow: 'POST' }).end()
  if (!receive) return response.writeHead(503).end()
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') return response.writeHead(415).end()

  try {
    const status = await receive(request.headers['sb-signing-secret'], async () => {
      const chunks = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > 8192) throw new Error('Request too large.')
        chunks.push(chunk)
      }
      const event = JSON.parse(Buffer.concat(chunks))
      if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('Invalid event.')
      return event
    })
    response.writeHead(status).end()
  } catch {
    response.writeHead(400).end()
  }
})
server.listen(port, '0.0.0.0')
server.on('close', () => db.close())
