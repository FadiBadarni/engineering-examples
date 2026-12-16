import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {DAY,policies,type Result} from './types.js'
import {runCase} from './run.js'
import {suite} from './suite.js'

function source(path:string){
  return readFile(new URL(path,import.meta.url),'utf8')
}

export async function renderReport() {
  const [template,styles,script] = await Promise.all([
    source('../../web/view.html'),source('../../web/view.css'),source('../web/view.js')
  ])
  const runs: Result[] = []
  for (const policy of policies) runs.push(...await suite(policy))
  // Separate from the zero-transit comparison. Both retries start inside the guard.
  const control = await runCase('guard', 'accepted', DAY-60_001, 60_001)
  const delayed = await runCase('guard', 'accepted', DAY-60_001, 60_002)
  if (control.outcome !== 'single' || delayed.outcome !== 'duplicate' ||
    [control, delayed].some(run => run.events[1]?.result !== 'complete')) {
    throw new Error('Transit example no longer reproduces. Recheck the explanation.')
  }
  // Only fixed, typed facts are exported. No UUIDs, keys, addresses or input text.
  const data=JSON.stringify(runs).replaceAll('<','\\u003c')
  const body=script.replace(/\r\n?/g,'\n')
  if (/<\/script/i.test(body)) throw new Error('Unsafe script ending in bundle')
  const digest=createHash('sha256').update(body).digest('base64')
  const result=template.replace('%%STYLE%%',()=>styles).replace('%%DATA%%',()=>data)
    .replace('%%ONTIME%%', String(control.accepted))
    .replace('%%LATE%%', String(delayed.accepted))
    .replace('%%SCRIPT%%',()=>body).replace('%%HASH%%',()=>digest)
  if (/%%[A-Z]+%%/.test(result)) throw new Error('Unresolved report field')
  return {html:result,runs}
}

export async function buildReport() {
  const {html,runs}=await renderReport()
  await writeFile(new URL('../../report.html',import.meta.url),html)
  await writeFile(new URL('../../results.json',import.meta.url),JSON.stringify(runs,null,2)+'\n')
  return runs
}
