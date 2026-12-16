import { strict as assert } from 'node:assert'
import { writeFile } from 'node:fs/promises'
import { histories, replay } from './replay.js'

type Trace = Awaited<ReturnType<typeof replay>>
type Pair = {baseline: Trace, checked: Trace}
const rows: Pair[] = []
for (const {order, retryAt, paidAt} of histories()) {
  const baseline = await replay(order, 'event-id', retryAt, paidAt)
  const checked = await replay(order, 'recheck', retryAt, paidAt)
  rows.push({baseline, checked})
}

function totals(data: Pair[], kind: keyof Pair) {
  const traces = data.map(row => row[kind])
  const reminders = (state: 'first' | 'second' | 'paid') => traces.filter(trace =>
    trace.steps.some(step => step.state === state && step.calls.includes('request-reminder'))).length
  return {
    histories: data.length,
    whileDue: reminders('first'),
    afterRetry: reminders('second'),
    afterPayment: reminders('paid'),
    endsWithFailedWrite: traces.filter(trace => trace.lastStatusWrite === 'set-failed').length,
    oneReceipt: traces.filter(trace => trace.receipts === 1).length
  }
}

const alreadyPaid = rows.filter(row => row.baseline.paidAt === 0)
const summary = {
  all: {baseline: totals(rows, 'baseline'), checked: totals(rows, 'checked')},
  alreadyPaid: {baseline: totals(alreadyPaid, 'baseline'), checked: totals(alreadyPaid, 'checked')}
}
assert.deepEqual(summary.all.baseline,
  {histories:280, whileDue:70, afterRetry:84, afterPayment:126, endsWithFailedWrite:63, oneReceipt:280})
assert.deepEqual(summary.all.checked,
  {histories:280, whileDue:70, afterRetry:0, afterPayment:0, endsWithFailedWrite:0, oneReceipt:280})
assert.deepEqual(summary.alreadyPaid.baseline,
  {histories:90, whileDue:0, afterRetry:0, afterPayment:90, endsWithFailedWrite:45, oneReceipt:90})
assert.deepEqual(summary.alreadyPaid.checked,
  {histories:90, whileDue:0, afterRetry:0, afterPayment:0, endsWithFailedWrite:0, oneReceipt:90})

const output = {
  setup: 'One fictional invoice. Each event arrives twice. SDK calls intercepted on this machine.',
  events: {A:'first failed payment', B:'second failed payment', C:'paid'},
  summary, rows
}
await writeFile(new URL('../../replay.json', import.meta.url), JSON.stringify(output, null, 2)+'\n')
for (const [label, order, retryAt, paidAt] of [
  ['First failure still current', 'AABBCC', 2, 4],
  ['Paid before the first failure arrives', 'CAABBC', 0, 0]
] as const) {
  const pair = rows.find(({checked: t}) => t.order === order && t.retryAt === retryAt && t.paidAt === paidAt)
  assert(pair)
  console.log('\n'+label+'   '+order)
  console.table(pair.baseline.steps.map((s, i) => {
    const checked = pair.checked.steps[i]
    assert(checked)
    return {notice:s.name, invoice:s.state,
      baseline:s.calls.join(', ') || s.decision, checked:checked.calls.join(', ') || checked.decision}
  }))
}
console.log('\nAll histories, including the 90 already-paid cases. Counts are SDK requests, not deliveries.')
console.table(summary.all)
console.log('Subset with payment before any delivery.')
console.table(summary.alreadyPaid)
