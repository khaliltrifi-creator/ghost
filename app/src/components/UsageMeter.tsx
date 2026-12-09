/** The usage circle at the top of the sidebar, split in two: the top half fills with the 5-hour window, the bottom
 *  half with the weekly one, each from the left (Owner, 9 Dec 2026). Hover shows
 *  each window and the API spend of the last 7 days; a click opens Settings > Usage and costs (9 Dec 2026).
 *  Hidden when neither is known. */
import { useEffect, useState } from 'react'
import { hub } from '../lib/hub'
import { useGroove } from '../lib/store'
import { GHOST_PATH } from '../lib/ghostLogo'
import { METER_DAYS, meterHalves, onUsageKept, spendOf, subscriptionPath, usageMeter, USAGE_REFRESH_MS, type MeterWindow, type Subscription } from '../lib/usage'

// Two half-circles (r 9 around 12,12) with a small gap at 3 and 9 o'clock, both drawn from the left.
const TOP_ARC = 'M3.27 9.82 A9 9 0 0 1 20.73 9.82'
const BOTTOM_ARC = 'M3.27 14.18 A9 9 0 0 0 20.73 14.18'

function Half({ d, window }: { d: string; window?: MeterWindow }) {
  return (
    <g className={`usage-meter-half tone-${window?.tone ?? 'ok'}`}>
      <path d={d} fill="none" stroke="currentColor" opacity=".25" strokeWidth="2.4" strokeLinecap="round" />
      {!!window?.percent && <path d={d} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"
        pathLength="100" strokeDasharray={`${Math.min(window.percent, 100)} 100`} />}
    </g>
  )
}

export function UsageMeter() {
  const conn = useGroove((s) => s.conn)
  const [subscription, setSubscription] = useState<Subscription>()
  useEffect(() => {
    if (conn !== 'open' && conn !== 'demo') return
    let active = true
    let loading = false
    const refresh = async () => {
      if (loading || document.hidden) return
      loading = true
      const value = await hub.rest<Subscription>(subscriptionPath()).catch(() => undefined)
      if (active) setSubscription(value)
      loading = false
    }
    void refresh()
    const timer = window.setInterval(refresh, USAGE_REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh) }
  }, [conn])
  // Usage and costs just got its 7 days: show that very number here too.
  useEffect(() => onUsageKept((days, u) => {
    if (days === METER_DAYS) setSubscription((s) => (s ? { ...s, spend: spendOf(u) } : s))
  }), [])
  const meter = usageMeter(conn === 'open' || conn === 'demo' ? subscription : undefined)
  if (!meter) return null
  const halves = meterHalves(meter)
  return (
    <button className={`usage-meter no-drag tone-${meter.tone}`} aria-label={`Usage and costs. ${meter.label}`}
      onClick={() => useGroove.getState().set({ page: 'settings', settingsStart: 'usage' })}>
      <svg className="usage-meter-ring" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
        <Half d={TOP_ARC} window={halves.top} />
        <Half d={BOTTOM_ARC} window={halves.bottom} />
        {/* Our ghost in the middle, in the colour of the rail's buttons (Owner, 9 Dec 2026) */}
        <svg className="usage-meter-ghost" x="6.75" y="6.75" width="10.5" height="10.5" viewBox="0 0 512 512">
          <path d={GHOST_PATH} fill="currentColor" fillRule="evenodd" />
        </svg>
      </svg>
      <span className="usage-meter-pop" aria-hidden="true">
        {meter.percent !== null && <b>{meter.plan}</b>}
        {meter.windows.map((w) => (
          <span key={w.label} className={`usage-meter-row tone-${w.tone}`}>
            <span>{w.label}</span><span className="usage-meter-track"><i style={{ width: `${w.percent}%` }} /></span>
            <span className="usage-meter-pct">{w.percent}%</span>
            {w.reset && <small>{w.reset}</small>}
          </span>
        ))}
        {meter.spend && (
          <span className="usage-meter-spend-pop">
            <b>API spend, last {METER_DAYS} days</b>
            <span className="usage-meter-spend-total">{meter.spend.label.replace(/^.*?: /, '')}</span>
            {meter.spend.top.map((m) => <span key={m.name} className="usage-meter-spend-row"><span>{m.name}</span><span>{m.display}</span></span>)}
          </span>
        )}
      </span>
    </button>
  )
}
