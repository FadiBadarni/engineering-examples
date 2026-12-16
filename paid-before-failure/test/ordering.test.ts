import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capture } from '../src/capture.js'
import { Replay, type Invoice, type ReadInvoice } from '../src/handler.js'
import { base, first, paid, second, replay, describe, schedules, histories } from '../src/replay.js'

test('a late first failure can replace the paid status using a different key', async () => {
  const trace = await replay('CA','event-id')
  assert.deepEqual(trace.steps.map(s=>s.calls),[
    ['request-receipt','set-paying'], ['request-reminder','set-failed']
  ])
  const fixed = await replay('CA','recheck')
  assert.deepEqual(fixed.steps.map(s=>s.calls),[['request-receipt','set-paying'],[]])
  assert.equal(fixed.steps[1]?.decision,'obsolete')
})

test('all 90 permutations with duplicate deliveries and the invoice settled at first read', async () => {
  const orders = Array.from(schedules())
  assert.equal(orders.length,90)
  assert.equal(new Set(orders).size,90)
  for (const order of orders) {
    assert.equal([...order].sort().join(''),'AABBCC')
    const baseline = await replay(order,'event-id')
    const guarded = await replay(order,'recheck')
    assert.equal(baseline.receipts,1)
    assert.equal(baseline.reminders,1)
    assert.equal(baseline.lastStatusWrite,order.indexOf('A')>order.indexOf('C')?'set-failed':'set-paying')
    assert.equal(guarded.receipts,1)
    assert.equal(guarded.reminders,0)
    assert.equal(guarded.lastStatusWrite,'set-paying')
    assert.equal(guarded.steps.filter(s=>s.decision==='duplicate').length,3)
    assert.deepEqual(guarded.steps.flatMap(x=>x.calls),['request-receipt','set-paying'])
  }
})

async function fixture(run:(db:DatabaseSync)=>Promise<void>) {
  const db = new DatabaseSync(':memory:')
  try { await run(db) } finally { db.close() }
}
const open: ReadInvoice = async()=>base
const paidRead: ReadInvoice = async()=>paid.snapshot

test('a current first failure starts one sequence and processing continues through payment', async () => {
  const original = globalThis.fetch
  await fixture(async db => capture(async (out,calls) => {
    const handler = new Replay(db,'recheck',out)
    assert.equal(await handler.handle(first,open),'handled')
    assert.equal(await handler.handle(first,open),'duplicate')
    assert.equal(await handler.handle({...first,id:'evt_alternate'},open),'handled')
    assert.equal(await handler.handle(second,open),'ignored')
    assert.equal(await handler.handle(paid,paidRead),'handled')
    assert.deepEqual(calls.map(describe),['request-reminder','set-failed','request-receipt','set-paying'])
    assert.deepEqual(calls.map(x=>x.method),['POST','POST','POST','PUT'])
    const keys = calls.slice(0,3).map(x=>x.key)
    assert(keys.every(k=>k && /^[a-f0-9]{64}$/.test(k)))
    assert.equal(new Set(keys).size,3)
    assert.equal(calls[3]?.key,null)
    assert.deepEqual(calls.map(x=>x.body.email),Array(4).fill('reader@example.invalid'))
    assert.deepEqual(calls[1]?.body,{
      eventName:'paymentFailed',subscriptionStatus:'Failed',
      eventProperties:{invoice:'in_17'},email:'reader@example.invalid'
    })
  }))
  assert.equal(globalThis.fetch, original)
})

test('unconfirmed state never consumes the event, including a stale read after payment', async () => {
  await fixture(async db => capture(async (out,calls) => {
    const handler = new Replay(db,'recheck',out)
    for (const wrong of [undefined,{...base,id:'in_18'},{...base,account:'acct_other'},
      {...base,email:'other@example.invalid'},{...base,remaining:50}]) {
      assert.equal(await handler.handle(first,async()=>wrong),'defer')
    }
    assert.equal(await handler.handle(paid,open),'defer')
    assert.equal(calls.length,0)
    assert.equal(await handler.handle(first,open),'handled')
    assert.equal(await handler.handle(paid,paidRead),'handled')
    assert.equal(calls.length,4)
  }))
})

test('a closed invoice, newer attempt or zero remaining balance cancels the old reminder', async()=>{
  for(const current of [{...base,status:'void'},{...base,status:'uncollectible'},
    {...base,remaining:0},second.snapshot,paid.snapshot] as const) {
    await fixture(async db=>capture(async(out,calls)=>{
      assert.equal(await new Replay(db,'recheck',out).handle(first,async()=>current),'obsolete')
      assert.equal(calls.length,0)
    }))
  }
})

test('the same event and invoice IDs for two independent accounts cannot collapse into one receipt', async()=>{
  await fixture(async db=>capture(async(out,calls)=>{
    const other = {...paid,snapshot:{...paid.snapshot,account:'acct_B'}}
    const handler = new Replay(db,'recheck',out)
    for(const event of [paid,other]) {
      assert.equal(await handler.handle(event,async()=>event.snapshot),'handled')
    }
    assert.deepEqual(calls.map(describe),['request-receipt','set-paying','request-receipt','set-paying'])
    assert.notEqual(calls[0]?.key,calls[2]?.key)
  }))
})

test('a payment between the two SDK calls stops the failure event', async()=>{
  await fixture(async db=>capture(async(out,calls)=>{
    const handler = new Replay(db,'recheck',out)
    const current = async()=>calls.length===0?base:paid.snapshot
    assert.equal(await handler.handle(first,current),'obsolete')
    assert.deepEqual(calls.map(describe),['request-reminder'])
    assert.equal(await handler.handle(paid,current),'handled')
    assert.deepEqual(calls.map(describe),['request-reminder','request-receipt','set-paying'])
  }))
})

test('payment after the last read still permits one late reminder', async()=>{
  await fixture(async db=>capture(async(out,calls)=>{
    let live: Invoice = base
    const handler = new Replay(db,'recheck',{
      async apply(action,invoice,key) {
        live = paid.snapshot // settles while the final request is in flight
        await out.apply(action,invoice,key)
      }
    })
    assert.equal(await handler.handle(first,async()=>live),'obsolete')
    assert.equal(live.status,'paid')
    assert.deepEqual(calls.map(describe),['request-reminder'])
  }))
})

test('an uncertain SDK outcome remains under review after reopening SQLite', async()=>{
  const root = mkdtempSync(join(tmpdir(),'invoice-replay-'))
  const path = join(root,'actions.sqlite')
  try {
    await capture(async (out,calls)=>{
      let db = new DatabaseSync(path)
      try {
        const worker = new Replay(db,'recheck',{
          async apply(...args){
            await out.apply(...args)
            throw new Error('Reply lost after the call')
          }
        })
        assert.equal(await worker.handle(first,open),'review')
      } finally {db.close()}
      db = new DatabaseSync(path)
      try {
        const worker = new Replay(db,'recheck',out)
        assert.equal(await worker.handle(first,open),'review')
        assert.deepEqual(calls.map(describe),['request-reminder'])
      } finally {db.close()}
    })
  } finally {
    rmSync(path,{force:true})
    rmdirSync(root)
  }
})

test('a captured client cannot be used after the harness releases the transport', async()=>{
  const writer=await capture(async writer=>writer)
  await assert.rejects(writer.apply('receipt',paid.snapshot,'a'),/No active recorder/)
})

test('a stale reader cannot reopen an invoice for which payment was already handled', async()=>{
  await fixture(async db=>capture(async(out,calls)=>{
    const handler = new Replay(db,'recheck',out)
    assert.equal(await handler.handle(paid,paidRead),'handled')
    assert.equal(await handler.handle(first,open),'obsolete')
    assert.deepEqual(calls.map(describe),['request-receipt','set-paying'])
  }))
})

test('a read error can be retried without repeating a confirmed operation', async()=>{
  await fixture(async db=>capture(async(out,calls)=>{
    const handler = new Replay(db,'recheck',out)
    await assert.rejects(handler.handle(first,async()=>{
      if(calls.length) throw new Error('Read unavailable')
      return base
    }), /Read unavailable/)
    assert.deepEqual(calls.map(describe),['request-reminder'])
    assert.equal(await handler.handle(first,open),'handled')
    assert.deepEqual(calls.map(describe),['request-reminder','set-failed'])
  }))
})

test('one contact with two invoices needs an explicit aggregation rule', async()=>{
  await fixture(async db=>capture(async(out,calls)=>{
    const handler = new Replay(db,'recheck',out)
    const otherPaid = {...paid, snapshot:{...paid.snapshot,id:'in_99'}}
    const read: ReadInvoice = async(_,id)=> id===base.id ? base : otherPaid.snapshot
    assert.equal(await handler.handle(first,read),'handled')
    assert.equal(await handler.handle(otherPaid,read),'handled')
    assert.equal((await read(base.account,base.id))?.status,'open')
    const last = calls.at(-1)
    assert.equal(last?.body.email,base.email)
    assert.equal(last?.body.subscriptionStatus,'Paying')
    // This is why the report makes no claim about a customer's total balance.
  }))
})

test('a hidden read error cannot turn a declined payment into a receipt', async()=>{
  await fixture(async db=>capture(async(out,calls)=>{
    const worker = new Replay(db,'recheck',out)
    for (const stale of [undefined,second.snapshot,{...paid.snapshot,remaining:50}]) {
      assert.equal(await worker.handle(paid,async()=>stale),'defer')
    }
    assert.equal(calls.length,0)
    assert.equal(await worker.handle(paid,paidRead),'handled')
    assert.equal(await worker.handle({...paid,id:'evt_reissued'},paidRead),'handled')
    assert.deepEqual(calls.map(describe),['request-receipt','set-paying'])
  }))
})

test('a late failure and a valid first failure take different paths in the same arrival order', async () => {
  const active = await replay('AABBCC', 'recheck', 2, 4)
  const retried = await replay('AABBCC', 'recheck', 0, 4)
  const settled = await replay('AABBCC', 'recheck', 0, 0)
  assert.deepEqual([active.reminders, retried.reminders, settled.reminders], [1, 0, 0])
  assert.deepEqual(active.steps.map(s => s.state), ['first','first','second','second','paid','paid'])
  for (const trace of [active, retried, settled]) {
    assert.equal(trace.receipts, 1)
    assert.equal(trace.lastStatusWrite, 'set-paying')
  }
})

test('the simulator refuses a delivery before the corresponding transition', async () => {
  await assert.rejects(replay('BBAACC', 'recheck', 1, 3), RangeError)
  await assert.rejects(replay('ACABBC', 'recheck', 1, 2), RangeError)
  await assert.rejects(replay('AABBCC', 'recheck', 2, 1), RangeError)
  await assert.rejects(replay('AABBCC', 'recheck', -1, 0), RangeError)
  await assert.rejects(replay('AABBCC', 'recheck', 1.5, 2), RangeError)
})

test('every legal history keeps its first reminder exactly when due and its receipt once', async () => {
  const seen = new Set<string>()
  const totals = {due:0, obsolete:0, paid:0}
  for (const {order, retryAt, paidAt} of histories()) {
    const key = [order, retryAt, paidAt].join('-')
    assert(!seen.has(key))
    seen.add(key)
    assert.equal([...order].sort().join(''), 'AABBCC')
    assert(retryAt <= paidAt && retryAt <= order.indexOf('B') && paidAt <= order.indexOf('C'))
    const kind = order.indexOf('A') < retryAt ? 'due' : order.indexOf('A') < paidAt ? 'obsolete' : 'paid'
    totals[kind]++
    const guarded = await replay(order, 'recheck', retryAt, paidAt)
    assert.equal(guarded.receipts, 1, key)
    assert.equal(guarded.reminders, Number(kind === 'due'), key)
    assert.equal(guarded.lastStatusWrite, 'set-paying', key)
    const expected = ['request-receipt', 'set-paying']
    if (kind === 'due') expected.unshift('request-reminder', 'set-failed')
    assert.deepEqual(guarded.steps.flatMap(step => step.calls), expected, key)
  }
  assert.equal(seen.size, 280)
  assert.deepEqual(totals, {due:70, obsolete:84, paid:126})
})
