/** Settings → Usage on the PC and the iPhone: which models the bots used, how many tokens, and what it cost.
 *  The hub adds it up from each bot's Hermes records (`/api/usage`); this file shapes it for both apps' bars. */
import type { KeyCheck } from './providerKey'
import { computerWord } from './hub'

export interface UsageModel {
  model: string; name: string; provider: string; cost: number; input: number; output: number; sessions: number
  bots: string[]; estimated: boolean; subscription: boolean
}
export interface UsageBot { profile: string; name: string; cost: number; tokens: number; sessions: number }
export interface UsageDay { date: string; cost: number; tokens: number }
/** One allowance window of a subscription plan (e.g. ChatGPT/Codex "Session" and "Weekly"). */
export interface UsageWindow { label: string; usedPercent: number | null; resetAt: number | null; detail: string | null; scope: string }
export interface Subscription {
  available: boolean; provider?: string; plan?: string | null; title?: string
  windows?: UsageWindow[]; fetchedAt?: number | null; reason?: string
  /** Only on `?summary=subscription`: paid API dollars over the last `days` days. */
  spend?: WeekSpend | null
}
/** What the bots spent through paid APIs (OpenRouter, API keys) lately; a subscription adds nothing. */
export interface WeekSpend { days: number; cost: number; estimated: boolean; top?: { name: string; cost: number }[] }
export interface Usage {
  days: number
  /** Start of the range (epoch seconds): local midnight `days - 1` days ago, so the day columns add up to the total. */
  since?: number
  /** Where the dollars come from: "openrouter" = OpenRouter's own count for the key, split by each bot's records;
   *  "records" = the bots' own records (estimates). `exact` = the range starts and ends where OpenRouter gave a total. */
  billed?: { source: 'openrouter' | 'records'; exact: boolean }
  total: { cost: number; tokens: number; sessions: number; estimated: boolean }
  models: UsageModel[]
  bots: UsageBot[]
  daily: UsageDay[]
  openrouter: KeyCheck | null
  subscription?: Subscription
}

const PROVIDERS: Record<string, string> = {
  openrouter: 'OpenRouter', 'openai-codex': 'ChatGPT', openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google',
  google: 'Google', xai: 'xAI', deepseek: 'DeepSeek', get custom() { return `This ${computerWord()}` }, get ollama() { return `This ${computerWord()}` }, zai: 'Z.ai', nous: 'Nous',
}
const providerName = (slug: string) => PROVIDERS[slug] ?? slug

export const USAGE_RANGES = [7, 30, 90] as const

export const usagePath = (days: number) => `/api/usage?days=${days}&tz=${new Date().getTimezoneOffset()}`

/** The last answer for each range, kept while the app runs, so Usage and costs opens and switches between 7, 30
 *  and 90 days at once and refreshes underneath (Owner, 8 Dec 2026: slow to open and glitchy when switching). */
const keptUsage = new Map<number, Usage>()
const keptListeners = new Set<(days: number, usage: Usage) => void>()
export const usageKept = (days: number): Usage | null => keptUsage.get(days) ?? null
export const keepUsage = (days: number, usage: Usage) => {
  keptUsage.set(days, usage)
  for (const fn of keptListeners) fn(days, usage)
}
/** Told whenever a range's answer is kept, so the meter shows the very number Usage and costs just got. */
export const onUsageKept = (fn: (days: number, usage: Usage) => void) => {
  keptListeners.add(fn)
  return () => { keptListeners.delete(fn) }
}
/** The meter's range: the same 7 days (from local midnight 6 days ago) as Usage and costs' 7 days. */
export const METER_DAYS = 7
/** The plan's windows plus the meter's dollars; `tz` makes the hub answer with the same 7 days as Usage and costs
 *  (8 Dec 2026, Owner: the meter, Usage and the OpenRouter key showed three different numbers). */
export const subscriptionPath = () => `/api/usage?summary=subscription&tz=${new Date().getTimezoneOffset()}`
export const USAGE_REFRESH_MS = 60_000

/** A kept range's dollars in the meter's shape. */
export function spendOf(u: Usage): WeekSpend {
  return {
    days: u.days, cost: u.total.cost, estimated: u.total.estimated,
    top: u.models.filter((m) => m.cost > 0).slice(0, 3).map((m) => ({ name: m.name, cost: m.cost })),
  }
}

export type UsageTone = 'ok' | 'high' | 'full'
export interface MeterWindow { label: string; percent: number; reset: string; tone: UsageTone }
export interface MeterSpend { display: string; label: string; top: { name: string; display: string }[] }
export interface UsageMeter {
  windows: MeterWindow[]; percent: number | null; tone: UsageTone; plan: string; label: string; spend: MeterSpend | null
}

const tone = (percent: number): UsageTone => (percent >= 90 ? 'full' : percent >= 75 ? 'high' : 'ok')

/** The plan meter at the top of Home (iPhone) and the sidebar (PC): one slim bar per allowance window (ChatGPT's
 *  "Session" and "Weekly") and the fullest one's percent. Null when the plan's numbers aren't known, so the app
 *  shows nothing instead of an empty ring (Owner, 7 Dec 2026: redesign it and move it somewhere suitable). */
export function usageMeter(subscription?: Subscription): UsageMeter | null {
  const windows = subscription?.available ? (subscription.windows ?? []).flatMap((window): MeterWindow[] => {
    if (typeof window.usedPercent !== 'number' || !Number.isFinite(window.usedPercent)) return []
    const percent = Math.max(0, Math.min(100, Math.round(window.usedPercent)))
    return [{ label: window.label, percent, reset: resetLabel(window.resetAt), tone: tone(percent) }]
  }).slice(0, 3) : []
  const spend = meterSpend(subscription?.spend)
  if (!subscription || (!windows.length && !spend)) return null
  const percent = windows.length ? Math.max(...windows.map((w) => w.percent)) : null
  const plan = subscriptionTitle(subscription)
  const parts = windows.length ? [`${plan}: ${windows.map((w) => `${w.label} ${w.percent}% used${w.reset ? `, ${w.reset}` : ''}`).join('; ')}`] : []
  if (spend) parts.push(spend.label)
  return { windows, percent, tone: tone(percent ?? 0), plan, label: parts.join('. '), spend }
}

const SHORT_WINDOW = /session|5.?h|hour/i
const LONG_WINDOW = /week|7.?d/i

/** The split ring (Owner, 9 Dec 2026): the top half is the 5-hour window, the bottom half the weekly one. A half
 *  whose window isn't known stays empty. Matched by label, because the order the plan reports them in varies. */
export function meterHalves(meter: UsageMeter | null): { top?: MeterWindow; bottom?: MeterWindow } {
  const windows = meter?.windows ?? []
  return { top: windows.find((w) => SHORT_WINDOW.test(w.label)), bottom: windows.find((w) => LONG_WINDOW.test(w.label)) }
}

/** "in the last 7 days" / "today": the words for a range, the same in the meter and Usage and costs. */
export const rangeWords = (days: number) => (days === 1 ? 'today' : `in the last ${days} days`)

/** Dollars beside the plan meter: what paid API models cost over the last 7 days, the same number and money format
 *  as Usage and costs' 7 days (8 Dec 2026, Owner: add API spend next to the Codex usage; the numbers must agree). A
 *  range without paid usage shows "$0" so the meter keeps its place. "~" = an estimate, as everywhere. */
export function meterSpend(spend?: WeekSpend | null): MeterSpend | null {
  if (!spend || typeof spend.cost !== 'number' || !Number.isFinite(spend.cost)) return null
  const cost = spend.cost
  const when = rangeWords(spend.days)
  return {
    display: `${spend.estimated && cost > 0 ? '~' : ''}${money(cost)}`,
    label: cost > 0 ? `API spend ${when}: ${spend.estimated ? 'about ' : ''}${money(cost)}` : `No paid API usage ${when}`,
    top: (spend.top ?? []).filter((m) => m.cost > 0).slice(0, 3).map((m) => ({ name: m.name, display: money(m.cost) })),
  }
}

export function money(usd: number): string {
  if (!usd) return '$0'
  if (usd < 0.01) return '<$0.01'
  return usd < 100 ? `$${usd.toFixed(2)}` : `$${Math.round(usd).toLocaleString('en-US')}`
}

export function tokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K`
  return String(Math.round(n))
}

/** Bars show money when anything cost money, otherwise tokens (a ChatGPT subscription costs nothing per chat). */
export const byCost = (u: Usage) => u.total.cost > 0

export interface UsageBar { key: string; label: string; detail: string; value: number; display: string }

export function modelBars(u: Usage): UsageBar[] {
  const cost = byCost(u)
  return u.models.slice(0, 12).map((m) => ({
    key: `${m.provider}|${m.model}`,
    label: m.name || m.model,
    detail: [m.subscription ? `${planWho(m.provider)} plan` : providerName(m.provider), `${tokens(m.input + m.output)} tokens`, m.bots.join(', ')].filter(Boolean).join(' · '),
    value: cost ? m.cost : m.input + m.output,
    display: cost ? (m.subscription && !m.cost ? 'Included' : `${m.estimated ? '~' : ''}${money(m.cost)}`) : tokens(m.input + m.output),
  }))
}

export function botBars(u: Usage): UsageBar[] {
  const cost = byCost(u)
  return u.bots.slice(0, 12).map((b) => ({
    key: b.profile, label: b.name, detail: `${b.sessions} chat${b.sessions === 1 ? '' : 's'} · ${tokens(b.tokens)} tokens`,
    value: cost ? b.cost : b.tokens, display: cost ? money(b.cost) : tokens(b.tokens),
  }))
}

/** One column per day; for 90 days, one per week so the columns stay readable on a phone. */
export function dayColumns(u: Usage): { label: string; value: number; display: string }[] {
  const cost = byCost(u)
  const step = u.daily.length > 31 ? 7 : 1
  const out: { label: string; value: number; display: string }[] = []
  for (let i = 0; i < u.daily.length; i += step) {
    const chunk = u.daily.slice(i, i + step)
    const value = chunk.reduce((n, d) => n + (cost ? d.cost : d.tokens), 0)
    const first = new Date(`${chunk[0]!.date}T12:00:00`)
    out.push({
      label: first.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
      value,
      display: cost ? money(value) : tokens(value),
    })
  }
  return out
}

/** "~$1.50 spent since Tue 2 Dec · 120K tokens · 4 chats": the range's start is named, so "7 days" can't be read
 *  as a calendar week or as OpenRouter's own week (which starts on Monday, UTC). */
export function usageHeadline(u: Usage): string {
  const day = sinceDay(u)
  const spent = byCost(u) ? `${u.total.estimated ? '~' : ''}${money(u.total.cost)} spent` : 'No paid usage'
  return `${spent}${day ? ` since ${day}` : ''} · ${tokens(u.total.tokens)} tokens · ${u.total.sessions} chat${u.total.sessions === 1 ? '' : 's'}`
}

/** "Tue 2 Dec": the day the range starts (at midnight, your time), or '' from an older hub. */
export function sinceDay(u: Usage): string {
  if (typeof u.since !== 'number' || !Number.isFinite(u.since)) return ''
  return new Date(u.since * 1000).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}

/** What the OpenRouter key used over its whole life, in the same words in Settings > Models and Usage and costs. */
export function keyUsedText(c: Pick<KeyCheck, 'usage' | 'limit'>): string {
  if (c.usage == null) return ''
  return c.limit != null ? `${money(c.usage)} of ${money(c.limit)} used in total` : `${money(c.usage)} used in total`
}

export function creditLine(c: KeyCheck | null): string {
  // A saved key OpenRouter refuses used to vanish from the screen; say so, so it can be added again (KHA-61).
  if (c?.valid === false) return 'OpenRouter refused the saved key, so its spend can\'t be read. Add the key again in Settings > Models.'
  if (!c || c.usage == null) return ''
  return `OpenRouter key: ${keyUsedText(c)}`
}

/** The note under Usage and costs: where the numbers come from. `where` is "this PC" on the PC, "your PC" on
 *  the iPhone. */
export function usageNote(u: Usage, where: string): string {
  const from = u.billed?.source === 'openrouter'
    ? `OpenRouter money is OpenRouter's own count for your key, split by model, bot and day from each bot's records on ${where}.`
    : `From each bot's own records on ${where}; OpenRouter's bill can differ a little.`
  const plan = u.models.some((m) => m.subscription) ? ` A ${planWho('openai-codex')} plan is included in its monthly price.` : ''
  return `${from} Days start at midnight your time.${u.total.estimated ? ' "~" marks an estimate.' : ''}${plan}`
}

/** "resets in 3h" / "resets Tue 14:00" for a subscription window's reset time (epoch seconds), or ''. */
export function resetLabel(resetAt: number | null | undefined): string {
  if (!resetAt) return ''
  const ms = resetAt * 1000 - Date.now()
  if (ms <= 0) return 'resets now'
  const mins = Math.round(ms / 60000)
  if (mins < 60) return `resets in ${mins}m`
  const hrs = ms / 3.6e6
  if (hrs < 24) return `resets in ${Math.round(hrs)}h`
  const when = new Date(resetAt * 1000)
  return `resets ${when.toLocaleDateString('en-GB', { weekday: 'short' })} ${when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`
}

/** The plan heading, e.g. "ChatGPT Plus plan" when known, else "ChatGPT subscription". */
/** The plan's maker in one word everywhere ("ChatGPT", not Codex or ChatGPT subscription in other places). */
export const planWho = (provider: string) => (provider === 'openai-codex' ? 'ChatGPT' : providerName(provider))

export function subscriptionTitle(s: Subscription): string {
  const who = planWho(s.provider ?? '')
  return s.plan ? `${who} ${s.plan} plan` : `${who} subscription`
}
