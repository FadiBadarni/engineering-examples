import { DatabaseSync } from 'node:sqlite'
import { capture, type Wire } from './capture.js'
import { Replay, type Mode, type Notice, type Invoice } from './handler.js'

export const base: Invoice = Object.freeze({
  account:'acct_A', id:'in_17', email:'reader@example.invalid', status:'open', attempt:1, remaining:4500
})
export const first: Notice = {id:'evt_A', created:1770000000, type:'invoice.payment_failed', snapshot:base}
export const second: Notice = {id:'evt_B', created:1770000001, type:'invoice.payment_failed', snapshot:{...base, attempt:2}}
export const paid: Notice = {id:'evt_C', created:1770000001, type:'invoice.paid',
  snapshot:{...base, status:'paid', attempt:2, remaining:0}}

// Generate permutations of a multiset without counting indistinguishable copies.
export function* schedules(counts: number[] = [2,2,2], prefix = ''): Generator<string> {
  let leaf = true
  for (const [i, count] of counts.entries()) {
    if (!count) continue
    leaf = false
    const rest = counts.slice()
    rest[i] = count - 1
    yield* schedules(rest, prefix + 'ABC'.charAt(i))
  }
  if (leaf) yield prefix
}

export function describe(w: Wire) {
  if (w.path.endsWith('transactional')) {
    if (w.body.transactionalId === 'fixture-failed') return 'request-reminder'
    if (w.body.transactionalId === 'fixture-paid') return 'request-receipt'
  }
  if (w.path.endsWith('events/send') && w.body.subscriptionStatus === 'Failed') return 'set-failed'
  if (w.path.endsWith('contacts/update') && w.body.subscriptionStatus === 'Paying') return 'set-paying'
  throw new Error('Unknown SDK operation')
}

// The second failure and payment occur in that order. A notice cannot
// arrive before its underlying event. Both may arrive long after it.
export type Timeline = Readonly<{
  order: string
  retryAt: number
  paidAt: number
}>

export function* histories(): Generator<Timeline> {
  for (const order of schedules()) {
    const firstB = order.indexOf('B')
    const firstC = order.indexOf('C')
    for (let retryAt = 0; retryAt <= Math.min(firstB, firstC); retryAt++) {
      for (let paidAt = retryAt; paidAt <= firstC; paidAt++) {
        yield {order, retryAt, paidAt}
      }
    }
  }
}

export function stateAt(i: number, timeline: Timeline): 'paid' | 'second' | 'first' {
  if (i >= timeline.paidAt) return 'paid'
  if (i >= timeline.retryAt) return 'second'
  return 'first'
}

export async function replay(order: string, mode: Mode, retryAt = 0, paidAt = 0) {
  if (!Number.isInteger(retryAt) || !Number.isInteger(paidAt) || retryAt < 0 ||
      paidAt < retryAt || paidAt > order.length ||
      order.slice(0, retryAt).includes('B') || order.slice(0, paidAt).includes('C')) {
    throw new RangeError('An invoice transition must precede its own deliveries')
  }
  const timeline = {order, retryAt, paidAt}
  const db = new DatabaseSync(':memory:')
  try {
    return await capture(async (writer, wires) => {
      const worker = new Replay(db,mode,writer)
      const steps = []
      for (const name of order) {
        const event = name === 'A' ? first : name === 'B' ? second : name === 'C' ? paid : null
        if (!event) throw new Error('Unknown notice')
        const start = wires.length
        const state = stateAt(steps.length, timeline)
        const current = {first, second, paid}[state].snapshot
        const decision = await worker.handle(event, async () => current)
        steps.push({name,state,decision,calls:wires.slice(start).map(describe)})
      }
      const calls = wires.map(describe)
      return {
        ...timeline,mode,steps,
        reminders:calls.filter(x=>x==='request-reminder').length,
        receipts:calls.filter(x=>x==='request-receipt').length,
        lastStatusWrite:calls.filter(x=>x.startsWith('set-')).at(-1) ?? 'none'
      }
    })
  } finally { db.close() }
}
