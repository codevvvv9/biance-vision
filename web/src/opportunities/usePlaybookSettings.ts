import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '@biance/shared-ui'
import type { PlaybookDefinition, PlaybookId, PlaybookSettings } from 'biance-vision-brooks'

/**
 * T14 手册抽屉的数据源（组件自包含，不依赖 useOpportunities）：
 * GET  /opportunities/playbooks          两本手册定义 + 当前用户设置（一次拿全）
 * PUT  /opportunities/playbooks/:id/settings
 * POST /opportunities/playbooks/:id/reset
 */

/** GET /playbooks 里设置行的线上形状（server StoredSettings 的传输视图） */
export interface StoredSettings extends PlaybookSettings {
  settingsKey: string
  effectiveAt: number
  updatedAt: number
}

interface PlaybooksPayload {
  playbooks: PlaybookDefinition[]
  settings: StoredSettings[]
}

export interface PlaybookSettingsApi {
  definitions: Partial<Record<PlaybookId, PlaybookDefinition>>
  settings: Partial<Record<PlaybookId, StoredSettings>>
  loadError: boolean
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
    const map: Partial<Record<PlaybookId, PlaybookDefinition>> = {}
    for (const def of payload?.playbooks ?? []) map[def.id] = def
    return map
  }, [payload])

  const settings = useMemo(() => {
    const map: Partial<Record<PlaybookId, StoredSettings>> = {}
    for (const row of payload?.settings ?? []) map[row.playbookId] = row
    return map
  }, [payload])

  return { definitions, settings, loadError, save, reset }
}
