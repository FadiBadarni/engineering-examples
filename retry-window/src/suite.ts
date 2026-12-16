import {runCase} from './run.js'
import {delays,faults,type Result,type Policy} from './types.js'

export async function suite(handler:Policy|URL):Promise<Result[]> {
  const runs: Result[]=[]
  for (const fault of faults) {
    for (const delay of fault === 'none' ? [0] : delays) {
      runs.push(await runCase(handler, fault, delay))
    }
  }
  return runs
}

export function exitCode(rows:Result[]):0|1|2 {
  if (!rows.length) throw new Error('No runs')
  if (rows.some(r=>r.outcome==='duplicate' || r.outcome==='missing')) return 1
  if (rows.some(r=>r.outcome!=='single')) return 2
  return 0
}
