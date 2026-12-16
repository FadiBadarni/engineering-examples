import type { DatabaseSync } from 'node:sqlite'

export const DAY = 86_400_000
export const policies = ['key','early','ledger','guard'] as const
export const faults = ['none','before','accepted','saved'] as const
export const delays = [3_600_000, DAY-60_001, DAY-60_000, DAY-1, DAY, DAY+1, DAY*3, DAY*30] as const
export type Policy = typeof policies[number]
export type Fault = typeof faults[number]
export type Decision = 'complete' | 'review' | 'retry'
export type Outcome = 'single' | 'duplicate' | 'missing' | 'review' | 'unresolved'

/** The handler cannot see the chosen failure point or inspect the provider. */
export interface Context {
  db: DatabaseSync
  event: Readonly<{tenant:string, id:string, booking:string}>
  nowMs: number
  sendReceipt(key:string):Promise<string>
}
export type Handler = (input:Context) => Promise<Decision>

export interface Input {
  module: string
  database: string
  nowMs: number
}
export type Message = {type:'send',key:string} | {type:'result',decision:Decision}
export type Step = {
  timeMs: number
  provider: 'none' | 'interrupted' | 'accepted' | 'replay'
  result: Decision | 'interrupted'
}
export interface Result {
  policy: Policy | 'fixture'
  fault: Fault
  delayMs: number
  /** Simulated transit after the second worker starts. Default zero. */
  retryTransitMs?: number
  outcome: Outcome
  accepted: number
  events: Step[]
}
