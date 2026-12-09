import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

registerHooks({
  resolve(specifier, context, next) {
    // usage.ts only needs computerWord() from the hub client, which needs a browser; give it a stand-in.
    if (specifier === './hub' && context.parentURL?.endsWith('/lib/usage.ts')) {
      return { url: 'data:text/javascript,export const computerWord = () => "PC"', shortCircuit: true }
    }
    try {
      return next(specifier, context)
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.') || /\.[a-z]+$/i.test(specifier)) throw error
      return next(specifier + '.ts', context)
    }
  },
})

const { creditLine, keepUsage, keyUsedText, meterHalves, meterSpend, onUsageKept, spendOf, usageHeadline, usageMeter, usageNote } = await import('../src/lib/usage.ts')
const { keyStatusText } = await import('../src/lib/providerKey.ts')

const plan = (spend) => ({
  available: true, provider: 'openai-codex', plan: 'Plus',
  windows: [{ label: 'Session', usedPercent: 38, resetAt: null, detail: null, scope: 's' }, { label: 'Weekly', usedPercent: 81, resetAt: null, detail: null, scope: 'w' }],
  spend,
})

test('the meter shows the plan and the last 7 days\' API dollars', () => {
  const m = usageMeter(plan({ days: 7, cost: 4.372, estimated: false, top: [{ name: 'Kimi K3', cost: 2.6 }, { name: 'Free', cost: 0 }] }))
  assert.equal(m.percent, 81)
  assert.equal(m.tone, 'high')
  assert.equal(m.spend.display, '$4.37')
  assert.deepEqual(m.spend.top, [{ name: 'Kimi K3', display: '$2.60' }])
  assert.match(m.label, /Weekly 81% used.*API spend in the last 7 days: \$4\.37/)
})

test('an old hub without spend keeps the plan meter as it was', () => {
  const m = usageMeter(plan(undefined))
  assert.equal(m.spend, null)
  assert.equal(m.percent, 81)
})

test('spend alone still shows when the plan numbers are unknown', () => {
  const m = usageMeter({ available: false, reason: 'signed out', spend: { days: 7, cost: 12.4, estimated: true } })
  assert.equal(m.percent, null)
  assert.equal(m.windows.length, 0)
  assert.equal(m.spend.display, '~$12.40')  // the same digits as Usage and costs
})

test('nothing known shows nothing', () => {
  assert.equal(usageMeter({ available: false }), null)
  assert.equal(usageMeter(undefined), null)
})

test('a week without paid usage says $0, tiny amounts say <$0.01', () => {
  assert.equal(meterSpend({ days: 7, cost: 0, estimated: false }).display, '$0')
  assert.equal(meterSpend({ days: 7, cost: 0.004, estimated: false }).display, '<$0.01')
  assert.equal(meterSpend({ days: 7, cost: 150.2, estimated: false }).display, '$150')
  assert.equal(meterSpend(null), null)
})

const week = {
  days: 7, since: Date.UTC(2026, 11, 2, 12) / 1000, billed: { source: 'openrouter', exact: false },
  total: { cost: 1.5027, tokens: 120000, sessions: 4, estimated: true },
  models: [{ name: 'Kimi K3', cost: 1.2 }, { name: 'GLM 5.3 Flash', cost: 0.3027 }, { name: 'GPT-5.5', cost: 0 }],
  bots: [], daily: [], openrouter: { valid: true, usage: 2.3864, limit: 50 },
}

test('the meter and Usage and costs show the same 7-day number', () => {
  const meter = meterSpend(spendOf(week))
  assert.equal(meter.display, '~$1.50')
  assert.match(usageHeadline(week), /^~\$1\.50 spent since \w{3} 2 Dec · 120K tokens · 4 chats$/)
  assert.deepEqual(spendOf(week).top.map((m) => m.name), ['Kimi K3', 'GLM 5.3 Flash'])
})

test('a kept 7-day answer reaches the meter', () => {
  const seen = []
  const off = onUsageKept((days, u) => seen.push([days, u.total.cost]))
  keepUsage(7, week)
  off()
  keepUsage(7, week)
  assert.deepEqual(seen, [[7, 1.5027]])
})

test('the OpenRouter key reads the same in Settings and Usage and costs', () => {
  assert.equal(keyUsedText({ usage: 2.3864, limit: 50 }), '$2.39 of $50.00 used in total')
  assert.equal(creditLine(week.openrouter), 'OpenRouter key: $2.39 of $50.00 used in total')
  const info = { slug: 'openrouter', name: 'OpenRouter', saved: true, connected: true, check: { valid: true, usage: 12.345, limit: null } }
  assert.equal(keyStatusText(info), 'Connected · $12.35 used in total, no credit limit set.')
})

test('the note says where the dollars come from', () => {
  assert.match(usageNote(week, 'this PC'), /OpenRouter's own count for your key/)
  assert.match(usageNote({ ...week, billed: { source: 'records', exact: false } }, 'your PC'), /records on your PC; OpenRouter's bill can differ/)
  assert.doesNotMatch(usageHeadline({ ...week, since: undefined }), /since/)  // an older hub
})

test('the split ring puts the 5-hour window on top and the weekly one below, whatever order they come in', () => {
  const m = usageMeter({ available: true, plan: 'Plus', windows: [
    { label: 'Weekly', usedPercent: 19, resetAt: null }, { label: 'Session', usedPercent: 6, resetAt: null }] })
  const halves = meterHalves(m)
  assert.equal(halves.top?.percent, 6)
  assert.equal(halves.bottom?.percent, 19)
})

test('the split ring leaves a half empty when that window is unknown', () => {
  const m = usageMeter({ available: true, plan: 'Plus', windows: [{ label: '5h', usedPercent: 80, resetAt: null }] })
  const halves = meterHalves(m)
  assert.equal(halves.top?.percent, 80)
  assert.equal(halves.top?.tone, 'high')
  assert.equal(halves.bottom, undefined)
  assert.deepEqual(meterHalves(null), { top: undefined, bottom: undefined })
})
