import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

// Simplified snapshots after verification, for a single-invoice USD fixture.
// Only invoice state can decide whether a failure is still actionable.
export type Invoice = Readonly<{
  account: string
  id: string
  email: string
  status: 'open' | 'paid' | 'void' | 'uncollectible'
  attempt: number
  remaining: number
}>

export type Notice = Readonly<{
  id: string
  created: number
  type: 'invoice.payment_failed' | 'invoice.paid'
  snapshot: Invoice
}>

export type Action = 'receipt' | 'mark-paying' | 'reminder' | 'start-sequence'
export type Mode = 'event-id' | 'recheck'
export type Result = 'handled' | 'duplicate' | 'obsolete' | 'ignored' | 'defer' | 'review'

export interface Output {
  apply(action: Action, invoice: Invoice, key: string): Promise<void>
}
export type ReadInvoice = (account: string, id: string) => Promise<Invoice | undefined>

function key(parts: readonly string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function decide(event: Notice, current: Invoice | undefined): 'send' | 'obsolete' | 'defer' {
  const expected = event.snapshot
  if (!current || current.account !== expected.account || current.id !== expected.id ||
      current.email !== expected.email || current.attempt < expected.attempt) return 'defer'

  if (event.type === 'invoice.paid') {
    return current.status === 'paid' && current.remaining === 0 ? 'send' : 'defer'
  }
  if (current.status !== 'open' || current.remaining === 0 || current.attempt > 1) return 'obsolete'
  if (current.remaining !== expected.remaining || current.remaining <= 0) return 'defer'
  return 'send'
}

/**
 * Serial replay. A delivery can be repeated with a different event ID.
 * Keep the provider-operation record separate from the inbound event ID.
 */
export class Replay {
  constructor(private db: DatabaseSync, private mode: Mode, private output: Output) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS handled (event_key TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS effects (effect_key TEXT PRIMARY KEY, confirmed INTEGER NOT NULL);
    `)
  }

  async handle(event: Notice, read: ReadInvoice): Promise<Result> {
    const invoice = event.snapshot
    if (!invoice.id || !invoice.email || !invoice.account || !event.id) return 'defer'
    const eventKey = key([invoice.account, event.id])
    if (this.db.prepare('SELECT 1 FROM handled WHERE event_key=?').get(eventKey)) return 'duplicate'
    const close = (result: Result): Result => {
      this.db.prepare('INSERT OR IGNORE INTO handled VALUES (?)').run(eventKey)
      return result
    }
    const isPaid = event.type === 'invoice.paid'
    if (!isPaid && invoice.attempt !== 1) return close('ignored')
    // An authenticated paid event already acted on is stronger evidence than
    // a stale read of an open invoice. Treat it as terminal in this fixture.
    if (!isPaid && this.mode === 'recheck') {
      const paidKey = key(['invoice-action-v1', invoice.account, invoice.id, 'receipt'])
      const paid = this.db.prepare('SELECT confirmed FROM effects WHERE effect_key=?').get(paidKey)
      if (paid) return paid.confirmed === 1 ? close('obsolete') : 'review'
    }
    const actions: Action[] = isPaid ? ['receipt','mark-paying'] : ['reminder','start-sequence']
    for (const action of actions) {
      // The comparison deliberately keeps the event-ID policy small. It has
      // the same successful side effects in arrival order as a snapshot consumer.
      if (this.mode === 'event-id') {
        await this.output.apply(action, invoice, event.id + (action === 'start-sequence' ? ':dunning' : ''))
        continue
      }
      const effect = key(['invoice-action-v1', invoice.account, invoice.id, action])
      const existing = this.db.prepare('SELECT confirmed FROM effects WHERE effect_key=?').get(effect)
      if (existing?.confirmed === 1) continue
      // A previous request may have been accepted just before a crash.
      // Do not automatically try it again after an unknown delay.
      if (existing) return 'review'
      const decision = decide(event, await read(invoice.account, invoice.id))
      if (decision === 'defer') return 'defer'
      if (decision === 'obsolete') return close('obsolete')

      const claim = this.db.prepare('INSERT OR IGNORE INTO effects VALUES (?,0)').run(effect)
      if (claim.changes !== 1) return 'review'
      try {
        await this.output.apply(action, invoice, effect)
      } catch {
        return 'review'
      }
      this.db.prepare('UPDATE effects SET confirmed=1 WHERE effect_key=?').run(effect)
    }
    return close('handled')
  }
}
