/**
 * 全站线性图标（docs/ui-style-guide.md §3.1）：
 * 一律 SVG（16px、currentColor、1.6px 描边、圆角端点），不用 emoji 或 Unicode 字符当图标。
 * 装饰性图标 aria-hidden；图标按钮自己带 aria-label。尺寸/对齐由 base.css 的 .ui-ico 兜底。
 */
export type IconProps = { className?: string }

function Svg({ className, children }: IconProps & { children: React.ReactNode }): JSX.Element {
  return (
    <svg className={`ui-ico${className ? ` ${className}` : ''}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  )
}

export const IconArrowUpRight = (p: IconProps): JSX.Element => <Svg {...p}><path d="M4 12l8-8M6.5 4H12v5.5" /></Svg>
export const IconArrowDownRight = (p: IconProps): JSX.Element => <Svg {...p}><path d="M4 4l8 8M12 6.5V12H6.5" /></Svg>
export const IconArrowUp = (p: IconProps): JSX.Element => <Svg {...p}><path d="M8 13V3M4 7l4-4 4 4" /></Svg>
export const IconArrowDown = (p: IconProps): JSX.Element => <Svg {...p}><path d="M8 3v10M4 9l4 4 4-4" /></Svg>
export const IconCaretUp = (p: IconProps): JSX.Element => <Svg {...p}><path d="M4 10l4-4 4 4" /></Svg>
export const IconCaretDown = (p: IconProps): JSX.Element => <Svg {...p}><path d="M4 6l4 4 4-4" /></Svg>
export const IconChevronRight = (p: IconProps): JSX.Element => <Svg {...p}><path d="M6 4l4 4-4 4" /></Svg>
export const IconChevronLeft = (p: IconProps): JSX.Element => <Svg {...p}><path d="M10 4L6 8l4 4" /></Svg>
export const IconCheck = (p: IconProps): JSX.Element => <Svg {...p}><path d="M3 8.5l3.2 3.2L13 5" /></Svg>
export const IconCross = (p: IconProps): JSX.Element => <Svg {...p}><path d="M4 4l8 8M12 4l-8 8" /></Svg>
export const IconClose = IconCross
export const IconMinus = (p: IconProps): JSX.Element => <Svg {...p}><path d="M3.5 8h9" /></Svg>
export const IconPlus = (p: IconProps): JSX.Element => <Svg {...p}><path d="M8 3.5v9M3.5 8h9" /></Svg>
export const IconClock = (p: IconProps): JSX.Element => <Svg {...p}><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.4 1.6" /></Svg>
export const IconBell = (p: IconProps): JSX.Element => <Svg {...p}><path d="M4 11.5h8M5 11.5V7a3 3 0 016 0v4.5M6.8 13.5h2.4M8 2v1" /></Svg>
export const IconSliders = (p: IconProps): JSX.Element => <Svg {...p}><path d="M3 5h10M3 11h10" /><circle cx="6" cy="5" r="1.8" /><circle cx="10.5" cy="11" r="1.8" /></Svg>
export const IconCandles = (p: IconProps): JSX.Element => <Svg {...p}><path d="M4.5 3v10M11.5 4v9M3 5.5h3v5H3zM10 6h3v4h-3z" /></Svg>
export const IconPulse = (p: IconProps): JSX.Element => <Svg {...p}><path d="M2 8.5h2.6L6.2 4l2.6 8 1.6-4.5H14" /></Svg>
export const IconLock = (p: IconProps): JSX.Element => <Svg {...p}><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5.5a2.5 2.5 0 015 0V7" /></Svg>
export const IconInfo = (p: IconProps): JSX.Element => <Svg {...p}><circle cx="8" cy="8" r="6" /><path d="M8 7.5v3.5M8 5.2v.2" /></Svg>
export const IconRefresh = (p: IconProps): JSX.Element => <Svg {...p}><path d="M13 8a5 5 0 01-8.6 3.5M3 8a5 5 0 018.6-3.5M11.5 2.5v2.3h-2.3M4.5 13.5v-2.3h2.3" /></Svg>
export const IconBook = (p: IconProps): JSX.Element => <Svg {...p}><path d="M3 3.5h4a2 2 0 012 2V13a1.5 1.5 0 00-1.5-1.5H3zM13 3.5H9.5a2 2 0 00-1.5.7V13a1.5 1.5 0 011.5-1.5H13z" /></Svg>
export const IconOff = (p: IconProps): JSX.Element => <Svg {...p}><path d="M3 3l10 10M12 6.5a5 5 0 011 3.5M8 5.5a5 5 0 00-3.5 1.4M4.5 7.8A5 5 0 003 10" /></Svg>
export const IconGrid = (p: IconProps): JSX.Element => <Svg {...p}><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="1" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1" /><rect x="9" y="9" width="4.5" height="4.5" rx="1" /></Svg>
export const IconSpark = (p: IconProps): JSX.Element => <Svg {...p}><path d="M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6z" /></Svg>
export const IconBolt = (p: IconProps): JSX.Element => <Svg {...p}><path d="M9 2L4 9h4l-1 5 5-7H8z" /></Svg>
export const IconRobot = (p: IconProps): JSX.Element => <Svg {...p}><rect x="3" y="5.5" width="10" height="7.5" rx="2" /><path d="M8 3v2.5M6 9h.01M10 9h.01M6 11h4" /></Svg>
export const IconMenu = (p: IconProps): JSX.Element => <Svg {...p}><path d="M3 5h10M3 8h10M3 11h10" /></Svg>
export const IconSearch = (p: IconProps): JSX.Element => <Svg {...p}><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5L14 14" /></Svg>
export const IconSnow = (p: IconProps): JSX.Element => <Svg {...p}><path d="M8 2v12M3 5l10 6M13 5L3 11" /></Svg>
export const IconPen = (p: IconProps): JSX.Element => <Svg {...p}><path d="M3 13h10M4 10.5l7-7 2.5 2.5-7 7H4z" /></Svg>
export const IconExpand = (p: IconProps): JSX.Element => <Svg {...p}><path d="M6 2.5H3.5a1 1 0 0 0-1 1V6M10 2.5h2.5a1 1 0 0 1 1 1V6M2.5 10v2.5a1 1 0 0 0 1 1H6M13.5 10v2.5a1 1 0 0 1-1 1H10" /></Svg>
export const IconShrink = (p: IconProps): JSX.Element => <Svg {...p}><path d="M6 2.5v2.5a1 1 0 0 1-1 1H2.5M10 2.5v2.5a1 1 0 0 0 1 1h2.5M2.5 10h2.5a1 1 0 0 1 1 1v2.5M13.5 10H11a1 1 0 0 0-1 1v2.5" /></Svg>
export const IconEye = (p: IconProps): JSX.Element => <Svg {...p}><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" /><circle cx="8" cy="8" r="2" /></Svg>
export const IconEyeOff = (p: IconProps): JSX.Element => <Svg {...p}><path d="M2.5 2.5l11 11" /><path d="M6.4 6.4a2 2 0 0 0 2.8 2.8" /><path d="M9.9 4.4A6.3 6.3 0 0 0 8 3.9C3.9 3.9 1.5 8 1.5 8a10 10 0 0 0 2.4 2.8M13 5.9c.9.8 1.5 1.6 1.5 2.1 0 0-2.4 4.1-6.5 4.1a6 6 0 0 1-2.2-.4" /></Svg>
