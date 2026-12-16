import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createMailbox } from '../src/provider.js'

const day = 86_400_000
const key = 'tenant-a/receipt/reservation-17'
const other = 'tenant-b/receipt/reservation-17'

test('the emulator reuses a receipt through the boundary, then creates another', async () => {
  const mailbox = createMailbox()
  try {
    const original = await mailbox.send(0, key)
    assert.equal(original.status, 200)
    assert.ok(original.id)
    assert.equal((await mailbox.send(day - 1, key)).id, original.id)
    assert.equal((await mailbox.send(day, key)).id, original.id, 'boundary pinned to emulator 0.15.0')
    assert.deepEqual(mailbox.ids(), [original.id])
    const retry = await mailbox.send(day + 1, key)
    assert.ok(retry.id)
    assert.notEqual(retry.id, original.id)
    assert.deepEqual(mailbox.ids(), [original.id, retry.id])
  } finally {
    mailbox.close()
  }
})

test('a changed payload is rejected, a different tenant is independent', async () => {
  const mailbox = createMailbox()
  try {
    const first = await mailbox.send(0, key)
    const mismatch = await mailbox.send(1, key, 'Different order')
    assert.equal(mismatch.status, 409)
    assert.equal(mismatch.id, null)
    assert.equal((await mailbox.send(2, key)).id, first.id)
    const second = await mailbox.send(3, other)
    assert.notEqual(second.id, first.id)
    assert.equal(mailbox.ids().length, 2)
  } finally {
    mailbox.close()
  }
})

test('bounds virtual time to the local test fixture', async () => {
  const start = Date.now()
  const box = createMailbox()
  try {
    assert.throws(() => createMailbox(), /one mailbox/i)
    await box.send(day * 15, key)
    await assert.rejects(box.send(0, key), /time/i)
    await assert.rejects(box.send(Number.NaN, key), /time/i)
  } finally {
    box.close()
  }
  assert.ok(Math.abs(Date.now() - start) < 60_000)
  await assert.rejects(box.send(day * 16, key), /closed/)
})
