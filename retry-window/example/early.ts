import {receiptKey} from '../src/key.js'
import type { Handler } from '../src/types.js'

// Deliberately broken. A committed claim is mistaken for success.
const send:Handler = async ({db,event,sendReceipt}) => {
  db.exec('CREATE TABLE IF NOT EXISTS done (id TEXT PRIMARY KEY)')
  const key = receiptKey(event)
  if (db.prepare('INSERT OR IGNORE INTO done VALUES (?)').run(key).changes === 1) {
    await sendReceipt(key)
  }
  return 'complete'
}
export default send
