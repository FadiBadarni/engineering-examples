import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { runCase } from '../src/run.js'
import { DAY } from '../src/types.js'

test('same event can produce two accepted receipts across a crash', async () => {
  const close = await runCase('key', 'accepted', DAY - 1)
  assert.equal(close.outcome, 'single')
  assert.deepEqual(close.events.map(x=>x.provider), ['accepted','replay'])
  const late = await runCase('key', 'accepted', DAY + 1)
  assert.equal(late.outcome, 'duplicate')
  assert.equal(late.accepted, 2)
  assert.equal(late.events[0]?.result, 'interrupted')
  assert.equal(late.events.at(-1)?.result, 'complete')
})
test('saving done before sending loses the receipt on an early exit', async () => {
  const result = await runCase('early', 'before', 3600000)
  assert.equal(result.accepted, 0)
  assert.equal(result.outcome, 'missing')
  assert.equal(result.events[1]?.result, 'complete')
})
test('a committed local ID covers a lost acknowledgement beyond the provider window',async () => {
  const saved = await runCase('ledger', 'saved', 72 * 3600000)
  const gap = await runCase('ledger', 'accepted', 72 * 3600000)
  assert.equal(saved.outcome, 'single')
  assert.equal(saved.events[1]?.provider,'none')
  assert.equal(gap.outcome, 'duplicate')
})
test('ambiguous crashes have the same recovery decision but different provider outcomes', async () => {
  const missing = await runCase('guard', 'before', DAY + 1000)
  const sent = await runCase('guard', 'accepted', DAY + 1000)
  assert.equal(missing.outcome,'review')
  assert.equal(sent.outcome,'review')
  assert.equal(missing.accepted,0)
  assert.equal(sent.accepted,1)
  assert.equal(missing.events[1]?.provider,'none')
  assert.equal(sent.events[1]?.provider,'none')
  assert.deepEqual(missing.events[1],sent.events[1])
})
test('guard retries inside a conservative window and pauses at its deadline',async () => {
  assert.equal((await runCase('guard','before',DAY-60_001)).outcome,'single')
  assert.equal((await runCase('guard','accepted',DAY-60_000)).outcome,'review')
  assert.equal((await runCase('guard','accepted',DAY)).outcome,'review')
  assert.equal((await runCase('guard','saved',DAY*30)).outcome,'single')
})
test('a single successful delivery is not retried',async () => {
  const ok = await runCase('guard','none',DAY*3)
  assert.equal(ok.events.length,1)
  assert.equal(ok.outcome,'single')
  assert.equal(ok.accepted,1)
})
test('rejects out-of-scope replay times before allocating a worker',async () => {
  await assert.rejects(runCase('guard','before',-1),/delay/)
  await assert.rejects(runCase('guard','accepted',NaN),/delay/)
  await assert.rejects(runCase('guard','saved',DAY*31),/delay/)
})
