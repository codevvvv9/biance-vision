import { useTranslation } from 'react-i18next'

/** T11 占位页：只渲染页头与「后续任务接入」占位；业务由 T13（四档梯子 / 对照表 / 下单结算）接入。 */
export default function EventContractsPage(): JSX.Element {
  const { t } = useTranslation()
  return (
    <section className="page">
      <h1>{t('nav.eventContracts')}</h1>
      <p className="muted">{t('opportunities:placeholder')}</p>
    </section>
  )
}
