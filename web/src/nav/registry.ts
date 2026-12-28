/**
 * 终端导航单一数据源（docs/specs/trading-opportunities.md「终端导航」）：
 * Header 主导航、手机顶栏、研究工作台侧栏全部从 NAV_ITEMS 渲染，禁止再写第二份清单。
 * 注意：导航里没有「重要新闻」；研究终端不在主导航，入口在 Header 用户菜单。
 */
export interface NavItem {
  /** 稳定 id：定位测试与未来按属性控显都用它 */
  id: 'dashboard' | 'priceAction' | 'alerts' | 'eventContracts' | 'opportunities' | 'website' | 'research'
  to: string
  labelKey: string
  order: number
  /** 声明式可见性谓词（缺省对所有登录用户可见） */
  visible?: (researchAccess: { allowed: boolean }) => boolean
  /** 外链（官网，按语言指向 website 域名） */
  external?: boolean
  /** 是否出现在主导航（研究终端为 false，入口在用户菜单） */
  inMainNav?: boolean
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', to: '/dashboard', labelKey: 'nav.overview', order: 10, inMainNav: true },
  { id: 'priceAction', to: '/brooks', labelKey: 'nav.priceAction', order: 20, inMainNav: true },
  // 结构预警页内保留「价格预警 / 结构预警」两个 tab，导航直接落到结构 tab
  { id: 'alerts', to: '/alerts?tab=structure', labelKey: 'nav.structureAlerts', order: 30, inMainNav: true },
  { id: 'eventContracts', to: '/event-contracts', labelKey: 'nav.eventContracts', order: 40, inMainNav: true },
  // 交易机会：登录后默认落地页
  { id: 'opportunities', to: '/opportunities', labelKey: 'nav.opportunities', order: 50, inMainNav: true },
  { id: 'website', to: '', labelKey: 'nav.website', order: 60, external: true, inMainNav: true },
  // 研究终端为会员能力（docs/specs/membership.md）：仅当前有效套餐 research 特性可用时可见；不在主导航
  { id: 'research', to: '/research', labelKey: 'nav.research', order: 70, visible: (a) => a.allowed, inMainNav: false },
]

/** 主导航项（按 order 排序、过滤非主导航项；visible 由调用方按登录态传入） */
export function mainNavItems(researchAccess?: { allowed: boolean }): NavItem[] {
  return NAV_ITEMS.filter((item) => item.inMainNav !== false && (!item.visible || item.visible(researchAccess ?? { allowed: false }))).sort(
    (a, b) => a.order - b.order,
  )
}
