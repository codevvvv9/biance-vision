import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  analyzeBrooks, INTERVAL_MS, STRUCTURE_ALERT_MIN_BARS, STRUCTURE_ALERT_PATH, STRUCTURE_ALERT_WINDOW, structureAlertSwingK,
} from 'biance-vision-brooks'
import type { CandleRow, StructureAlertEvent } from 'biance-vision-brooks'
import { api } from '../api'
import BrooksChart from '../brooks/BrooksChart'
import { contentLocale } from '../i18n'
import { useMarket } from '../market/MarketContext'
import { fmtDateTime } from '../utils'
import { formatStructureAlert, structureAlertScaleLabel } from '../market/structureAlertLabels'

export default function StructureAlertDetail({ id, onClose }: { id: string; onClose: () => void }): JSX.Element {
  const { t } = useTranslation('alerts')
  const { upColor } = useMarket()
  const [event, setEvent] = useState<StructureAlertEvent | null>(null)
  const [candles, setCandles] = useState<CandleRow[]>([])
  const [error, setError] = useState<'eventError' | 'chartError' | null>(null)
  const locale = contentLocale()

  useEffect(() => {
    const abort = new AbortController()
    void (async () => {
      let data: { event: StructureAlertEvent }
      try {
        data = await api(STRUCTURE_ALERT_PATH + '/history/' + encodeURIComponent(id), { signal: abort.signal })
        if (abort.signal.aborted) return
        setEvent(data.event)
      } catch {
        if (!abort.signal.aborted) setError('eventError')
        return
      }
      const { symbol, marketType } = data.event.rule
      const { knownAt, interval, openTime } = data.event
      const query = new URLSearchParams({
        symbol, marketType, interval, priceType: 'trade',
        asOf: String(knownAt), to: String(openTime), limit: String(STRUCTURE_ALERT_WINDOW),
      })
      try {
        const result = await api<{ candles: CandleRow[] }>('/market/candles?' + query, { signal: abort.signal })
        if (abort.signal.aborted) return
        const closed = result.candles.filter((candle) => candle.isClosed && candle.closeTime <= knownAt)
        if (closed.at(-1)?.openTime !== openTime) {
          setError('chartError')
          return
        }
        let start = closed.length - 1
        while (start > 0 && closed[start].openTime - closed[start - 1].openTime === INTERVAL_MS[interval]) start--
        setCandles(closed.slice(start))
      } catch {
        if (!abort.signal.aborted) setError('chartError')
      }
    })()
    return () => abort.abort()
  }, [id])

  const bars = candles.map((candle) => ({
    time: candle.openTime, closeTime: candle.closeTime,
    open: Number(candle.open), high: Number(candle.high), low: Number(candle.low),
    close: Number(candle.close), volume: Number(candle.volume), quoteVolume: Number(candle.quoteVolume), closed: true,
  }))
  // 命中是按规则自己的摆动尺度评估的：详情图必须用同一尺度重算，否则图上的结构与触发原因对不上
  const swingK = structureAlertSwingK(event?.swingK)
  const analysis = event && bars.length >= STRUCTURE_ALERT_MIN_BARS
    ? analyzeBrooks(bars, { swingK, asOf: event.knownAt, locale })
    : null

  return (
    <section className="panel structure-alert-detail" aria-labelledby="structure-event-title">
      <div className="structure-alert-heading">
        <h2 id="structure-event-title">{event?.rule.symbol ?? t('structure.detail')}</h2>
        <button type="button" className="btn btn-ghost" onClick={onClose}>{t('structure.back')}</button>
      </div>
      {event && <>
        <p>{formatStructureAlert(t, event)}</p>
        <dl className="structure-alert-evidence">
          <div><dt>{t('structure.confirmedAt')}</dt><dd>{fmtDateTime(event.knownAt)}</dd></div>
          <div><dt>{t('structure.closePrice')}</dt><dd>{event.close}</dd></div>
          <div><dt>Always In</dt><dd>{t(`structure.direction.${event.alwaysIn}`)}</dd></div>
          <div><dt>{t('structure.structure')}</dt><dd>{t(`structure.direction.${event.structure}`)}</dd></div>
          <div><dt>{t('brooks:swingScale')}</dt><dd>{structureAlertScaleLabel(t, swingK)} · k={swingK}</dd></div>
          <div><dt>{t('structure.version')}</dt><dd>{event.engineVersion}</dd></div>
        </dl>
        {bars.length > 0 && <BrooksChart bars={bars} analysis={analysis} upColor={upColor} highlightTime={event.openTime}
          display={{ swings: true, legs: false, ema: false, io: false, signals: true, regime: false }}
          frame={{
            className: 'structure-alert-chart',
            symbol: event.rule.symbol,
            interval: event.interval,
            focusTitle: event.rule.symbol,
            focusSubtitle: formatStructureAlert(t, event),
          }} />}
      </>}
      {error ? <p role="alert">{t(`structure.${error}`)}</p>
        : bars.length === 0 && <p role="status">{t('structure.loading')}</p>}
    </section>
  )
}
