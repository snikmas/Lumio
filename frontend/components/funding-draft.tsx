'use client'

import {createContext, useContext, useState, type ReactNode} from 'react'
import type {SavedComparison} from '@/lib/funding-comparisons'
import type {Limit} from '@/lib/funding-costs'
import type {Lead, Route} from '@/lib/funding-routes'

type DraftLead = Lead & {awaitingProfileCurrency?: boolean}

type Draft = {
  limit: Limit
  budgetInitialized: boolean
  cities: string
  firm: boolean
  leads: DraftLead[]
  active: number
  school: string
  programme: string
}

function useDraftState() {
  const [draft, setDraft] = useState<Draft | null>(null)
  const [target, setTarget] = useState<'saved' | {comparison: SavedComparison} | {route: Route; programmeOffset: number} | null>(null)
  const [expanded, setExpanded] = useState(false)
  return {draft, setDraft, target, setTarget, expanded, setExpanded}
}

const FundingContext = createContext<ReturnType<typeof useDraftState> | null>(null)

// Keep unsaved estimates and the budget in memory for this workspace only.
export function FundingDraftProvider({children}: {children: ReactNode}) {
  const value = useDraftState()
  return <FundingContext.Provider value={value}>{children}</FundingContext.Provider>
}

export function useFundingDraft() {
  const workspace = useContext(FundingContext)
  const standalone = useDraftState()
  return workspace ?? standalone
}
