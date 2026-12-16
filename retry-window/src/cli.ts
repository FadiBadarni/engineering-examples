import {pathToFileURL} from 'node:url'
import {policies} from './types.js'
import {exitCode,suite} from './suite.js'
import {buildReport} from './report.js'

async function main(args:string[]) {
  const [command,name,path] = args
  if(command==='report' && args.length===1) {
    const rows = await buildReport()
    console.log('Wrote report.html and results.json from %d local runs',rows.length)
    return 0
  }
  if(command==='check') {
    const builtIn=policies.find(p=>p===name)
    const handler=name==='--fixture' && path && args.length===3 ? pathToFileURL(path) :
      args.length===2 ? builtIn : undefined
    if(handler){
      const results=await suite(handler)
      console.log(JSON.stringify(results,null,2))
      return exitCode(results)
    }
  }
  console.error('Usage\n  node dist/src/cli.js report\n  node dist/src/cli.js check key|early|ledger|guard\n  node dist/src/cli.js check --fixture ./trusted-handler.mjs')
  return 3
}

try {
  process.exitCode=await main(process.argv.slice(2))
} catch(error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode=3
}
