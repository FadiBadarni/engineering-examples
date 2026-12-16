import {receiptKey} from '../src/key.js'
import type { Handler } from '../src/types.js'

// A stable key has a finite lifetime at the provider.
const send:Handler = async ({event, sendReceipt}) => {
  await sendReceipt(receiptKey(event))
  return 'complete'
}
export default send
