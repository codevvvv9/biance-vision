import { useTranslation } from 'react-i18next'

/** T11 占位页：只渲染页头与「后续任务接入」占位；业务由 T12（useOpportunities / 列表 / 详情）接入。 */
export default function OpportunitiesPage(): JSX.Element {
  const { t } = useTranslation()
  return (
    <section className="page">
      <h1>{t('nav.opportunities')}</h1>
      <p className="muted">{t('opportunities:placeholder')}</p>
    </section>
  )
}
