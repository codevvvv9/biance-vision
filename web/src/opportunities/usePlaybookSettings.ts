import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '@biance/shared-ui'
import type { PlaybookDefinition, PlaybookId, PlaybookSettings } from 'biance-vision-brooks'

/**
 * 手册抽屉的数据源（组件自包含，不依赖 useOpportunities）：
 * GET  /opportunities/playbooks          已发布手册定义（含文档）+ 当前用户设置（一次拿全）
 * PUT  /opportunities/playbooks/:id/settings
 * POST /opportunities/playbooks/:id/reset
 * 手册列表是动态的（admin 发布后 ≤30 秒进入本列表）；内置两本 id 不变。
 */

/** 已发布手册定义 + 手册原文（查看手册原文用） */
export type PlaybookDefinitionWithDoc = PlaybookDefinition & { docMd: string | null }

/** GET /playbooks 里设置行的线上形状（server StoredSettings 的传输视图） */
export interface StoredSettings extends PlaybookSettings {
  settingsKey: string
  effectiveAt: number
  updatedAt: number
}

/**
 * 「已保存」判定单点：未保存过时服务端返回 settingsKey='' / updatedAt=0（store.getSettings）。
 * 已保存（设置行存在）才在监控（worker 只扫 opportunity_settings 里 enabled 且过基线的手册）。
 */
export function isSaved(row: StoredSettings | undefined): boolean {
  return (row?.updatedAt ?? 0) > 0
}

interface PlaybooksPayload {
  playbooks: PlaybookDefinitionWithDoc[]
  settings: StoredSettings[]
}

export interface PlaybookSettingsApi {
  /** 已发布手册定义（含文档），按服务端顺序 */
  bookIds: PlaybookId[]
  definitions: Partial<Record<PlaybookId, PlaybookDefinitionWithDoc>>
  settings: Partial<Record<PlaybookId, StoredSettings>>
  loadError: boolean
  /** 重新拉取设置（抽屉保存后页面级实例用它同步状态行/纪律栏） */
  reload: () => Promise<void>
  /** 保存成功返回服务端回传的规范设置（抽屉以此回填，保证显示后端真值） */
  save: (id: PlaybookId, settings: PlaybookSettings) => Promise<StoredSettings>
  /** 恢复手册默认（服务端 reset 单点返回默认值） */
  reset: (id: PlaybookId) => Promise<StoredSettings>
}

export function usePlaybookSettings(open: boolean): PlaybookSettingsApi {
  const [payload, setPayload] = useState<PlaybooksPayload | null>(null)
  const [loadError, setLoadError] = useState(false)

  const reload = useCallback(async (): Promise<void> => {
    try {
      const data = await api<PlaybooksPayload>('/opportunities/playbooks')
      setPayload(data)
      setLoadError(false)
    } catch {
      setLoadError(true)
    }
  }, [])

  useEffect(() => {
    if (open) void reload()
  }, [open, reload])

  const save = useCallback(async (id: PlaybookId, settings: PlaybookSettings): Promise<StoredSettings> => {
    const data = await api<{ settings: StoredSettings }>(
      `/opportunities/playbooks/${encodeURIComponent(id)}/settings`,
      { method: 'PUT', body: settings },
    )
    setPayload((prev) => prev ? { ...prev, settings: prev.settings.map((row) => row.playbookId === id ? data.settings : row) } : prev)
    return data.settings
  }, [])

  const reset = useCallback(async (id: PlaybookId): Promise<StoredSettings> => {
    const data = await api<{ settings: StoredSettings }>(
      `/opportunities/playbooks/${encodeURIComponent(id)}/reset`,
      { method: 'POST' },
    )
    setPayload((prev) => prev ? { ...prev, settings: prev.settings.map((row) => row.playbookId === id ? data.settings : row) } : prev)
    return data.settings
  }, [])

  const definitions = useMemo(() => {
    const map: Partial<Record<PlaybookId, PlaybookDefinitionWithDoc>> = {}
    for (const def of payload?.playbooks ?? []) map[def.id] = def
    return map
  }, [payload])

  const bookIds = useMemo(() => (payload?.playbooks ?? []).map((def) => def.id), [payload])

  const settings = useMemo(() => {
    const map: Partial<Record<PlaybookId, StoredSettings>> = {}
    for (const row of payload?.settings ?? []) map[row.playbookId] = row
    return map
  }, [payload])

  return { bookIds, definitions, settings, loadError, reload, save, reset }
}
