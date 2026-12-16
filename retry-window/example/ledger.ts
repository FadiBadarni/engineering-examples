import {receiptKey} from '../src/key.js'
import type { Handler } from '../src/types.js'

// A lost webhook acknowledgement is fine. A lost provider reply is different.
const send:Handler = async ({db,event,sendReceipt}) => {
  db.exec('CREATE TABLE IF NOT EXISTS sent (id TEXT PRIMARY KEY, receipt TEXT NOT NULL)')
  const key = receiptKey(event)
  if (!db.prepare('SELECT receipt FROM sent WHERE id = ?').get(key)) {
    const id = await sendReceipt(key)
    db.prepare('INSERT INTO sent VALUES (?, ?)').run(key,id)
  }
  return 'complete'
}
export default send
