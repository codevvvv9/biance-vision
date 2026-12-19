import type { AlertEntry } from './types'

let audioCtx: AudioContext | null = null

/** 预警提示音（WebAudio 合成，无音频资源依赖） */
export function beep(): void {
  try {
    audioCtx ??= new AudioContext()
    if (audioCtx.state === 'suspended') void audioCtx.resume()
    const t0 = audioCtx.currentTime
    const tone = (freq: number, start: number, dur: number): void => {
      const osc = audioCtx!.createOscillator()
      const gain = audioCtx!.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, t0 + start)
      gain.gain.exponentialRampToValueAtTime(0.16, t0 + start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur)
      osc.connect(gain)
      gain.connect(audioCtx!.destination)
      osc.start(t0 + start)
      osc.stop(t0 + start + dur + 0.05)
    }
    tone(880, 0, 0.14)
    tone(1318, 0.16, 0.22)
  } catch {
    /* 浏览器可能拦截未交互前的音频，静默忽略 */
  }
}

export type NotificationPermissionState = NotificationPermission | 'unsupported'

interface PakePlusNotificationBridge {
  isApp: () => boolean
  areNotificationsEnabled?: () => boolean
  notificationPermissionState?: () => NotificationPermissionState
  requestNotificationPermission?: (requestId: string) => void
  showNotification?: (id: string, title: string, body: string, symbol: string) => void
  /** DuckStrat Android v0.1.3 起按站内路径深链（结构预警可直达命中详情）；旧版 App 没有此方法 */
  showNotificationForPath?: (id: string, title: string, body: string, path: string) => void
  openNotificationSettings?: () => void
}

interface PakePlusWindow extends Window {
  JsBridge?: PakePlusNotificationBridge
  __bvNotificationPermissionResult?: (requestId: string, granted: boolean) => void
}

interface PendingNativeRequest {
  resolve: (state: NotificationPermissionState) => void
  timeout: ReturnType<typeof setTimeout>
}

const pendingNativeRequests = new Map<string, PendingNativeRequest>()
const NATIVE_PERMISSION_TIMEOUT_MS = 30_000
let nativePermissionState: NotificationPermissionState = 'default'

function nativeBridge(): PakePlusNotificationBridge | null {
  if (typeof window === 'undefined') return null
  const bridge = (window as PakePlusWindow).JsBridge
  if (!bridge || typeof bridge.isApp !== 'function') return null
  try {
    return bridge.isApp() ? bridge : null
  } catch {
    return null
  }
}

function settleNativePermissionRequest(requestId: string, state: NotificationPermissionState): void {
  const pending = pendingNativeRequests.get(requestId)
  if (!pending) return
  clearTimeout(pending.timeout)
  pendingNativeRequests.delete(requestId)
  nativePermissionState = state
  pending.resolve(state)
}

function createNotificationRequestId(): string {
  const cryptoApi = globalThis.crypto
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID()
  if (typeof cryptoApi?.getRandomValues === 'function') {
    return [...cryptoApi.getRandomValues(new Uint32Array(4))]
      .map((value) => value.toString(16).padStart(8, '0'))
      .join('')
  }
  return `notification-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

export function notificationState(): NotificationPermissionState {
  const bridge = nativeBridge()
  if (bridge) {
    try {
      if (typeof bridge.notificationPermissionState === 'function') {
        const state = bridge.notificationPermissionState()
        if (state === 'granted' || state === 'default' || state === 'denied') {
          nativePermissionState = state
          return state
        }
        return 'unsupported'
      }
      if (typeof bridge.areNotificationsEnabled !== 'function') return 'unsupported'
      if (bridge.areNotificationsEnabled()) return 'granted'
      return nativePermissionState === 'granted' ? 'denied' : nativePermissionState
    } catch {
      return 'unsupported'
    }
  }
  if (typeof Notification === 'undefined') return 'unsupported'
  return Notification.permission
}

export async function requestNotifications(): Promise<NotificationPermissionState> {
  const bridge = nativeBridge()
  if (bridge) {
    if (notificationState() === 'granted') return 'granted'
    if (typeof bridge.requestNotificationPermission !== 'function') return 'unsupported'
    const requestId = createNotificationRequestId()
    const appWindow = window as PakePlusWindow
    appWindow.__bvNotificationPermissionResult = (id, granted) => {
      settleNativePermissionRequest(id, granted ? 'granted' : 'denied')
    }
    const result = new Promise<NotificationPermissionState>((resolve) => {
      const timeout = setTimeout(
        () => settleNativePermissionRequest(requestId, 'denied'),
        NATIVE_PERMISSION_TIMEOUT_MS,
      )
      pendingNativeRequests.set(requestId, { resolve, timeout })
    })
    try {
      bridge.requestNotificationPermission(requestId)
    } catch {
      settleNativePermissionRequest(requestId, 'denied')
    }
    return result
  }
  if (notificationState() !== 'default') return notificationState()
  try {
    return await Notification.requestPermission()
  } catch {
    return 'denied'
  }
}

export async function openNotificationSettings(): Promise<boolean> {
  const bridge = nativeBridge()
  if (!bridge || typeof bridge.openNotificationSettings !== 'function') return false
  try {
    bridge.openNotificationSettings()
    return true
  } catch {
    return false
  }
}

export function sysNotify(
  entry: Pick<AlertEntry, 'id' | 'symbol' | 'message'>,
  options: { title?: string; href?: string } = {},
): void {
  const title = options.title ?? `${entry.symbol} 预警触发`
  const bridge = nativeBridge()
  if (bridge) {
    if (notificationState() !== 'granted') return
    try {
      if (options.href && typeof bridge.showNotificationForPath === 'function') {
        bridge.showNotificationForPath(entry.id, title, entry.message, options.href)
      } else if (typeof bridge.showNotification === 'function') {
        // 旧版 App 只认交易对深链（落在价格预警页）；价格预警本身不带 href，也走这里
        bridge.showNotification(entry.id, title, entry.message, entry.symbol)
      }
    } catch {
      /* 原生通知失败不阻塞行情 */
    }
    return
  }
  if (notificationState() !== 'granted') return
  try {
    const notification = new Notification(title, { body: entry.message, tag: entry.id })
    notification.onclick = () => {
      window.focus()
      window.location.assign(options.href ?? `/alerts?symbol=${encodeURIComponent(entry.symbol)}`)
    }
  } catch {
    /* noop */
  }
}
