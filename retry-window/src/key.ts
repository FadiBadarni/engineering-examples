import {createHash} from 'node:crypto'
import type {Context} from './types.js'

// One receipt per tenant and booking. Raw IDs can contain separators, non-ASCII
// text or more characters than the provider accepts in an HTTP header.
export function receiptKey({tenant,booking}:Context['event']):string {
  if(!tenant || !booking) throw new Error('Missing tenant or booking')
  const identity=JSON.stringify(['receipt-v1',tenant,booking])
  return 'receipt/' + createHash('sha256').update(identity).digest('hex')
}
