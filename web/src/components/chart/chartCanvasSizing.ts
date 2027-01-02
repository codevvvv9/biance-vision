/**
 * klinecharts 9.8 画布尺寸修正（根治「放大 / 全屏 / 改尺寸后坐标轴发糊、被拉伸」）。
 *
 * 原因：Chrome 下 klinecharts 不按 devicePixelRatio 设置画布背衬尺寸，而是给每个画布挂一个
 * box: 'device-pixel-content-box' 的 ResizeObserver，背衬与它内部记录的画布尺寸都靠这个观察器刷新。
 * 当挂载点在 DOM 里搬家（放大态把图表搬进浮层 / 收回）或容器在同一帧里大幅变化时，
 * y 轴画布的观察器不会触发 → klinecharts 记住的 y 轴高度停留在旧值，之后 update(w, h) 被判定
 * 「尺寸没变」直接跳过，轴画布 CSS 高度与背衬高度脱节（表现为轴标签放大、模糊）。
 *
 * 修法：让 klinecharts 启动时的特性探测返回「不支持」——它随即走 Firefox / Safari 的那条路径：
 * update() 里按 devicePixelRatio 同步设置背衬尺寸，并用 matchMedia(resolution) 监听 DPR 变化。
 * 这是库自己的正式路径，只是 Chrome 上默认不用。
 *
 * 做法是包一层 ResizeObserver：仅当「观察 document.body 且 box 为 device-pixel-content-box」
 * （即库的特性探测调用）时抛错；其余观察（含库给各画布挂的观察器、应用自己的）原样放行。
 */
let patched = false

export function ensureChartCanvasSizing(): void {
  if (patched || typeof window === 'undefined' || typeof window.ResizeObserver !== 'function') return
  patched = true
  const Original = window.ResizeObserver
  class ResizeObserverWithoutDevicePixelBox extends Original {
    observe(target: Element, options?: ResizeObserverOptions): void {
      if (options?.box === 'device-pixel-content-box' && target === document.body) {
        throw new Error('bv-chart: device-pixel-content-box sizing disabled')
      }
      super.observe(target, options)
    }
  }
  window.ResizeObserver = ResizeObserverWithoutDevicePixelBox as typeof ResizeObserver
}
