'use client'

import * as responses from '@/lib/response-schemas'

import { useNotice } from "../lib/use-notice"




import { publicName } from '@/lib/public-names'

import { useCallback,useEffect,useRef,useState,type ReactNode } from 'react'


import {
type Opportunity,
type SavedItem,type University
} from '@/lib/catalogue'


import { useCatalogue,useCatalogueRead } from '@/lib/use-catalogue'

import { useCatalogueComparison } from '@/lib/use-catalogue-comparison'

import { useCatalogueLocation } from '@/lib/use-catalogue-location'


import type { CatalogueReference,Workspace } from '@/lib/use-workspace'


import { api } from '@/lib/workspace-api'
















import { noteDrafts,updateNoteDraft,type NoteDraft } from './discovery-notes'

export type Props = {
  workspace: Workspace
  onPrepare: (applicationId?: string) => void
  onAsk?: (reference: CatalogueReference, opener: HTMLButtonElement) => void
  onOpenAssistant?: () => void
  onTracker?: () => void
  renderDeadlineWatch?: (savedId: string) => ReactNode
}

export type BookmarkListener = {onBookmarkChange?: () => void}

export type DiscoveryModel = ReturnType<typeof useDiscovery>

export const noEntries: Opportunity[] = []

export const noUniversities: University[] = []

export function useDiscovery(name: 'explore' | 'saved', workspace: Workspace, onBookmarkChange?: () => void) {
  const data = useCatalogue(workspace)
  const navigation = useCatalogueLocation(name)
  const comparison = useCatalogueComparison(data.context.data?.catalogue.entries ?? null, data.saved.data)
  const [announcement, setAnnouncement] = useNotice()
  const [removal, setRemoval] = useState<{item: Opportunity; saved: SavedItem; draft?: NoteDraft; opener: HTMLElement | null} | null>(null)
  const catalogue = data.context.data?.catalogue
  const entries = catalogue?.entries ?? noEntries
  const universities = data.context.data?.universities ?? noUniversities
  const selection = useRef<string | null>(null)
  const selected = entries.find(item => item.opportunity_id === navigation.view.selected) ??
    data.saved.data?.find(item => item.opportunity_id === navigation.view.selected)?.snapshot
  const showBudget = selected?.kind === 'programme' || comparison.entries.length >= 2
  const readBudget = useCallback(async () => {
    if (!showBudget) return null
    const profile = await api('/profile', responses.ProfileDataSchema)
    return profile.fields?.budget ?? null
  }, [showBudget])
  const budget = useCatalogueRead(readBudget)

  useEffect(() => {
    selection.current = navigation.view.selected
    return () => {selection.current = null}
  }, [navigation.view.selected])

  function savedItem(id: string) {
    return data.saved.data?.find(item => item.opportunity_id === id)
  }

  async function bookmark(item: Opportunity) {
    const previous = savedItem(item.opportunity_id)
    if (previous && noteDrafts.has(item.opportunity_id)) {
      setRemoval({item, saved: previous, draft: noteDrafts.get(item.opportunity_id), opener: document.activeElement instanceof HTMLElement ? document.activeElement : null})
      return
    }
    if (previous) {await removeBookmark(item, previous); return}
    await saveBookmark(item)
  }

  async function saveBookmark(item: Opportunity) {
    if (savedItem(item.opportunity_id) || !await data.bookmark(item)) return
    onBookmarkChange?.()
    setAnnouncement({key: "已收藏 {0}", values: [publicName(item)]})
  }

  async function removeBookmark(item: Opportunity, previous: SavedItem) {
    if (!await data.bookmark(item, previous.revision)) {
      setAnnouncement("未能取消收藏。请核对最新记录后重试。")
      return false
    }
    onBookmarkChange?.()
    if (name === 'saved' && selection.current === item.opportunity_id) navigation.back()
    setAnnouncement({key: "已取消收藏 {0}，可在五分钟内撤销。", values: [publicName(item)]})
    return true
  }

  async function confirmRemoval() {
    if (!removal || data.blocked) return false
    const ok = await removeBookmark(removal.item, removal.saved)
    if (ok) setRemoval(null)
    return ok
  }

  async function undoBookmark(id: string) {
    const restored = await data.undoBookmark(id)
    if (!restored) {
      setAnnouncement("未能撤销。请核对最新收藏，不能覆盖其他页面重新保存的记录。")
      return
    }
    const draft = noteDrafts.get(restored.opportunity_id)
    if (draft && draft.baseline === restored.note) updateNoteDraft(restored.opportunity_id, {...draft, revision: restored.revision})
    onBookmarkChange?.()
    setAnnouncement({key: "已恢复收藏 {0}、备注与原日期提醒设置。", values: [publicName(restored.snapshot)]})
  }

  return {
    ...data,
    navigation,
    comparison,
    announcement,
    removal,
    cancelRemoval: () => setRemoval(null),
    confirmRemoval,
    undoBookmark,
    catalogue,
    entries,
    universities,
    savedItem,
    saveBookmark,
    bookmark,
    budget,
    capability: (item: Opportunity) => catalogue?.preparation_by_id?.[item.opportunity_id],
  }
}
