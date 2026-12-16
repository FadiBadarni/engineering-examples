import { mock } from 'node:test'
import { Store, Hono, WebhookDispatcher, authMiddleware, createApiErrorHandler,
  createErrorHandler, type AppEnv, type TokenMap } from '@emulators/core'
import { getResendStore, resendPlugin } from '@emulators/resend'

// Deliberately no socket, upstream account, environment lookup or registered webhook.
// Run the driver in a dedicated test process. Only the provider clock is virtual.
const origin = 'https://fixture.invalid'
const token = 're_offline'
const epoch = Date.UTC(2026, 0, 1)
let usingClock = false

export type Reply = {status: number, id: string | null}

export function createMailbox() {
  if (usingClock) throw new Error('Only one mailbox can own this virtual clock at a time')
  const store = new Store()
  const app = new Hono<AppEnv>()
  const tokens: TokenMap = new Map([[token,{login:'local@example.invalid', id:1, scopes:[]}]])
  app.onError(createApiErrorHandler())
  app.use('*', createErrorHandler())
  app.use('*', authMiddleware(tokens))
  resendPlugin.register(app, store, new WebhookDispatcher(), origin, tokens)
  let current = 0
  let closed = false
  mock.timers.enable({apis:['Date'], now:epoch})
  usingClock = true
  return {
    async send(time: number, key:string, subject = 'Your reservation receipt'):Promise<Reply> {
      if (closed) throw new Error('Mailbox is closed')
      if (!Number.isSafeInteger(time) || time < current || time > 366 * 86_400_000) {
        throw new RangeError('Time must advance in whole milliseconds within one year')
      }
      current = time
      mock.timers.setTime(epoch + time)
      const response = await app.request(origin + '/emails', {
        method:'POST',
        headers:{Authorization:'Bearer ' + token, 'Content-Type':'application/json','Idempotency-Key':key},
        body:JSON.stringify({from:'shop@example.invalid',to:'guest@example.invalid',subject,text:'Reservation 17'})
      })
      const payload:unknown = await response.json()
      const id = payload && typeof payload === 'object' && 'id' in payload && typeof payload.id === 'string' ? payload.id : null
      if (response.ok && !id) throw new Error('Accepted response missing a receipt ID')
      return {status: response.status, id}
    },
    ids() {
      return getResendStore(store).emails.all().map(record => record.uuid)
    },
    close() {
      if (closed) return
      mock.timers.reset()
      closed = true
      usingClock = false
    }
  }
}
export type Mailbox = ReturnType<typeof createMailbox>
