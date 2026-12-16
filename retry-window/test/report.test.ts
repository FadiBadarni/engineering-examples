import {strict as assert} from 'node:assert'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {renderReport} from '../src/report.js'
import type {Fault, Policy, Result, Step} from '../src/types.js'

// These expectations describe what the four handlers promise. No emulator,
// production decision logic or delays from the runner are used to derive them.
function expected(policy: Policy, fault: Fault, delayMs: number): Result {
  const events: Step[] = [{
    timeMs:0,
    provider:fault==='before'?'interrupted':'accepted',
    result:fault==='none'?'complete':'interrupted'
  }]
  const record = {policy, fault, delayMs, events}
  if(fault==='none') return {...record, accepted:1, outcome:'single'}
  const alreadyAccepted = fault!=='before'
  const committed = policy==='early' ||
    (fault==='saved' && (policy==='ledger' || policy==='guard'))
  if(committed){
    events.push({timeMs:delayMs, provider:'none', result:'complete'})
    return {...record,accepted:Number(alreadyAccepted),outcome:alreadyAccepted?'single':'missing'}
  }
  if(policy==='guard' && delayMs>=86_340_000){
    events.push({timeMs:delayMs, provider:'none', result:'review'})
    return {...record,accepted:Number(alreadyAccepted),outcome:'review'}
  }
  const replay = alreadyAccepted && delayMs<=86_400_000
  const duplicate = alreadyAccepted && !replay
  events.push({timeMs:delayMs,provider:replay?'replay':'accepted',result:'complete'})
  return {...record,accepted:duplicate?2:1,outcome:duplicate?'duplicate':'single'}
}

test('the offline report embeds all 100 observed sequences and hashes the exact script bytes',async()=>{
  const {html,runs} = await renderReport()
  const delays = [3_600_000,86_339_999,86_340_000,86_399_999,86_400_000,
    86_400_001,259_200_000,2_592_000_000]
  const planned:Result[] = []
  for (const policy of ['key','early','ledger','guard'] as const) {
    planned.push(expected(policy,'none',0))
    for (const fault of ['before','accepted','saved'] as const) {
      for(const ms of delays) planned.push(expected(policy,fault,ms))
    }
  }
  assert.equal(runs.length,100)
  assert.deepEqual(runs,planned)
  const raw=/<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)?.[1]
  assert.ok(raw)
  assert.deepEqual(JSON.parse(raw),runs)
  const script=/<script type="module">([\s\S]*?)<\/script>/.exec(html)?.[1]
  assert.ok(script)
  const digest = createHash('sha256').update(script).digest('base64')
  assert.ok(html.includes("script-src 'sha256-"+digest+"'"))
  assert.equal(html.match(/<script\b/g)?.length,2)
  assert.doesNotMatch(html,/%%[A-Z]+%%|example\.invalid|re_offline|attempts\.sqlite/)
  assert.match(html,/id="explore" hidden/)
  assert.match(html,/id="fallback"/)
  assert.match(html,/had accepted 1 message\./)
  assert.match(html,/had accepted 2 messages\./)
})
