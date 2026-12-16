import {strict as assert} from 'node:assert'
import {test} from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync, rmSync, rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import guard from '../example/guard.js'
import {DAY, type Context} from '../src/types.js'
import {exitCode} from '../src/suite.js'
import {runCase} from '../src/run.js'

async function withDeliveries(check:(deliver:Deliver)=>Promise<void>) {
  const directory=mkdtempSync(join(tmpdir(),'guard-replay-'))
  const file=join(directory,'worker.sqlite')
  try {
    await check(async (nowMs, event, sendReceipt)=>{
      const db=new DatabaseSync(file)
      try {
        return await guard({db, nowMs, event, sendReceipt})
      } finally { db.close() }
    })
  } finally {
    rmSync(file,{force:true})
    rmdirSync(directory)
  }
}

type Deliver=(time:number, event:Context['event'], send:Context['sendReceipt'])=>ReturnType<typeof guard>
const event={id:'start',tenant:'studio',booking:'42'}
const never=async()=>{throw new Error('Unexpected outbound attempt')}

test('a third delivery cannot reopen a flagged receipt even if the worker clock goes back',async()=>{
  await withDeliveries(async deliver=>{
    let calls=0
    await assert.rejects(deliver(0,event,async()=>{
      calls++
      throw new Error('Reply unavailable')
    }),/Reply unavailable/)
    assert.equal(await deliver(3*DAY,event,never),'review')
    assert.equal(await deliver(1_000,event,never),'review')
    assert.equal(await deliver(30*DAY,event,never),'review')
    assert.equal(calls,1)
  })
})

test('a stored receipt survives reopening, including a second event for the same booking',async()=>{
  await withDeliveries(async deliver=>{
    const seen:string[]=[]
    const record=async(key:string)=>{seen.push(key);return 'id-'+seen.length}
    const inputs=[
      event, {...event,booking:'43'}, {...event,tenant:'school'},
      {...event,tenant:'a/receipt/b',booking:'c'}, {...event,tenant:'a',booking:'b/receipt/c'}
    ]
    for(const input of inputs){
      assert.equal(await deliver(0,input,record),'complete')
      assert.equal(await deliver(30*DAY,{...input,id:'another'},never),'complete')
    }
    assert.equal(new Set(seen).size,inputs.length)
    assert.equal(seen.length,inputs.length)
  })
})

test('CLI outcomes distinguish automatic success, review, and a proven loss or duplicate',async()=>{
  const pass=await runCase('guard','none',0)
  const review=await runCase('guard','accepted',3*DAY)
  const loss=await runCase('early','before',3*DAY)
  const duplicate=await runCase('key','accepted',3*DAY)
  assert.equal(exitCode([pass]),0)
  assert.equal(exitCode([pass,review]),2)
  assert.equal(exitCode([review,loss]),1)
  assert.equal(exitCode([duplicate,review]),1)
  assert.throws(()=>exitCode([]),/No runs/)
})
