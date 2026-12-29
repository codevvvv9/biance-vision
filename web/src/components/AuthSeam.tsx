/**
 * 登录页双栏的随机折线接缝：两块面板沿一条每次加载随机生成的折线咬合，
 * 折痕用双棱（暗棱/受光棱）+ 落到品牌面的投影做 3D 感，缝底是半透明暗槽，
 * 星点与小鸭行情曲线能从缝里透出来。零依赖 SVG；静态图形，无动画。
 */

export interface SeamPoint {
  /** 折点纵向位置（0–1000 视图单位） */
  y: number
  /** 折点横向偏移 px（相对面板分界中线，±14） */
  dx: number
}

/** mulberry32：可复现的小随机源（同一次挂载内稳定） */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 生成一条随机折线：纵距 90–170，横向抖动 ±14，首尾钉在两端 */
export function makeZigzag(): SeamPoint[] {
  const rand = mulberry32(Math.floor(Math.random() * 0xffffffff))
  const points: SeamPoint[] = [{ y: 0, dx: (rand() * 2 - 1) * 6 }]
  let y = 0
  while (y < 860) {
    y += 90 + rand() * 80
    points.push({ y: Math.min(y, 940), dx: (rand() * 2 - 1) * 14 })
  }
  points.push({ y: 1000, dx: (rand() * 2 - 1) * 6 })
  return points
}

/** 表单面板的 clip-path polygon：左缘沿折线裁切，其余整块保留 */
export function seamClip(points: SeamPoint[]): string {
  const left = points.map((p) => `${p.dx.toFixed(1)}px ${(p.y / 10).toFixed(2)}%`).join(', ')
  return `polygon(${left}, 100% 100%, 100% 0%)`
}

/** SVG 路径：折线本身（dx 相对 40px 视图中线） */
function pathOf(points: SeamPoint[]): string {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${(40 + p.dx).toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
}

export default function AuthSeam({ zigzag }: { zigzag: SeamPoint[] }): JSX.Element {
  const d = pathOf(zigzag)
  // 穿越脉冲的落点：取折线第 3 个折点（无则中点）
  const flashY = zigzag[Math.min(3, zigzag.length - 2)]?.y ?? 500
  // 缝底多边形：沿折线去、沿折线右移 16px 回
  const groove =
    `${pathOf(zigzag)} L ${zigzag
      .slice()
      .reverse()
      .map((p) => `${(56 + p.dx).toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' L ')} Z`
  return (
    <svg
      className="auth-seam"
      viewBox="0 0 320 1000"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="seam-groove" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="rgba(2, 6, 12, 0.06)" />
          <stop offset="0.42" stopColor="rgba(2, 6, 12, 0.6)" />
          <stop offset="0.62" stopColor="rgba(4, 10, 18, 0.5)" />
          <stop offset="1" stopColor="rgba(4, 10, 18, 0.06)" />
        </linearGradient>
      </defs>
      {/* 投影：折线整体左移，模糊黑影落到品牌面上 */}
      <path
        d={d}
        transform="translate(-8, 2)"
        fill="none"
        stroke="rgba(0, 0, 0, 0.55)"
        strokeWidth={9}
        style={{ filter: 'blur(4px)' }}
      />
      {/* 缝底暗槽 */}
      <path d={groove} fill="url(#seam-groove)" />
      {/* 暗棱：折线左下侧的背光边 */}
      <path
        d={d}
        transform="translate(-1.6, -1.2)"
        fill="none"
        stroke="rgba(6, 12, 20, 0.9)"
        strokeWidth={2.6}
      />
      {/* 受光棱：右下侧被环境光照亮的折边 */}
      <path
        d={d}
        transform="translate(1.4, 1.6)"
        fill="none"
        stroke="rgba(150, 226, 236, 0.34)"
        strokeWidth={1.4}
        vectorEffect="non-scaling-stroke"
      />
      {/* 缝心微光：极细青线，让咬合处「有电」 */}
      <path
        d={d}
        fill="none"
        stroke="rgba(96, 232, 240, 0.28)"
        strokeWidth={0.8}
        vectorEffect="non-scaling-stroke"
      />
      <defs>
        <linearGradient id="seam-beam-in" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="rgba(96, 232, 240, 0)" />
          <stop offset="1" stopColor="rgba(190, 248, 252, 0.95)" />
        </linearGradient>
        <linearGradient id="seam-beam-out" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="rgba(190, 248, 252, 0.6)" />
          <stop offset="1" stopColor="rgba(96, 232, 240, 0)" />
        </linearGradient>
      </defs>
      {/* 穿越脉冲：光束从品牌面加速冲向折缝 → 折点上炸开涟漪 → 衰减穿出到表单面 */}
      <g className="seam-travel" transform={`translate(40 ${flashY.toFixed(1)})`}>
        <g className="seam-in">
          <rect x={-96} y={-1.2} width={96} height={2.4} rx={1.2} fill="url(#seam-beam-in)" />
          <circle cx={-2} cy={0} r={2.6} fill="rgba(224, 252, 255, 0.98)" />
          <circle cx={-2} cy={0} r={6} fill="rgba(96, 232, 240, 0.35)" />
        </g>
        <circle className="seam-flash-ring" cx={0} cy={0} r={16} fill="none" stroke="rgba(150, 240, 248, 0.9)" strokeWidth={2} />
        <circle className="seam-flash-ring seam-flash-ring2" cx={0} cy={0} r={24} fill="none" stroke="rgba(96, 232, 240, 0.5)" strokeWidth={1} />
        <circle className="seam-flash-core" cx={0} cy={0} r={8} fill="rgba(224, 252, 255, 0.85)" />
        <g className="seam-out">
          <rect x={0} y={-1.6} width={130} height={3.2} rx={1.6} fill="url(#seam-beam-out)" />
          <circle className="seam-out-dot" cx={4} cy={0} r={3.2} fill="rgba(224, 252, 255, 0.95)" />
          <circle cx={4} cy={0} r={8} fill="rgba(96, 232, 240, 0.3)" />
        </g>
      </g>
    </svg>
  )
}
