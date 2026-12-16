import { LoopsClient } from 'loops'
import { strict as assert } from 'node:assert'
import { mock } from 'node:test'
import type { Action, Invoice, Output } from './handler.js'

export interface Wire {
  method: string
  path: string
  key: string | null
  body: Record<string, unknown>
}

const routes = new Set(['POST /api/v1/transactional','POST /api/v1/events/send','PUT /api/v1/contacts/update'])
let inUse = false

// Keep the real SDK's JSON serialization and headers. Replace its only transport
// within a dedicated serial test process. No credentials, real addresses or traffic.
export async function capture<T>(job: (writer: Output, requests: Wire[]) => Promise<T>): Promise<T> {
  if (inUse) throw new Error('Run captures sequentially')
  inUse = true
  const calls: Wire[] = []
  const client = new LoopsClient('offline-fixture')
  const fetchMock = mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const method = init?.method ?? 'GET'
    assert.equal(url.origin, 'https://app.loops.so')
    assert(routes.has(method+' '+url.pathname), 'Unexpected SDK route')
    assert.equal(typeof init?.body,'string')
    const body: unknown = JSON.parse(String(init?.body))
    assert(body !== null && typeof body === 'object' && 'email' in body)
    assert.equal(body.email, 'reader@example.invalid')
    const headers = new Headers(init?.headers)
    calls.push({method, path:url.pathname, key:headers.get('Idempotency-Key'), body})
    return Response.json({success:true, id:'fixture'})
  })
  const writer: Output = {
    async apply(action: Action, invoice: Invoice, key: string) {
      if (!inUse || globalThis.fetch !== fetchMock) throw new Error('No active recorder')
      assert.equal(invoice.email,'reader@example.invalid')
      const email = invoice.email
      const headers = {'Idempotency-Key':key}
      switch (action) {
        case 'mark-paying':
          await client.updateContact({email,properties:{subscriptionStatus:'Paying'}})
          break
        case 'start-sequence':
          await client.sendEvent({email, eventName:'paymentFailed',headers,
            contactProperties:{subscriptionStatus:'Failed'},
            eventProperties:{invoice:invoice.id}})
          break
        default:
          await client.sendTransactionalEmail({email, headers,
            transactionalId:action==='reminder' ? 'fixture-failed' : 'fixture-paid',
            dataVariables:{invoice:invoice.id}})
      }
    }
  }
  try {
    return await job(writer,calls)
  } finally {
    fetchMock.mock.restore()
    inUse = false
  }
}
