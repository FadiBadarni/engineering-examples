import {receiptKey} from '../src/key.js'
import {DAY, type Handler} from '../src/types.js'

// A buffer for this experiment only. Size a real guard for clock skew,
// request duration and the provider contract. This example assumes serial delivery.
const deadline = DAY - 60_000
const send:Handler = async ({db,event,nowMs,sendReceipt}) => {
  db.exec('CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, started INTEGER NOT NULL, receipt TEXT, needs_review INTEGER NOT NULL DEFAULT 0)')
  const key = receiptKey(event)
  db.prepare('INSERT OR IGNORE INTO attempts (id, started) VALUES (?, ?)').run(key, nowMs)
  const row = db.prepare('SELECT * FROM attempts WHERE id = ?').get(key)
  if (!row || typeof row.started !== 'number') throw new Error('Missing durable attempt')
  if (row.receipt) return 'complete'
  if (row.needs_review || nowMs < row.started || nowMs - row.started >= deadline) {
    db.prepare('UPDATE attempts SET needs_review = 1 WHERE id = ?').run(key)
    return 'review'
  }
  const id = await sendReceipt(key)
  db.prepare('UPDATE attempts SET receipt = ? WHERE id = ?').run(id,key)
  return 'complete'
}
export default send
