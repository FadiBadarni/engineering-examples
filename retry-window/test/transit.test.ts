import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { runCase } from '../src/run.js'
import { DAY } from '../src/types.js'

test('one more millisecond in transit can defeat the example guard', async () => {
  const start = DAY - 60_001
  const onTime = await runCase('guard', 'accepted', start, 60_001)
  const afterExpiry = await runCase('guard', 'accepted', start, 60_002)

  assert.deepEqual(onTime.events[0], afterExpiry.events[0])
  assert.deepEqual(onTime.events[1], { timeMs: start, provider: 'replay', result: 'complete' })
  assert.deepEqual(afterExpiry.events[1], { timeMs: start, provider: 'accepted', result: 'complete' })
  assert.equal(onTime.accepted, 1)
  assert.equal(afterExpiry.accepted, 2)
  assert.equal(afterExpiry.outcome, 'duplicate')
})

test('rejects invalid transit even when a retry is not needed', async () => {
  for (const duration of [-1, 0.25, NaN, DAY+1]) {
    await assert.rejects(runCase('guard', 'none', 0, duration), /transit/)
  }
})
