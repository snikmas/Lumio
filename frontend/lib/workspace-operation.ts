import {useState, useSyncExternalStore} from 'react'
import type {Chat} from './workspace-api'

export type OperationOwner = 'assistant' | 'workspace' | 'assistant-upload'
type Work = () => Promise<unknown>
type Identity = {id: string; owner: OperationOwner; label: string}
type Active = {run: Work; identity: Identity}
type State =
  | {phase: 'idle'}
  | ({phase: 'running' | 'retrying' | 'uncertain'} & Active)

export function sameApprovalScope(offered: Chat, current: Chat | null) {
  return offered.session_id === current?.session_id &&
    offered.route === current.route && offered.context_revision === current.context_revision &&
    offered.consent_revision === current.consent_revision
}

// Start and settle synchronously so a second click or a polling callback sees the same owner.
export class WorkspaceOperation {
  private state: State = {phase: 'idle'}
  private readonly listeners = new Set<() => void>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {this.listeners.delete(listener)}
  }

  snapshot = () => this.state

  private publish(next: State) {
    this.state = next
    this.listeners.forEach(listener => listener())
  }

  get running() {
    return this.state.phase === 'running' || this.state.phase === 'retrying'
  }

  get pending() {
    return this.state.phase === 'idle' ? null : this.state.run
  }

  get recovery() {
    return this.state.phase === 'uncertain' || this.state.phase === 'retrying' ? this.state.identity : null
  }

  matches(id: string, owner: OperationOwner) {
    return this.state.phase === 'uncertain' && this.state.identity.id === id && this.state.identity.owner === owner
  }

  begin(run: Work, owner: OperationOwner, label: string, id?: string) {
    if (this.state.phase === 'idle') {
      this.publish({phase: 'running', run, identity: {owner, label, id: id ?? crypto.randomUUID()}})
      return true
    }
    if (this.state.phase !== 'uncertain' || this.state.run !== run) return false
    this.publish({...this.state, phase: 'retrying'})
    return true
  }

  settle(run: Work, uncertain: boolean) {
    if (this.state.phase === 'idle' || this.state.run !== run) return
    this.publish(uncertain ? {...this.state, phase: 'uncertain'} : {phase: 'idle'})
  }

  acknowledge() {
    if (this.state.phase === 'uncertain') this.publish({phase: 'idle'})
  }
}

export function useWorkspaceOperation() {
  const [operation] = useState(() => new WorkspaceOperation())
  useSyncExternalStore(operation.subscribe, operation.snapshot, operation.snapshot)
  return operation
}
