import {parentPort, workerData} from 'node:worker_threads'
import {DatabaseSync} from 'node:sqlite'
import type {Handler, Input, Message} from './types.js'

const port = parentPort
if (!port) throw new Error('Expected a dedicated delivery worker')
const {module: entry, database, nowMs} = workerData as Input
const fixture: {default?:Handler} = await import(entry)
if (typeof fixture.default !== 'function') throw new TypeError('Expected a default receipt handler')
let calls = 0
let outstanding = false
const db = new DatabaseSync(database)
try {
  db.exec('PRAGMA synchronous=FULL')
  const decision = await fixture.default({
    db, nowMs,
    event: Object.freeze({id:'evt_17',tenant:'tenant-a',booking:'reservation-17'}),
    async sendReceipt(key) {
      calls++
      if (calls !== 1) throw new Error('Expected one receipt attempt per delivery')
      if (!key?.trim() || key.length > 256) throw new Error('Provide a fixed non-empty key up to 256 characters')
      outstanding = true
      const response = new Promise<string>(resolve=>port.once('message',resolve))
      port.postMessage({type:'send',key} satisfies Message)
      const id = await response
      outstanding = false
      return id
    }
  })
  if (outstanding || calls > 1) throw new Error('Await a single receipt attempt')
  if (!['review','complete','retry'].includes(decision)) throw new Error('Handler must return complete, review or retry')
  if (db.isTransaction) throw new Error('Handler returned with an open transaction')
  port.postMessage({type:'result',decision} satisfies Message)
} finally {
  db.close()
}
