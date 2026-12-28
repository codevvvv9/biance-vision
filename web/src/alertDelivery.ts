type DeliverableAlert = { id: string; triggeredAt: number }

interface AlertDeliveryStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
}

const MAX_SEEN_IDS = 200

export class AlertDeliveryTracker {
  private readonly key: string
  private readonly storage?: AlertDeliveryStorage
  private readonly topic?: 'structure' | 'opportunity'
  private readonly seen = new Set<string>()
  private initialized = false
  private cursor: number | null = null

  constructor(owner: string, storage?: AlertDeliveryStorage, topic?: 'structure' | 'opportunity') {
    this.topic = topic
    this.key = topic ? `bv.alert-delivery.v2.${topic}.${owner}` : `bv.alert-delivery.v1.${owner}`
    this.storage = storage ?? (typeof localStorage === 'undefined' ? undefined : localStorage)
    let raw: string | null | undefined
    try {
      raw = this.storage?.getItem(this.key)
    } catch {
      return
    }
    if (!raw) return
    try {
      const saved = JSON.parse(raw) as unknown
      const ids = Array.isArray(saved)
        ? saved
        : saved && typeof saved === 'object' && Array.isArray((saved as { ids?: unknown }).ids)
          ? (saved as { ids: unknown[] }).ids
          : []
      for (const id of ids) if (typeof id === 'string') this.seen.add(id)
      if (!Array.isArray(saved) && saved && typeof saved === 'object') {
        const cursor = (saved as { cursor?: unknown }).cursor
        if (typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0) this.cursor = cursor
      }
      this.initialized = true
    } catch {
      return
    }
  }

  get historySince(): number | undefined {
    if (this.topic !== 'structure' || !this.initialized) return undefined
    return this.cursor ?? 0
  }

  accept(entry: DeliverableAlert): boolean {
    if (this.seen.has(entry.id)) return false
    this.seen.add(entry.id)
    if (this.topic === 'structure') this.advanceCursor([entry])
    this.persist()
    return true
  }

  historyCandidates<T extends DeliverableAlert>(entries: T[]): T[] {
    if (!this.initialized) {
      for (const entry of entries) this.seen.add(entry.id)
      this.initialized = true
      if (this.topic === 'structure') this.advanceCursor(entries)
      this.persist()
      return []
    }
    return entries.filter((entry) => !this.seen.has(entry.id)).sort((a, b) => a.triggeredAt - b.triggeredAt)
  }

  completeHistory<T extends DeliverableAlert>(entries: T[]): void {
    if (this.topic !== 'structure') return
    this.initialized = true
    this.advanceCursor(entries)
    this.persist()
  }

  private advanceCursor(entries: DeliverableAlert[]): void {
    let next = this.cursor ?? 0
    for (const entry of entries) {
      if (Number.isSafeInteger(entry.triggeredAt) && entry.triggeredAt >= 0) next = Math.max(next, entry.triggeredAt)
    }
    this.cursor = next
  }

  private persist(): void {
    const ids = [...this.seen].slice(-MAX_SEEN_IDS)
    this.seen.clear()
    for (const id of ids) this.seen.add(id)
    try {
      this.storage?.setItem(this.key, JSON.stringify(this.topic === 'structure' ? { ids, cursor: this.cursor ?? 0 } : ids))
    } catch {
      return
    }
  }
}
