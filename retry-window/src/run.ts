import {Worker} from 'node:worker_threads'
import {mkdtempSync, rmSync, rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createMailbox, type Mailbox} from './provider.js'
import {DAY, policies, faults, type Input, type Message, type Step, type Outcome,
  type Policy, type Fault, type Result} from './types.js'

function outcome(count:number, status:Step['result']):Outcome {
  if (count > 1) return 'duplicate'
  if (status === 'review') return 'review'
  if (status !== 'complete') return 'unresolved'
  return count === 1 ? 'single' : 'missing'
}

// The driver knows whether a request reached the mailbox. A fresh handler never does.
async function deliver(input:Input, mailbox:Mailbox, fault:Fault, transitMs=0):Promise<Step> {
  const worker = new Worker(new URL('./worker.js', import.meta.url), {
    workerData:input, env:{}, execArgv:[], name:'delivery'
  })
  let current:Step['provider'] = 'none'
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<Step>((resolve,reject)=>{
      const finish = (result:Step['result']) => resolve({timeMs:input.nowMs, provider:current, result})
      timer = setTimeout(()=>reject(new Error('Fixture exceeded the delivery timeout')),8000)
      worker.once('error',reject)
      worker.once('exit',()=>reject(new Error('Worker exited without a decision')))
      worker.on('message',(message:Message)=>{
        if (message.type === 'result') {
          if (fault !== 'none' && current === 'none') {
            reject(new Error('No first attempt. Requested interruption was never reached.'))
          } else if (fault === 'saved' && message.decision !== 'complete') {
            reject(new Error('No successful acknowledgement to drop'))
          } else finish(fault === 'saved' ? 'interrupted' : message.decision)
          return
        }
        if (message.type !== 'send' || current !== 'none') return reject(new Error('Unexpected fixture message'))
        current = 'interrupted'
        if (fault === 'before') return finish('interrupted')
        const ids = mailbox.ids()
        mailbox.send(input.nowMs+transitMs,message.key).then(reply=>{
          if (reply.status !== 200 || !reply.id) throw new Error('Emulator refused the receipt, status ' + reply.status)
          current = ids.includes(reply.id) ? 'replay' : 'accepted'
          if (fault === 'accepted') finish('interrupted')
          else worker.postMessage(reply.id)
        }).catch(reject)
      })
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}

/** Each run uses a new file and emulator. Use only trusted, offline fixture code. */
export async function runCase(handler:Policy | URL, fault:Fault, delayMs:number, retryTransitMs=0):Promise<Result> {
  if (!Number.isSafeInteger(delayMs) || delayMs<0 || delayMs>30*DAY) throw new RangeError('Invalid retry delay')
  if (!Number.isSafeInteger(retryTransitMs) || retryTransitMs<0 || retryTransitMs>DAY) throw new RangeError('Invalid retry transit time')
  if (!faults.includes(fault)) throw new RangeError('Unknown interruption')
  if (!(handler instanceof URL) && !policies.includes(handler)) throw new RangeError('Unknown handler')
  const entry = handler instanceof URL ? handler : new URL('../example/'+handler+'.js',import.meta.url)
  if (entry.protocol !== 'file:') throw new Error('Use a local file URL')
  const mailbox = createMailbox()
  let directory:string|undefined
  try {
    directory = mkdtempSync(join(tmpdir(),'receipt-check-'))
    const database = join(directory,'attempts.sqlite')
    const input = {module: entry.href,database,nowMs:0}
    const first = await deliver(input,mailbox,fault)
    const events = [first]
    let last = first
    if (first.result === 'interrupted' || first.result === 'retry') {
      last = await deliver({...input,nowMs:delayMs},mailbox,'none',retryTransitMs)
      events.push(last)
    }
    const accepted = mailbox.ids().length
    return {policy:handler instanceof URL?'fixture':handler, fault,delayMs,accepted,...(retryTransitMs?{retryTransitMs}:{}),
      outcome:outcome(accepted,last.result),events}
  } finally {
    mailbox.close()
    if (directory) {
      for (const suffix of ['','-journal','-wal','-shm']) {
        rmSync(join(directory,'attempts.sqlite'+suffix),{force:true})
      }
      rmdirSync(directory)
    }
  }
}
