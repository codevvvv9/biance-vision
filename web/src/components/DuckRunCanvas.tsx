/**
 * 登录页品牌面「小鸭避险」动态：小鸭上下巡游，躲开迎面漂来的 K 线柱
 * （绿涨/红跌），呼应品牌承诺「先避风险，再做判断」。
 * 零依赖 canvas：requestAnimationFrame 自调度（非 setInterval，timer:check 约束），
 * 页签隐藏或面板离开视口自动暂停，prefers-reduced-motion 时只画一帧静态小鸭。
 */
import { useEffect, useRef } from 'react'
import { useReducedMotion } from './fx/useReducedMotion'

interface Candle {
  x: number
  cy: number
  hh: number
  w: number
  bull: boolean
  speed: number
}

interface Duck {
  x: number
  y: number
  vy: number
  tilt: number
}

interface Bubble {
  x: number
  y: number
  r: number
  vy: number
  a: number
}

const DUCK_SCALE = 1

/** 画一只朝右的小鸭（先避风险：背对行情，从容游动） */
function drawDuck(ctx: CanvasRenderingContext2D, duck: Duck, t: number): void {
  const bob = Math.sin(t * 2.1) * 2.4
  ctx.save()
  ctx.translate(duck.x, duck.y + bob)
  ctx.rotate(duck.tilt)
  ctx.scale(DUCK_SCALE, DUCK_SCALE)
  // 光晕
  ctx.shadowColor = 'rgba(245, 204, 88, 0.55)'
  ctx.shadowBlur = 26
  // 身体
  ctx.fillStyle = '#f5cc58'
  ctx.beginPath()
  ctx.ellipse(0, 6, 23, 16, 0, 0, Math.PI * 2)
  ctx.fill()
  // 头
  ctx.beginPath()
  ctx.arc(15, -13, 11.5, 0, Math.PI * 2)
  ctx.fill()
  // 嘴
  ctx.shadowBlur = 0
  ctx.fillStyle = '#f0862e'
  ctx.beginPath()
  ctx.moveTo(24, -15)
  ctx.lineTo(35, -11)
  ctx.lineTo(24, -8)
  ctx.closePath()
  ctx.fill()
  // 眼
  ctx.fillStyle = '#1d2735'
  ctx.beginPath()
  ctx.arc(18, -16, 2.2, 0, Math.PI * 2)
  ctx.fill()
  // 翅膀
  ctx.fillStyle = '#e6b433'
  ctx.beginPath()
  ctx.ellipse(-5, 5, 11, 7, -0.35, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

export default function DuckRunCanvas(): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  const reduced = useReducedMotion()

  useEffect(() => {
    const canvas = ref.current
    const host = canvas?.parentElement
    if (!canvas || !host) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const state = {
      w: 0,
      h: 0,
      raf: 0,
      last: 0,
      nextSpawn: 400,
      candles: [] as Candle[],
      bubbles: [] as Bubble[],
      duck: { x: 0, y: 0, vy: 0, tilt: 0 } as Duck,
      visible: true,
    }

    const resize = (): void => {
      const w = host.clientWidth
      const h = host.clientHeight
      if (!w || !h) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      state.w = w
      state.h = h
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      canvas.style.width = `${w}px`
      canvas.style.height = `${h}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      if (!state.duck.x) {
        state.duck.x = Math.round(w * 0.16)
        state.duck.y = Math.round(h * 0.36)
      }
    }

    const spawn = (now: number): void => {
      if (now < state.nextSpawn) return
      state.nextSpawn = now + 900 + Math.random() * 900
      const h = state.h
      state.candles.push({
        x: state.w + 30,
        cy: 60 + Math.random() * (h * 0.62),
        hh: 22 + Math.random() * 66,
        w: 13 + Math.random() * 5,
        bull: Math.random() < 0.5,
        speed: 0.09 + Math.random() * 0.05, // px per ms，随宽度略提速
      })
    }

    const step = (now: number): void => {
      state.raf = requestAnimationFrame(step)
      if (!state.visible || document.hidden) {
        state.last = now
        return
      }
      const dt = Math.min(now - state.last, 64)
      state.last = now
      const { w, h } = state
      ctx.clearRect(0, 0, w, h)

      spawn(now)
      const duckX = state.duck.x
      // 更新障碍：右→左漂移；越界移除
      state.candles = state.candles.filter((c) => {
        c.x -= c.speed * dt
        return c.x > -60
      })
      // 避险 AI：小鸭 x 前沿 ±48px 走廊内，命中即把目标 Y 推离柱心
      const desired: { y: number; w: number }[] = []
      for (const c of state.candles) {
        if (Math.abs(c.x - duckX) < 52) desired.push({ y: c.cy, w: c.hh + 34 })
      }
      const duck = state.duck
      let targetY = duck.y
      if (desired.length > 0) {
        // 找空隙：候选位置 = 柱间安全带 / 顶 / 底
        const margins = desired.slice().sort((a, b) => a.y - b.y)
        const lo = 44
        const hi = h * 0.72
        const gaps: number[] = []
        let prev = lo
        for (const m of margins) {
          const top = m.y - m.w
          const bottom = m.y + m.w
          if (top - prev > 56) gaps.push((prev + top) / 2)
          prev = bottom
        }
        if (hi - prev > 56) gaps.push((prev + hi) / 2)
        if (gaps.length > 0) {
          targetY = gaps.reduce((best, g) => (Math.abs(g - duck.y) < Math.abs(best - duck.y) ? g : best), gaps[0])
        }
      }
      // 弹簧趋近 + 轻微摇摆
      targetY += Math.sin(now * 0.0011) * 14
      duck.vy += (targetY - duck.y) * 0.0026 * dt
      duck.vy *= 0.92
      duck.y = Math.max(40, Math.min(h * 0.78, duck.y + duck.vy * dt * 0.06))
      duck.tilt = Math.max(-0.3, Math.min(0.3, duck.vy * 0.02))

      // 尾泡
      if (Math.random() < 0.12) {
        state.bubbles.push({ x: duck.x - 26, y: duck.y + 8, r: 1.4 + Math.random() * 2, vy: 0.02 + Math.random() * 0.02, a: 0.5 })
      }
      state.bubbles = state.bubbles.filter((b) => {
        b.y -= b.vy * dt
        b.x -= 0.012 * dt
        b.a -= 0.0004 * dt
        return b.a > 0.04
      })
      ctx.strokeStyle = 'rgba(160, 220, 235, 0.7)'
      for (const b of state.bubbles) {
        ctx.globalAlpha = b.a
        ctx.beginPath()
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2)
        ctx.stroke()
      }
      ctx.globalAlpha = 1

      // K 线柱（半透明，保证文案可读）
      for (const c of state.candles) {
        const color = c.bull ? '53, 208, 160' : '242, 86, 124'
        ctx.fillStyle = `rgba(${color}, 0.4)`
        ctx.strokeStyle = `rgba(${color}, 0.55)`
        ctx.lineWidth = 1.6
        const x = c.x - c.w / 2
        ctx.fillRect(x, c.cy - c.hh, c.w, c.hh * 2)
        ctx.beginPath()
        ctx.moveTo(c.x, c.cy - c.hh - 12)
        ctx.lineTo(c.x, c.cy + c.hh + 12)
        ctx.stroke()
        ctx.fillStyle = `rgba(${color}, 0.16)`
        ctx.fillRect(x - 2, c.cy - c.hh - 2, c.w + 4, 3)
      }

      // 水纹 + 小鸭
      ctx.strokeStyle = 'rgba(120, 200, 220, 0.35)'
      ctx.lineWidth = 1.2
      ctx.beginPath()
      ctx.ellipse(duck.x, duck.y + 24 + Math.sin(now * 0.002) * 1.5, 34, 5, 0, 0, Math.PI * 2)
      ctx.stroke()
      drawDuck(ctx, duck, now * 0.001)
    }

    const onVisibility = (): void => {
      state.visible = !document.hidden
    }

    resize()
    if (reduced) {
      // 静态一帧：小鸭悬停 + 两根远景柱
      const duck = { x: Math.round(state.w * 0.16), y: Math.round(state.h * 0.36), vy: 0, tilt: 0 }
      drawDuck(ctx, duck, 1.2)
      return
    }
    state.raf = requestAnimationFrame((now) => {
      state.last = now
      step(now)
    })
    const ro = new ResizeObserver(() => resize())
    ro.observe(host)
    const io = new IntersectionObserver((entries) => {
      state.visible = entries[0]?.isIntersecting ?? true
    })
    io.observe(canvas)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelAnimationFrame(state.raf)
      ro.disconnect()
      io.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [reduced])

  return <canvas ref={ref} className="duck-run" aria-hidden="true" />
}
