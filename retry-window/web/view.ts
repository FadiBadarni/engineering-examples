import type { Result, Step, Policy, Outcome } from '../src/types.js'

// Standalone report. All rows are recorded by the test runner.
function pick<T extends HTMLElement = HTMLElement>(id:string):T {
  const el = document.getElementById(id)
  if(!el) throw new Error('Missing report control '+id)
  return el as T
}
const raw = pick('data').textContent || '[]'
const rows = JSON.parse(raw) as Result[]
const strategies:Record<Policy,string> = {key:'Provider key only',early:'Mark done first',ledger:'Save the reply',guard:'Record the attempt'}
const legend:Record<Outcome,string> = {single:'One receipt',duplicate:'Duplicate',missing:'Missing',review:'Review',unresolved:'Unresolved'}
const providers:Record<Step['provider'],string> = {none:'No request',interrupted:'Stopped early',accepted:'New receipt',replay:'Same ID'}
const fault = pick<HTMLSelectElement>('fault')
const delay = pick<HTMLSelectElement>('delay')
const holder = pick('runs')
const scale = pick('scale')
const note = pick('context')
const title = pick('headline')
const detail = pick('detail')
const names = Object.keys(strategies) as Policy[]
let selected:Policy='ledger'

function excerpt(r:Result) {
  if (r.outcome==='duplicate') {
    title.textContent = 'Two messages accepted for one booking.'
    detail.textContent = r.fault==='accepted' ?
      'The first request succeeded but its reply was lost. No saved ID was available on retry. The emulator had forgotten the key and accepted the same message again.' :
      'The handler finished, but the webhook sender missed the acknowledgement. On retry the worker had no durable receipt to consult. The emulator accepted the same key again.'
  } else if (r.outcome==='missing') {
    title.textContent = 'The handler reported success. No message was accepted.'
    detail.textContent = 'The worker saved “done” before sending and then stopped. The next worker trusted that record and skipped the only chance to send the receipt.'
  } else if (r.outcome==='review') {
    title.textContent = 'Did the provider accept the first request?'
    detail.textContent = 'It found an attempt without an ID and flagged it for review. The test can see '+(r.accepted===1?'one accepted message':'zero accepted messages')+'. The handler cannot. Check the provider history before deciding whether to send again.'
  } else if (r.fault==='none') {
    title.textContent = 'All four strategies work when nothing interrupts them.'
    detail.textContent = 'One worker finishes on the first try. Choose an interruption to see which assumptions break when another worker has to take over.'
  } else if (r.fault==='before') {
    title.textContent = 'Only the second worker reached the provider.'
    detail.textContent = 'The first worker stopped on the way to the provider. A second attempt was necessary. A “done” record written too soon would have prevented it.'
  } else if (r.events[1]?.provider==='replay') {
    title.textContent = 'Two requests, one email ID.'
    detail.textContent = 'The provider still remembered the key and returned the original ID. The application got a usable receipt without creating a second message.'
  } else if (r.policy==='early') {
    title.textContent = 'This time the early marker happened to be right.'
    detail.textContent = 'The first request reached the provider. Change the interruption to before the email request arrives. The same shortcut then skips a receipt that was never sent.'
  } else {
    title.textContent = 'The saved receipt survived the lost acknowledgement.'
    detail.textContent = 'The second worker read the ID from SQLite and finished without contacting the provider. This still works long after the provider forgets the key.'
  }
}
function span(text:string) {
  const el=document.createElement('span')
  el.textContent=text
  return el
}

const radios = names.map(policy=>{
  const row = document.createElement('label')
  row.className='row'
  const radio=document.createElement('input')
  radio.type='radio'
  radio.name='policy'
  radio.checked=policy===selected
  const label=span(strategies[policy])
  label.className='name'
  label.prepend(radio)
  const first=span(''), retry=span(''), count=span(''), result=span('')
  row.append(label, first,retry,count,result)
  holder.append(row)
  radio.addEventListener('change',()=>{selected=policy;render()})
  return {policy,radio,first,retry,count,result}
})
function compare(time:number) {
  const twins = pick('twins')
  const pair = rows.filter(r=>r.policy==='guard' && r.delayMs===time && r.outcome==='review'
    && (r.fault==='before' || r.fault==='accepted'))
  twins.hidden=pair.length!==2 || delay.disabled
  if(twins.hidden)return
  const options=pick('comparison')
  const focused=options.contains(document.activeElement)
  const label=delay.selectedOptions[0]?.textContent?.split(' · ')[0] || ''
  pick('twinText').textContent='At '+label.toLowerCase()+', two workers can read the same local record. Each finds an attempt with no saved reply. Only the test can see what happened at the provider.'
  options.replaceChildren(...pair.map(r=>{
    const b=document.createElement('button')
    b.type='button'
    const name=r.fault==='accepted'?'Reply lost':'Request lost'
    const explain=span(name)
    const count=span(String(r.accepted)+' accepted')
    const action=span('Inspect run')
    b.append(explain,count,action)
    b.setAttribute('aria-label',name+', '+count.textContent+'. Inspect the recorded run.')
    b.setAttribute('aria-pressed',String(fault.value===r.fault && selected==='guard'))
    b.addEventListener('click',()=>{
      fault.value=r.fault
      selected='guard'
      for(const item of radios) item.radio.checked=item.policy==='guard'
      render()
      pick('headline').scrollIntoView({block:'center'})
    })
    return b
  }))
  if(focused)options.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({preventScroll:true})
}
function render() {
  delay.disabled=fault.value==='none'
  const time=delay.disabled?0:Number(delay.value)
  const day=86_400_000
  const long=time>day*3
  scale.hidden=delay.disabled||long
  pick('marker').style.left=(100*time/(day*3))+'%'
  note.textContent=delay.disabled?'Each strategy ran once. There was no retry.':
    long?'A manual replay at day 30 falls outside both the automatic retry period and the key’s retention window.':
    time===day?'The emulator still reuses the ID at exactly 24 hours. Treat the boundary as uncertain in production.':
    time>day?'The original key has expired if an email was accepted at the start.':
    time>=day-60_000?'The final minute falls inside the review buffer used by the last strategy.':
    'The original key is still valid if an email was accepted at the start.'
  for(const item of radios) {
    const r=rows.find(q=>q.policy===item.policy && q.fault===fault.value && q.delayMs===time)
    if(!r || !r.events[0]) throw new Error('Recording unavailable')
    item.first.textContent=providers[r.events[0].provider]
    item.retry.textContent=r.events[1]?providers[r.events[1].provider]:'No retry'
    item.count.textContent=String(r.accepted)
    item.result.textContent=legend[r.outcome]
    item.radio.setAttribute('aria-label',[strategies[item.policy],'First attempt '+item.first.textContent,'Retry '+item.retry.textContent,r.accepted+' accepted',item.result.textContent].join('. '))
    if(selected===item.policy) excerpt(r)
  }
  compare(time)
}
fault.addEventListener('change',render)
delay.addEventListener('change',render)
pick('count').textContent=rows.length+' comparison runs and 2 transit checks'
pick('download').addEventListener('click',()=>{
  const file = new Blob([JSON.stringify(rows,null,2)+'\n'],{type:'application/json'})
  const link=document.createElement('a')
  link.href=URL.createObjectURL(file)
  link.download='retry-window.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
})
render()
pick('fallback').hidden=true
pick('explore').hidden=false
pick('download').hidden=false
