import assert from 'node:assert/strict'
import test from 'node:test'

const notify = await import('../../web/src/notify.js')
const delivery = await import('../../web/src/alertDelivery.js').catch(() => null)

const entry = {
  id: 'alert-1',
  symbol: 'BTCUSDT',
  message: 'BTCUSDT 突破 65000，现价 65100',
  price: 65100,
  changePct: 2.5,
  triggeredAt: 1_800_000_000_000,
}

function installGlobals(t, windowValue, NotificationValue) {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const oldNotification = Object.getOwnPropertyDescriptor(globalThis, 'Notification')
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: windowValue })
  Object.defineProperty(globalThis, 'Notification', { configurable: true, writable: true, value: NotificationValue })
  t.after(() => {
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (oldNotification) Object.defineProperty(globalThis, 'Notification', oldNotification)
    else Reflect.deleteProperty(globalThis, 'Notification')
  })
}

test('PakePlus permission request uses a requestId and resolves the native result', async (t) => {
  let requestedId = ''
  const bridge = {
    isApp: () => true,
    areNotificationsEnabled: () => false,
    requestNotificationPermission: (id) => { requestedId = id },
  }
  installGlobals(t, { JsBridge: bridge }, undefined)
  assert.equal(notify.notificationState(), 'default')
  const pending = notify.requestNotifications()
  assert.ok(requestedId.length > 0)
  const callback = globalThis.window.__bvNotificationPermissionResult
  assert.equal(typeof callback, 'function')
  callback(requestedId, true)
  assert.equal(await pending, 'granted')
})

test('PakePlus notifications include the stable alert id and symbol deep link', (t) => {
  const shown = []
  installGlobals(t, {
    JsBridge: {
      isApp: () => true,
      areNotificationsEnabled: () => true,
      showNotification: (...args) => { shown.push(args) },
    },
  }, undefined)
  notify.sysNotify(entry)
  assert.deepEqual(shown, [[entry.id, `${entry.symbol} 预警触发`, entry.message, entry.symbol]])
})

test('structure alerts deep-link by path on apps that support it, while price alerts keep the symbol link', (t) => {
  const byPath = []
  const bySymbol = []
  installGlobals(t, {
    JsBridge: {
      isApp: () => true,
      areNotificationsEnabled: () => true,
      showNotification: (...args) => { bySymbol.push(args) },
      showNotificationForPath: (...args) => { byPath.push(args) },
    },
  }, undefined)
  const href = '/alerts?tab=structure&event=8f14e45f-ceea-467f-a9f2-3c1e47b2b1aa'
  notify.sysNotify({ id: '8f14e45f-ceea-467f-a9f2-3c1e47b2b1aa', symbol: 'BTCUSDT', message: '币安现货 · 15 分钟 · 微观尺度 · 双顶' },
    { title: 'BTCUSDT · 结构预警', href })
  assert.deepEqual(byPath, [['8f14e45f-ceea-467f-a9f2-3c1e47b2b1aa', 'BTCUSDT · 结构预警', '币安现货 · 15 分钟 · 微观尺度 · 双顶', href]])
  assert.deepEqual(bySymbol, [], 'a path-aware app must not be sent to the price alerts page')
  notify.sysNotify(entry)
  assert.deepEqual(bySymbol, [[entry.id, `${entry.symbol} 预警触发`, entry.message, entry.symbol]])
  assert.equal(byPath.length, 1)
})

test('apps without the path-aware bridge keep working through the symbol deep link', (t) => {
  const shown = []
  installGlobals(t, {
    JsBridge: {
      isApp: () => true,
      areNotificationsEnabled: () => true,
      showNotification: (...args) => { shown.push(args) },
    },
  }, undefined)
  notify.sysNotify({ id: 'event-legacy', symbol: 'BTCUSDT', message: '双顶' },
    { title: 'BTCUSDT · 结构预警', href: '/alerts?tab=structure&event=event-legacy' })
  assert.deepEqual(shown, [['event-legacy', 'BTCUSDT · 结构预警', '双顶', 'BTCUSDT']])
})

test('ordinary browsers keep Web Notification as a fallback with alert id dedupe tag', (t) => {
  const shown = []
  class FakeNotification {
    static permission = 'granted'
    constructor(title, options) { shown.push({ title, options }) }
  }
  installGlobals(t, {}, FakeNotification)
  notify.sysNotify(entry)
  assert.deepEqual(shown, [{
    title: `${entry.symbol} 预警触发`,
    options: { body: entry.message, tag: entry.id },
  }])
})

test('denied native users can open system notification settings', async (t) => {
  let opened = 0
  installGlobals(t, {
    JsBridge: {
      isApp: () => true,
      areNotificationsEnabled: () => false,
      openNotificationSettings: () => { opened++ },
    },
  }, undefined)
  assert.equal(typeof notify.openNotificationSettings, 'function')
  assert.equal(await notify.openNotificationSettings(), true)
  assert.equal(opened, 1)
})

test('revoking native permission after a grant is reported as denied', async (t) => {
  let enabled = false
  installGlobals(t, {
    JsBridge: {
      isApp: () => true,
      areNotificationsEnabled: () => enabled,
      requestNotificationPermission: (id) => {
        globalThis.window.__bvNotificationPermissionResult(id, true)
      },
    },
  }, undefined)
  assert.equal(await notify.requestNotifications(), 'granted')
  enabled = false
  assert.equal(notify.notificationState(), 'denied')
})

test('browser environments cannot open native settings', async (t) => {
  installGlobals(t, {}, undefined)
  assert.equal(await notify.openNotificationSettings(), false)
})

test('alert delivery history primes without replay and dedupes live/reconnect/restart', () => {
  assert.ok(delivery, 'AlertDeliveryTracker must exist')
  const values = new Map()
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
  }
  const second = { ...entry, id: 'alert-2', triggeredAt: entry.triggeredAt + 1000 }
  const tracker = new delivery.AlertDeliveryTracker('user-1', storage)
  assert.deepEqual(tracker.historyCandidates([entry]), [])
  assert.equal(tracker.accept(entry), false)
  assert.deepEqual(tracker.historyCandidates([entry, second]), [second])
  assert.equal(tracker.accept(second), true)
  assert.equal(tracker.accept(second), false)

  const restarted = new delivery.AlertDeliveryTracker('user-1', storage)
  assert.deepEqual(restarted.historyCandidates([entry, second]), [])
})

test('structure catch-up uses a persistent high-water cursor instead of a two-minute wall clock window', () => {
  const values = new Map()
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
  }
  const tracker = new delivery.AlertDeliveryTracker('user-cursor', storage, 'structure')
  const initial = { ...entry, id: 'initial', triggeredAt: 1_000 }
  assert.equal(tracker.historySince, undefined)
  assert.deepEqual(tracker.historyCandidates([initial]), [])
  tracker.completeHistory([initial])
  assert.equal(tracker.historySince, 1_000)

  const longDisconnected = { ...entry, id: 'long-disconnected', triggeredAt: 2_000 }
  assert.deepEqual(tracker.historyCandidates([initial, longDisconnected]), [longDisconnected])
  assert.equal(tracker.accept(longDisconnected), true)
  tracker.completeHistory([initial, longDisconnected])
  assert.equal(tracker.historySince, 2_000)

  const restarted = new delivery.AlertDeliveryTracker('user-cursor', storage, 'structure')
  assert.equal(restarted.historySince, 2_000)
  assert.deepEqual(restarted.historyCandidates([initial, longDisconnected]), [])
})

test('structure catch-up cursor survives empty history and does not advance without completion', () => {
  const values = new Map()
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
  }
  const tracker = new delivery.AlertDeliveryTracker('user-empty', storage, 'structure')
  assert.deepEqual(tracker.historyCandidates([]), [])
  tracker.completeHistory([])
  assert.equal(tracker.historySince, 0)
  const next = { ...entry, id: 'after-empty', triggeredAt: 5_000 }
  assert.deepEqual(tracker.historyCandidates([next]), [next])
  assert.equal(tracker.historySince, 0, 'an interrupted presentation must be retried')
  tracker.completeHistory([next])
  assert.equal(tracker.historySince, 5_000)
})

test('alert delivery survives disabled storage', () => {
  assert.ok(delivery)
  const storage = {
    getItem: () => { throw new Error('storage disabled') },
    setItem: () => { throw new Error('storage disabled') },
  }
  const tracker = new delivery.AlertDeliveryTracker('user-no-storage', storage)
  assert.deepEqual(tracker.historyCandidates([entry]), [])
  assert.equal(tracker.accept(entry), false)
  assert.equal(tracker.accept({ ...entry, id: 'alert-new' }), true)
})

test('alert delivery caps both memory and persisted ids at 200', () => {
  assert.ok(delivery)
  const values = new Map()
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
  }
  const tracker = new delivery.AlertDeliveryTracker('user-cap', storage)
  for (let index = 0; index < 205; index++) {
    tracker.accept({ ...entry, id: `alert-${index}`, triggeredAt: entry.triggeredAt + index })
  }
  const persisted = JSON.parse([...values.values()][0])
  assert.equal(persisted.length, 200)
  assert.equal(persisted[0], 'alert-5')
  assert.equal(tracker.accept({ ...entry, id: 'alert-0' }), true)
})


test('native bridge supplies restart-safe permission state instead of relying on Web memory', (t) => {
  let reads = 0
  installGlobals(t, {
    JsBridge: {
      isApp: () => true,
      areNotificationsEnabled: () => false,
      notificationPermissionState: () => { reads++; return 'denied' },
    },
  }, undefined)
  assert.equal(notify.notificationState(), 'denied')
  assert.equal(reads, 1, 'native persisted permission state must be queried')
})

test('native request id falls back when crypto.randomUUID is unavailable', async (t) => {
  installCrypto(t, {
    getRandomValues: (array) => { array.fill(7); return array },
  })
  let requestedId = ''
  installGlobals(t, {
    JsBridge: {
      isApp: () => true,
      areNotificationsEnabled: () => false,
      requestNotificationPermission: (id) => {
        requestedId = id
        globalThis.window.__bvNotificationPermissionResult(id, true)
      },
    },
  }, undefined)
  assert.equal(await notify.requestNotifications(), 'granted')
  assert.ok(requestedId.length >= 12)
})

test('native permission request settles denied after timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => t.mock.timers.reset())
  installCrypto(t, { randomUUID: () => 'timeout-request' })
  installGlobals(t, {
    JsBridge: {
      isApp: () => true,
      areNotificationsEnabled: () => false,
      requestNotificationPermission: () => {},
    },
  }, undefined)
  const pending = notify.requestNotifications()
  t.mock.timers.tick(30000)
  const result = await Promise.race([
    pending,
    new Promise((resolve) => setImmediate(() => resolve('pending'))),
  ])
  assert.equal(result, 'denied')
})

function installCrypto(t, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { configurable: true, writable: true, value })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'crypto', previous)
    else Reflect.deleteProperty(globalThis, 'crypto')
  })
}
