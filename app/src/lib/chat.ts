/**
 * Turns Hermes' stored transcript rows and live events into Ghost Bot transcript items.
 * Event shapes are the ones Hermes' canonical gateway sends (message.start / message.delta /
 * tool.start / tool.complete / message.complete / approval.request / clarify.request ...).
 */
import { withoutCiteTokens } from './citations'
import type { HermesEvent } from './hub'
import type { AssistantItem, Attachment, ChatState, ComputerItem, Item, MetaItem, RelayDelivery, ReplyRef, ToolItem, UserItem } from '../types'
import { baseName, fileKind, mimeOf, uploadRef, withoutFileLines } from './files'
import { standaloneLink } from './links'
import { approvalStep } from './approvals'

let counter = 0
export const uid = (p = 'i') => `${p}${Date.now().toString(36)}${(counter++).toString(36)}`

const COMPUTER_TOOL = /computer|cua|screen(shot)?|display\.|mouse|keyboard|window_/i
export const isComputerTool = (name: string) => COMPUTER_TOOL.test(name)

const TIME_GAP_S = 30 * 60

export function timeLabel(ts: number): string {
  const d = new Date(ts * 1000)
  const now = new Date()
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return `Today ${time}`
  if (new Date(now.getTime() - 86400000).toDateString() === d.toDateString()) return `Yesterday ${time}`
  return `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${time}`
}

/** Stable key for a message across reloads (Hermes rows carry no id the client can rely on). */
export function messageKey(role: string, text: string): string {
  const s = `${role}:${text.trim().slice(0, 240)}`
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `${role[0]}${(h >>> 0).toString(36)}`
}

function textOf(row: any): string {
  if (typeof row.text === 'string') return row.text
  if (typeof row.content === 'string') return row.content
  if (Array.isArray(row.content)) {
    return row.content
      .map((p: any) => (typeof p === 'string' ? p : (p?.text ?? '')))
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

function parseJson(value: unknown): any {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

const HEADER_LINE = /^\[(Reply to ([^:\]]{1,40}): "(.*)"|Reacted (\S{1,16}) to: "(.*)")\]\s*$/
const ATTACH_LINE = /^\[User attached image: ([^\]]+)\]\s*$/
// Hermes adds its own note for every picture it gets ("[Image attached at: <path>]"), and keeps "[screenshot]"
// in place of the picture itself; with no words it asks the model its default question
const HERMES_IMAGE_NOTE = /(?:^|\n)\[Image attached(?: at)?: ([^\n\]]+)\]/g
const HERMES_IMAGE_STANDIN = /(?:^|\n)\[screenshot(?: detail=[^\]\n]*)?\]/g
const HERMES_IMAGE_QUESTION = 'What do you see in this image?'

const FILE_REF = /(?:^|\s)@file:(\S+)/g

/** Split a sent message back into its header lines (reply, reactions, attachments) and the body. */
export function parseUserText(raw: string): { text: string; reply?: ReplyRef; images: string[]; files: Attachment[] } {
  const lines = raw.split('\n')
  let reply: ReplyRef | undefined
  const images: string[] = []
  const files: Attachment[] = []
  const image = (ref: string) => {
    const stored = uploadRef(ref)
    if (stored) files.push(stored)
    else images.push(ref)
  }
  let i = 0
  for (; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) {
      if (i > 0) {
        i++
        break
      }
      continue
    }
    const m = HEADER_LINE.exec(line)
    if (m) {
      if (m[2]) reply = { name: m[2], snippet: m[3] }
      continue
    }
    const a = ATTACH_LINE.exec(line)
    if (a) {
      image(a[1])
      continue
    }
    break
  }
  const body = lines.slice(i).filter((l) => !ATTACH_LINE.test(l) || (image(ATTACH_LINE.exec(l)![1]), false))
  const hadPicture = images.length > 0 || files.some((f) => fileKind(f.name, f.mime) === 'image')
  let text = body.join('\n')
    // Hermes appends the content of attached files to the stored message; the card stands in for it
    .replace(/(?:^|\n)\s*--- Attached Context ---[\s\S]*$/, '')
    // notes the hub adds to a turn ("[Groove plan: …]", "[Groove chat style: …]") are for the bot, not the transcript
    // the memory note was several lines long until 25 Nov 2026; old messages still carry that form
    .replace(/(?:^|\n\n)\[Groove memory: saved lines[\s\S]*?\](?=\s*(?:\n\n|$))/g, '')
    .replace(/(?:^|\n\n)\[Groove [A-Za-z ]{2,40}: [^\n]*\]/g, '')
    // files the user attached come back as "@file:<stored path>"; show them as cards, not as text
    .replace(FILE_REF, (whole, ref: string) => {
      const stored = uploadRef(ref)
      if (!stored) return whole
      if (!files.some((f) => f.id === stored.id)) files.push(stored)
      return ''
    })
    .replace(HERMES_IMAGE_NOTE, (_whole, ref: string) => {
      // the picture itself sits in the bot's image cache on the PC; show it as a picture card, not as a path
      const path = ref.trim()
      const id = `img:${path}`
      if (!hadPicture && !files.some((f) => f.id === id)) {
        files.push({ id, name: baseName(path), mime: mimeOf(path), size: 0, url: `/api/file?path=${encodeURIComponent(path)}` })
      }
      return ''
    })
    .replace(HERMES_IMAGE_STANDIN, '')
    .trim()
  // a picture sent with no words: the hub sends "[Attached]" so the turn isn't empty
  if (text === '[Attached]' || ((images.length || files.length) && text === HERMES_IMAGE_QUESTION)) text = ''
  text = text.replace(/^\[Attached\]\s*\n+/, '')
  return { text, reply, images, files }
}

/** Hermes stores its own "continue" nudges and system notes as user rows; they are not the user's words. */
export const isSystemNudge = (raw: string) => /^\s*\[System:/.test(raw)
export const isSilent = (raw: string) => /^\s*\[SILENT\]\s*$/i.test(raw)

function userItem(raw: string, ts?: number): UserItem | null {
  if (isSystemNudge(raw)) return null
  const parsed = parseUserText(raw)
  if (!parsed.text && !parsed.reply && !parsed.images.length && !parsed.files.length) return null
  return {
    id: uid('u'), kind: 'user', text: parsed.text, reply: parsed.reply, ts,
    attachments: parsed.files.length ? parsed.files : undefined,
    images: parsed.images.length ? parsed.images : undefined,
  }
}

/** Who sent a relayed bot message, if this row is one. */
function relaySender(row: any): string | null {
  const m = row.display_metadata
  if (m && typeof m === 'object') {
    const from = m.from_profile || m.from_handle || m.sender_profile || m.from
    if (typeof from === 'string' && from) return from.replace(/^@/, '')
  }
  return null
}

const RELAY_IN = /^Message from\s+(?:\S+\s+)?([^\n(]+?)\s*\(@([\w.-]+)\):\s*/s

const handle = (h: string) => (h === 'hermes' ? 'default' : h)
/** The bots one message_agent call went to: Hermes takes up to 8 comma-separated targets in one call. */
export const targetsOf = (raw: unknown): string[] =>
  [...new Set(String(raw ?? '').split(',').map((t) => handle(t.trim().replace(/^@/, ''))).filter(Boolean))]
type FanEntry = { to?: string; delivery_id?: string; process_id?: string; error?: string; status?: string }
const fanOut = (data: any): FanEntry[] => (Array.isArray(data?.fan_out) ? data.fan_out : [])
const privateRelay = (text: string) =>
  /\b(?:don't|don’t|do not|never)\s+(?:message|notify|tell|contact|reply to)\s+(?:Owner|the user)\b/i.test(text)

function rememberDelivery(deliveries: ChatState['deliveries'], call: ToolItem | ComputerItem | undefined, result: unknown) {
  const parsed = typeof result === 'string' ? parseJson(result) : result as any
  const deliveryId = typeof parsed?.delivery_id === 'string' ? parsed.delivery_id : ''
  const processId = typeof parsed?.process_id === 'string' ? parsed.process_id : ''
  const args = call?.kind === 'tool' ? call.args : undefined
  const secret = privateRelay(String(args?.message ?? ''))
  for (const entry of fanOut(parsed)) {
    const to = targetsOf(entry.to)[0]
    if (to && typeof entry.delivery_id === 'string' && !entry.error) deliveries[`id:${entry.delivery_id}`] = { id: entry.delivery_id, target: to, private: secret }
  }
  const target = targetsOf(parsed?.to || args?.target)[0]
  if (!target || (!deliveryId && !processId)) return
  const delivery = { id: deliveryId || processId, target, private: secret }
  if (deliveryId) deliveries[`id:${deliveryId}`] = delivery
  if (processId) deliveries[`proc:${processId}`] = delivery
}

/** Hermes puts the relay result on an Output line. Match its IDs before showing it in chat. */
function addRelayCompletion(items: Item[], deliveries: ChatState['deliveries'], text: string, ts?: number, liveProcess?: string, live = false): boolean {
  const processId = liveProcess || /^\[IMPORTANT: Background process (\S+)/m.exec(text)?.[1]
  const output = text.split(/^Output:[ \t]*\r?$/m, 2).at(-1)?.trim() ?? ''
  for (const line of output.split(/\r?\n/)) {
    if (!line.trimStart().startsWith('{')) continue
    const parsed = parseJson(line.trim())
    if (!parsed) continue
    // One message_agent call to several bots ends with every bot's reply in one report (KHA-76).
    if (Array.isArray(parsed.replies)) {
      for (const r of parsed.replies) {
        const delivery = typeof r?.delivery_id === 'string' ? deliveries[`id:${r.delivery_id}`] : undefined
        if (!delivery) continue
        const reply = typeof r.reply === 'string' ? r.reply.trim() : ''
        if (reply && !isSilent(reply)) addRelayAnswer(items, delivery, reply, ts, live)
        else if (r.error || ['failed', 'cancelled', 'settled'].includes(r.status)) addRelayFailure(items, delivery, ts)
      }
      return true
    }
    const delivery = typeof parsed.delivery_id === 'string'
      ? deliveries[`id:${parsed.delivery_id}`]
      : deliveries[`proc:${processId}`]
    if (!delivery) continue
    const reply = typeof parsed.reply === 'string' ? parsed.reply.trim() : ''
    if (reply && !isSilent(reply)) addRelayAnswer(items, delivery, reply, ts, live)
    else if (parsed.error || ['failed', 'cancelled', 'settled'].includes(parsed.status)) addRelayFailure(items, delivery, ts)
    return true
  }
  const delivery = deliveries[`proc:${processId}`]
  if (!delivery) return false
  const reply = /^Reply from [^\r\n]+:\r?\n([\s\S]*?)(?:\r?\n\][ \t]*(?:\r?\n|$)|$)/.exec(output)?.[1]?.trim()
  if (reply && !isSilent(reply)) addRelayAnswer(items, delivery, reply, ts, live)
  else if (/^Delivery to .* failed\b|^No reply from /i.test(output) || /\bexit code [1-9]\d*\b/.test(text.split('\n', 1)[0] ?? '')) {
    addRelayFailure(items, delivery, ts)
  }
  return true
}

const WORKFLOW_REPORT = /\[\[ghost-workflow (\{.*?\})\]\]/
const WORKFLOW_WORDS: Record<string, string> = { done: 'Ran', failed: 'Workflow failed:', declined: 'Workflow stopped:', stopped: 'Workflow stopped:' }

/** A workflow's report to its lead bot (KHA-70): drawn like the lead ran it with its team, with a "Messaged" and a
 *  "Message from" line for each teammate step, then the bot's own words. False for a step the lead did itself. */
function addWorkflowReport(items: Item[], text: string, ts?: number): boolean {
  const meta = parseJson(WORKFLOW_REPORT.exec(text)?.[1] ?? '')
  if (!meta) return false
  const steps: { bot?: string; state?: string; id?: string; reply?: string }[] = Array.isArray(meta.steps) ? meta.steps : []
  const name = typeof meta.name === 'string' ? meta.name : 'workflow'
  items.push({ id: uid('n'), kind: 'meta', variant: 'notice', workflowRun: typeof meta.run === 'string' ? meta.run : undefined, text: `${WORKFLOW_WORDS[meta.state] ?? 'Ran'} workflow \u201c${name}\u201d`.slice(0, 120), ts })
  for (const step of steps) {
    if (!step.bot) continue
    const bot = handle(step.bot)
    items.push({ id: uid('m'), kind: 'meta', variant: 'messaged', bots: [bot], ts })
    const delivery = { id: step.id || uid('wf'), target: bot, private: true }
    if (step.state === 'done' && step.reply) addRelayAnswer(items, delivery, step.reply, ts)
    else if (step.state === 'failed') addRelayFailure(items, delivery, ts)
  }
  return true
}

/** A workflow the bot leads, while it runs: the same lines its report draws, as each teammate step starts and ends,
 *  and nothing of the steps' answers (Owner, 9 Dec 2026: "as it's happening … only the final one"). */
export function workflowLiveItems(run: { id: string; name: string; lead?: string; only?: string; started: number;
  steps: Record<string, { state: string; bot?: string; started?: number }> }): Item[] {
  const lead = run.lead || 'default'
  const out: Item[] = [{ id: `wfl-${run.id}`, kind: 'meta', variant: 'notice', text: `Running workflow \u201c${run.name}\u201d`.slice(0, 120), ts: run.started }]
  const steps = Object.entries(run.steps).sort(([, a], [, b]) => (a.started ?? 0) - (b.started ?? 0))
  for (const [node, step] of steps) {
    if (!step.bot || step.bot === lead) continue
    const bot = handle(step.bot)
    out.push({ id: `wfl-${run.id}-${node}-to`, kind: 'meta', variant: 'messaged', bots: [bot], ts: step.started })
    if (step.state === 'done') out.push({ id: `wfl-${run.id}-${node}-from`, kind: 'meta', variant: 'message-from', bots: [bot], relay: 'answer', ts: step.started })
  }
  return out
}

function addRelayAnswer(items: Item[], delivery: RelayDelivery, reply: string, ts?: number, live = false) {
  if (items.some((it) => it.kind === 'incoming' && it.deliveryId === delivery.id)) return
  items.push({ id: uid('m'), kind: 'meta', variant: 'message-from', bots: [delivery.target], relay: 'answer', ts })
  // Live: the asking bot is about to be woken with it and will write its own summary.
  items.push({ id: uid('in'), kind: 'incoming', from: delivery.target, text: reply, relay: 'answer', deliveryId: delivery.id,
    relayPrivate: delivery.private, ts, ...(live ? { waiting: true } : {}) })
}

function addRelayFailure(items: Item[], delivery: RelayDelivery, ts?: number) {
  if (delivery.private || items.some((it) => it.kind === 'error' && it.deliveryId === delivery.id)) return
  items.push({ id: uid('e'), kind: 'error', text: `Couldn't get a reply from @${delivery.target}.`, deliveryId: delivery.id, ts })
}

/** Map stored transcript rows (session.resume) to items. */
export function itemsFromHistory(messages: any[]): Item[] {
  const items: Item[] = []
  const tools = new Map<string, ToolItem | ComputerItem>()
  const deliveries: ChatState['deliveries'] = {}
  let lastTs = 0
  let workflowStep = false
  for (const row of messages ?? []) {
    const text = textOf(row)
    // A workflow step the lead bot did itself: the run's report says what came of it, so the step stays out of the chat.
    if (workflowStep) {
      if (row.role !== 'user') continue
      workflowStep = false
    }
    if (row.display_kind === 'hidden' || (row.role === 'assistant' && !row.display_kind && isSilent(text) && !row.tool_calls?.length)) continue
    const ts = typeof row.timestamp === 'number' ? row.timestamp : undefined
    if (ts && ts - lastTs > TIME_GAP_S) items.push({ id: uid('t'), kind: 'meta', variant: 'time', text: timeLabel(ts), ts })
    if (ts) lastTs = ts
    if (row.role === 'user' && !row.display_kind && text.startsWith('[Groove message batch JSON]\n')) {
      const batch = parseJson(text.split('\n')[1])
      if (Array.isArray(batch) && batch.every((message) => typeof message === 'string')) {
        for (const message of batch) {
          const item = userItem(message, ts)
          if (item) items.push(item)
        }
        continue
      }
    }
    if (row.role === 'user' && row.display_kind === 'steer') {
      // A message Owner sent while the bot was answering, which Hermes added to that answer.
      const lines = text.trim().split('\n')
      const marker = (l?: string) => !!l && /^\s*[[<].*[\]>]\s*$/.test(l)
      if (lines.length > 2 && marker(lines[0]) && marker(lines[lines.length - 1])) lines.splice(lines.length - 1, 1), lines.splice(0, 1)
      const said = lines.join('\n').trim()
      // No label from history: "Added to the answer in progress" only shows while that answer runs.
      if (said) items.push({ id: uid('u'), kind: 'user', text: said, ts, fromSteer: true } as UserItem)
      continue
    }
    if (row.role === 'user' && row.display_kind) {
      const cron = row.display_metadata?.completion_note?.some((identity: string) => identity.startsWith('["cron",'))
      if (cron && text.trim()) {
        const delivery = text.match(/^Cronjob Response: ([^\n]+)\n\(job_id: [^\n]+\)\n-+\s*([\s\S]*?)(?:\n\nTo stop or manage this job,|$)/)
        if (delivery) items.push({ id: uid('n'), kind: 'meta', variant: 'notice', text: delivery[1], ts })
        const message = (delivery?.[2] ?? text).trim()
        if (!isSilent(message)) items.push({ id: uid('a'), kind: 'assistant', text: message, ts })
        continue
      }
      // Gateway-authored rows: relay messages from teammates, finished background deliveries, notices.
      const inbound = RELAY_IN.exec(text)
      if (inbound) {
        const from = handle(inbound[2]!)
        if (from === 'workflow') {
          workflowStep = !addWorkflowReport(items, text, ts)
          continue
        }
        items.push({ id: uid('m'), kind: 'meta', variant: 'message-from', bots: [from] })
        // A task from an outside agent (Claude, Codex) ends with the hub's note to the bot; people don't need to read it.
        const said = text.slice(inbound[0].length).replace(/\s*\[Groove bridge: [\s\S]*\]\s*$/, '')
        items.push({ id: uid('in'), kind: 'incoming', from, text: said, relay: 'request', ts })
        continue
      }
      if (row.display_kind === 'process_complete' && addRelayCompletion(items, deliveries, text, ts)) continue
      const label = typeof row.display_metadata?.display_text === 'string' ? row.display_metadata.display_text : ''
      if (row.display_kind === 'process_complete') items.push({ id: uid('n'), kind: 'meta', variant: 'notice', text: 'Background task finished' })
      else if (label) items.push({ id: uid('n'), kind: 'meta', variant: 'notice', text: label.slice(0, 120) })
      continue
    }
    if (row.role === 'tool') {
      const call = tools.get(row.tool_call_id ?? '')
      if (row.name === 'message_agent' || (call?.kind === 'tool' && call.name === 'message_agent')) {
        rememberDelivery(deliveries, call, text)
      }
    }
    if (row.role === 'user') {
      const from = relaySender(row)
      if (from) {
        items.push({ id: uid('m'), kind: 'meta', variant: 'message-from', bots: [handle(from)] })
        items.push({ id: uid('in'), kind: 'incoming', from: handle(from), text, relay: 'request', ts })
      } else {
        const item = userItem(text, ts)
        if (item) items.push(item)
      }
    } else if (row.role === 'assistant' && row.display_kind === 'failed_turn') {
      items.push({ id: uid('e'), kind: 'error', text: humanError(row.display_metadata?.error ?? text) })
    } else if (row.role === 'assistant') {
      const calls: any[] = Array.isArray(row.tool_calls) ? row.tool_calls : []
      if (text.trim() && !isSilent(text)) items.push({ id: uid('a'), kind: 'assistant', text, ts, interim: calls.length > 0 })
      for (const call of calls) {
        const name = call?.function?.name ?? call?.name ?? 'tool'
        const args = parseJson(call?.function?.arguments) ?? call?.args ?? {}
        pushToolStart(items, tools, call?.id ?? uid('c'), name, args, ts)
      }
    } else if (row.role === 'tool') {
      const callId = row.tool_call_id ?? ''
      const existing = tools.get(callId)
      if (existing && typeof row.context === 'string' && existing.kind === 'tool') existing.label = row.context.slice(0, 140)
      if (existing) finishTool(items, existing, existing.name === 'message_agent' ? text : row.content, false)
      else if (row.name) finishTool(items, pushToolStart(items, tools, callId || uid('c'), row.name, row.args ?? {}, ts),
        row.name === 'message_agent' ? text : row.content, false)
    }
  }
  return stabilize(withoutRepeatedSteers(items))
}

/** A message added to a running answer can also come back as its own turn (Hermes hands an unread steer
 *  over as the next message). Show it once: keep the later copy, the one the bot answered. */
function withoutRepeatedSteers(items: Item[]): Item[] {
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim()
  const drop = new Set<Item>()
  items.forEach((it, i) => {
    if (it.kind !== 'user' || !(it as any).fromSteer) return
    const text = norm(it.text)
    if (text && items.slice(i + 1).some((later) => later.kind === 'user' && !(later as any).fromSteer && norm(later.text) === text)) drop.add(it)
  })
  for (const it of items) if (it.kind === 'user') delete (it as any).fromSteer
  return drop.size ? items.filter((it) => !drop.has(it)) : items
}

/** An older page of the transcript placed above what is loaded. The loaded part opened with its own time line;
 *  it goes when the page's last message is close in time, as it would in one whole transcript. */
export function prependPage(page: Item[], current: Item[]): Item[] {
  if (!page.length) return current
  const lastTs = [...page].reverse().find((i) => i.ts !== undefined)?.ts
  const head = current[0]
  const rest = head?.kind === 'meta' && head.variant === 'time' && lastTs !== undefined && head.ts !== undefined && head.ts - lastTs <= TIME_GAP_S
    ? current.slice(1) : current
  const ids = new Set(rest.map((i) => i.id))
  return [...page.map((i) => (ids.has(i.id) ? { ...i, id: `${i.id}-o` } : i)) as Item[], ...rest]
}

/** Put back the bot's step messages ("Got them, I'm making the PDF now...") that Hermes leaves out of the
 *  transcript. The hub keeps them (/api/interim); each goes before the first item that came after it. */
export function mergeInterim(items: Item[], interim: { ts: number; text: string }[]): Item[] {
  if (!interim?.length) return items
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim()
  const said = items.filter((i) => i.kind === 'assistant').map((i) => norm((i as any).text ?? ''))
  const out = [...items]
  for (const step of interim) {
    const text = norm(step.text)
    if (!text || isSilent(text) || said.some((t) => t === text || t.startsWith(text))) continue
    said.push(text)
    const at = out.findIndex((i) => i.ts !== undefined && i.ts > step.ts)
    out.splice(at < 0 ? out.length : at, 0, { id: uid('a'), kind: 'assistant', text: step.text.trim(), ts: step.ts, interim: true })
  }
  return stabilize(out)
}

function hashText(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

/** The same transcript always gets the same item ids, so a reload (another device's message, a
 *  reconnect, a routine) updates the list in place instead of re-mounting and re-fading every bubble. */
export function stabilize(items: Item[]): Item[] {
  const seen = new Map<string, number>()
  for (const it of items) {
    const any = it as any
    const base = it.kind === 'tool' || it.kind === 'computer'
      ? `${it.kind}:${any.callId}`
      : `${it.kind}:${any.variant ?? ''}:${it.ts ?? ''}:${hashText(`${any.text ?? ''}|${(any.bots ?? []).join(',')}|${any.from ?? ''}|${any.image ?? ''}`)}`
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    it.id = `s${hashText(base)}${n ? `-${n}` : ''}`
  }
  return items
}

/** Content signature used to carry ids over from the live list to a reloaded one. */
function signature(it: Item): string {
  const any = it as any
  if (it.kind === 'tool' || it.kind === 'computer') return `${it.kind}:${any.callId}`
  if (it.kind === 'meta') return `meta:${any.variant}:${any.text ?? ''}:${(any.bots ?? []).join(',')}`
  return `${it.kind}:${(any.text ?? '').trim()}:${any.image ?? ''}:${any.from ?? ''}`
}

/** Merge a fresh history load into what is on screen: reuse ids of matching items (no flicker) and
 *  keep the user's own just-sent messages that the PC has not stored yet (they never vanish). */
export function reconcile(current: Item[], fresh: Item[]): Item[] {
  const pool = new Map<string, Item[]>()
  for (const it of current) {
    const key = signature(it)
    pool.set(key, [...(pool.get(key) ?? []), it])
  }
  const used = new Set<Item>()
  const merged = fresh.map((it) => {
    const match = pool.get(signature(it))?.find((old) => !used.has(old))
    if (!match) return it
    used.add(match)
    return { ...it, id: match.id } as Item
  })
  const now = Date.now() / 1000
  for (const it of current) {
    // A teammate's answer that arrived live stays until the PC's transcript has it (a reload in between, after
    // the asking bot's first turn, dropped it and it came back a moment later).
    const liveAnswer = it.kind === 'incoming' && it.waiting && !used.has(it) && (!it.ts || now - it.ts < 600)
    if (liveAnswer) {
      const at = merged.findIndex((row) => it.ts !== undefined && row.ts !== undefined && row.ts > it.ts)
      const line = current[current.indexOf(it) - 1]
      const rows = line?.kind === 'meta' && line.variant === 'message-from' && !used.has(line) ? [line, it] : [it]
      merged.splice(at < 0 ? merged.length : at, 0, ...rows)
      continue
    }
    if (it.kind !== 'user' || used.has(it) || (!it.pending && !it.steerSent && (!it.ts || now - it.ts >= 600))) continue
    // A second copy of a message the transcript already has (sent a moment apart) is the same message shown twice:
    // after a failed turn ("usage limit reached") it stayed under the error as if sent again (Owner, 8 Dec 2026).
    if (!it.pending && fresh.some((row) => row.kind === 'user' && signature(row) === signature(it) &&
      (it.ts === undefined || row.ts === undefined || Math.abs(row.ts - it.ts) < 120))) continue
    const after = merged.findIndex((row) => (
      (it.ts !== undefined && row.ts !== undefined && row.ts > it.ts) ||
      (row.kind === 'assistant' && row.streaming)
    ))
    merged.splice(after < 0 ? merged.length : after, 0, it)
  }
  return merged
}

function pushToolStart(items: Item[], tools: Map<string, ToolItem | ComputerItem>, callId: string, name: string, args: any, ts?: number) {
  const tool: ToolItem = { id: uid('tl'), kind: 'tool', callId, name, args, status: 'running', ts }
  if (/cron/i.test(name) && /^(create|add|schedule)/i.test(String(args?.action ?? 'create'))) {
    const routine = String(args?.name ?? args?.title ?? args?.prompt ?? 'routine').slice(0, 60)
    const prev = items[items.length - 1]
    if (prev?.kind === 'meta' && prev.variant === 'routine') prev.routines = [...(prev.routines ?? []), routine]
    else items.push({ id: uid('rt'), kind: 'meta', variant: 'routine', routines: [routine], ts })
    tools.set(callId, tool)
    return tool
  }
  if (name === 'message_agent') {
    const meta: MetaItem = { id: uid('m'), kind: 'meta', variant: 'messaged', bots: targetsOf(args?.target), text: typeof args?.message === 'string' ? args.message : undefined, ts }
    items.push(meta, tool)
    tools.set(callId, tool)
    return tool
  }
  if (isComputerTool(name)) {
    const card: ComputerItem = { id: uid('pc'), kind: 'computer', callId, name, status: 'working', description: describeComputer(name, args), ts }
    items.push(card)
    tools.set(callId, card)
    return card
  }
  items.push(tool)
  tools.set(callId, tool)
  return tool
}

function finishTool(items: Item[], tool: ToolItem | ComputerItem, result: unknown, isError: boolean) {
  const resultText = typeof result === 'string' ? result : JSON.stringify(result ?? '')
  const imageResult = tool.name === 'image_generate' ? parseJson(resultText) : null
  tool.status = isError || imageResult?.success === false ? 'error' : 'done'
  if (tool.kind === 'computer') return
  tool.result = resultText
  if (tool.status === 'done' && imageResult?.success === true) {
    const image = imageResult.host_image || imageResult.image
    if (typeof image === 'string' && /^(https:\/\/|[a-z]:[\\/]|\/(?!\/))/i.test(image)) {
      items.push({ id: uid('a'), kind: 'assistant', text: '', image, ts: tool.ts })
    }
  }
  if (tool.name === 'message_agent') {
    const data = parseJson(resultText)
    if (fanOut(data).length) return finishFanOut(items, tool, fanOut(data), isError)
    const id = typeof data?.delivery_id === 'string' ? data.delivery_id : tool.callId
    const target = targetsOf(data?.to || tool.args?.target)[0]
    const reply = typeof data?.reply === 'string' ? data.reply.trim() : ''
    if (!target) return
    const delivery = { id, target, private: privateRelay(String(tool.args?.message ?? '')) }
    if (isError || data?.error || data?.status === 'failed') {
      const i = items.indexOf(tool)
      const preceding = items[i - 1]
      if (preceding?.kind === 'meta' && preceding.variant === 'messaged') items.splice(i - 1, 1)
      // A name that isn't a teammate ("connor"): Hermes hands the bot the roster and it sends again, so nothing
      // failed for Owner (KHA-76). The failed step stays in the steps list.
      if (data?.reason !== 'unknown') addRelayFailure(items, delivery, tool.ts)
    } else if (reply && !isSilent(reply)) {
      addRelayAnswer(items, delivery, reply, tool.ts)
    }
  }
}

/** One message_agent call to several bots: a bot whose delivery failed leaves the "Messaged" line and gets the
 *  failure line of its own; the others wait for the one combined answer. */
function finishFanOut(items: Item[], tool: ToolItem | ComputerItem, entries: FanEntry[], isError: boolean) {
  const at = items.indexOf(tool) - 1
  const meta = items[at]?.kind === 'meta' && (items[at] as MetaItem).variant === 'messaged' ? items[at] as MetaItem : undefined
  const secret = privateRelay(String(tool.kind === 'tool' ? tool.args?.message ?? '' : ''))
  const failed = entries.filter((e) => isError || e.error || e.status === 'failed')
    .map((e) => ({ to: targetsOf(e.to)[0], id: e.delivery_id })).filter((e) => e.to)
  if (!failed.length) return
  if (meta) {
    const bots = (meta.bots ?? []).filter((b) => !failed.some((f) => f.to === b))
    if (bots.length) items[at] = { ...meta, bots }
    else items.splice(at, 1)
  }
  for (const f of failed) addRelayFailure(items, { id: String(f.id ?? `${tool.callId}:${f.to}`), target: f.to, private: secret }, tool.ts)
}

/** "Connor", "Connor and Charles", "Connor, Charles and Ghost". */
export function joinNames(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** A short present-tense line for what a tool call is doing, for the live status. */
const SUMMARIZING = 'Summarizing the older chat first (can take a few minutes)'

export function activityFor(name: string, args: any, botName?: (profile: string) => string): string {
  const n = name.toLowerCase()
  if (n === 'message_agent') {
    const names = targetsOf(args?.target).map((t) => botName?.(t) ?? t)
    return names.length ? `Messaging ${joinNames(names)}` : 'Messaging a teammate'
  }
  // Say which page or search, so a long browsing run reads as steps, not one line repeated.
  const query = typeof args?.query === 'string' ? args.query.trim() : ''
  const firstUrl = Array.isArray(args?.urls) ? args.urls[0] : args?.url
  const host = typeof firstUrl === 'string' ? firstUrl.replace(/^https?:\/\/(www\.)?/i, '').split(/[/?#]/)[0] : ''
  if (/search/.test(n) && /web|google|brave|tavily|exa/.test(n)) return query ? `Searching: ${query.slice(0, 80)}` : 'Searching the web'
  if (/web|browser|fetch|url|crawl|scrape/.test(n)) {
    if (/search/.test(n)) return query ? `Searching: ${query.slice(0, 80)}` : 'Searching the web'
    if (host) return `${/extract|fetch|read|scrape/.test(n) ? 'Reading' : 'Opening'} ${host}`
    if (/click/.test(n)) return 'Clicking on the page'
    if (/type|fill/.test(n)) return 'Typing on the page'
    if (/scroll/.test(n)) return 'Scrolling the page'
    if (/snapshot|screenshot|vision/.test(n)) return 'Looking at the page'
    if (/exec|eval|script/.test(n)) return 'Working in the browser'
    return 'Reading a page'
  }
  if (isComputerTool(n)) return 'Using the computer'
  if (/memory|recall|remember/.test(n)) return /save|write|add|store/.test(n) ? 'Saving to memory' : 'Checking memory'
  if (/session_search|history/.test(n)) return 'Looking through past chats'
  if (/cron|routine|schedule/.test(n)) return 'Setting up a routine'
  if (/skill/.test(n)) return typeof args?.name === 'string' && args.name ? `Using the ${args.name.replace(/[-_]/g, ' ').slice(0, 40)} skill` : 'Using a skill'
  // Name the program or file, so a run of steps says what each one did ("Running python3", "Writing riga.page.tsx").
  const file = String(args?.path ?? args?.file_path ?? args?.filename ?? '').split(/[\\/]/).filter(Boolean).at(-1) ?? ''
  const program = typeof args?.command === 'string' ? args.command.trim().split(/\s+/)[0]?.split('/').at(-1) ?? '' : ''
  if (/terminal|shell|exec|command|process/.test(n)) return program && /^[\w.+-]{1,24}$/.test(program) ? `Running ${program}` : 'Running a command'
  if (/image|vision|photo/.test(n)) return /generate|create/.test(n) ? 'Making an image' : 'Looking at the image'
  if (/read|view|open|list|glob|grep|find/.test(n)) return file ? `Reading ${file.slice(0, 60)}` : /grep|find|glob|search/.test(n) ? 'Searching files' : 'Reading files'
  if (/write|edit|patch|create/.test(n)) return file ? `${/edit|patch/.test(n) ? 'Editing' : 'Writing'} ${file.slice(0, 60)}` : 'Writing files'
  if (/todo|plan/.test(n)) return 'Planning'
  if (/clarify|ask/.test(n)) return 'Preparing a question'
  if (/mail|gmail/.test(n)) return 'Checking email'
  if (/calendar/.test(n)) return 'Checking the calendar'
  return `Using ${name.replace(/^mcp_+/, '').replace(/_/g, ' ')}`
}

function describeComputer(name: string, args: any): string {
  const action = args?.action ?? args?.command ?? args?.app ?? ''
  const pretty = name.replace(/_/g, ' ')
  return action ? `${pretty}: ${String(action).slice(0, 120)}` : `Using ${pretty}`
}

/** The part of a turn's final text not already shown as bubbles since the last user message. */
export function withoutShown(finalText: string, items: Item[]): string {
  let start = items.length
  while (start > 0 && items[start - 1].kind !== 'user') start--
  let rest = finalText.trim()
  for (const it of items.slice(start)) {
    if (it.kind !== 'assistant') continue
    const shown = it.text.trim()
    if (shown && rest.startsWith(shown)) rest = rest.slice(shown.length).trim()
  }
  return rest
}

/** Apply one live Hermes event to a chat. Returns a new ChatState (immutable update). */
/** The approvals and questions still waiting when a chat is opened or refreshed (Hermes lists them in the resume
 * snapshot). Without this a reload or reconnect lost the card and the bot sat on "Working" until it timed out. */
export function restorePrompts(chat: ChatState, prompts: unknown): ChatState {
  if (!Array.isArray(prompts)) return chat
  return prompts.reduce<ChatState>((next, p) => (p?.kind === 'approval' || p?.kind === 'clarify')
    ? applyEvent(next, { type: `${p.kind}.request`, session_id: next.sessionId, payload: p, execution_generation: p.execution_generation } as HermesEvent)
    : next, chat)
}

export function applyEvent(chat: ChatState, ev: HermesEvent): ChatState {
  const p = ev.payload ?? {}
  const next: ChatState = { ...chat, items: chat.items.slice(), deliveries: { ...chat.deliveries } }
  if (typeof ev.execution_generation === 'number') next.generation = ev.execution_generation

  const live = () => (next.liveId ? (next.items.find((i) => i.id === next.liveId) as any) : undefined)
  const closeSegment = (interim = false) => {
    const cur = live()
    if (cur && cur.kind === 'assistant') next.items[next.items.indexOf(cur)] = { ...cur, streaming: false, interim }
    next.liveId = undefined
  }
  const findTool = (callId: string) => next.items.findIndex((i) => (i.kind === 'tool' || i.kind === 'computer') && (i as any).callId === callId)

  switch (ev.type) {
    case 'session.info': {
      if (typeof p.execution_generation === 'number') next.generation = p.execution_generation
      break
    }
    case 'message.start': {
      // A turn this client did not start (a teammate's message, a routine, a finished delivery):
      // reload history when it completes so the inbound message shows in order.
      next.foreignTurn = chat.status !== 'sending'
      next.todos = undefined
      next.status = 'thinking'
      next.thinking = true
      next.activity = 'Thinking'
      next.banner = undefined
      next.items = next.items.map((i) => (i.kind === 'user' && i.pending ? { ...i, pending: false } : i))
      break
    }
    case 'status.update': {
      // Shortening a long chat can take minutes before the bot starts; say so instead of a bare "Thinking".
      if (p.kind === 'compacting') {
        if (next.status !== 'stopping') next.status = 'thinking'
        next.thinking = true
        next.activity = SUMMARIZING
      } else if (next.activity === SUMMARIZING) next.activity = 'Thinking'
      break
    }
    case 'thinking.delta':
    case 'reasoning.delta':
    case 'agent.step':
    case 'tool.generating': {
      if (next.status !== 'streaming' && next.status !== 'stopping') next.status = 'thinking'
      next.thinking = true
      next.activity ??= 'Thinking'
      break
    }
    case 'message.delta': {
      const text = typeof p.text === 'string' ? p.text : typeof p.delta === 'string' ? p.delta : ''
      if (!text) break
      if (next.sentAt && next.firstTokenMs === undefined) next.firstTokenMs = Date.now() - next.sentAt
      next.thinking = false
      next.activity = 'Writing'
      if (next.status !== 'stopping') next.status = 'streaming'
      const cur = live()
      if (cur && cur.kind === 'assistant') {
        next.items[next.items.indexOf(cur)] = { ...cur, text: cur.text + text, streaming: true }
      } else {
        const id = uid('a')
        next.items.push({ id, kind: 'assistant', text: text.replace(/^\n+/, ''), streaming: true, tier: next.tier, ts: Date.now() / 1000 })
        next.liveId = id
      }
      break
    }
    case 'message.interim': {
      // "What I'm doing" commentary between tool calls: show it now as its own bubble.
      const text = typeof p.text === 'string' ? p.text.trim() : ''
      if (isSilent(text)) break
      const cur = live()
      if (cur && cur.kind === 'assistant' && text && !cur.text.trim()) next.items[next.items.indexOf(cur)] = { ...cur, text }
      else if (text && !(cur && cur.kind === 'assistant' && cur.text.trim() === text) && !p.already_streamed) {
        next.items.push({ id: uid('a'), kind: 'assistant', text, tier: next.tier, ts: Date.now() / 1000, interim: true })
      }
      closeSegment(true)
      break
    }
    case 'todo.updated': {
      const todos = Array.isArray(p.todos) ? p.todos : []
      next.todos = todos.map((t: any) => ({
        text: String(t?.content ?? t?.text ?? t?.title ?? t ?? ''), status: String(t?.status ?? 'pending'),
      })).filter((t: { text: string }) => t.text)
      break
    }
    case 'tool.start': {
      closeSegment(true)
      const name = String(p.tool_name ?? p.name ?? 'tool')
      const callId = String(p.tool_call_id ?? p.tool_id ?? uid('c'))
      if (findTool(callId) >= 0) break
      const started = pushToolStart(next.items, new Map(), callId, name, p.args ?? {}, Date.now() / 1000)
      const label = typeof p.context === 'string' ? p.context : typeof p.label?.text === 'string' ? p.label.text : undefined
      if (label && started.kind === 'tool') started.label = label.slice(0, 140)
      next.thinking = true
      // The live status line shows what the step really does ("Opening zara.com", "Searching: white t-shirt"), like
      // the steps list; the phone showed only "Reading a page" over and over (Owner, 4 Dec 2026).
      // The running step's own words show in its group just above; the status line below only says work is going on,
      // so the same step isn't shown twice (Owner, 4 Dec 2026).
      next.activity = 'Working'
      break
    }
    case 'tool.complete': {
      const callId = String(p.tool_call_id ?? p.tool_id ?? '')
      const idx = findTool(callId)
      if (idx >= 0) {
        const copy = { ...(next.items[idx] as ToolItem | ComputerItem) }
        next.items[idx] = copy
        finishTool(next.items, copy, p.result, Boolean(p.is_error))
        next.activity = copy.name === 'image_generate' && copy.status === 'done' ? 'Preparing the reply' : 'Thinking'
        if (copy.kind === 'tool' && copy.name === 'message_agent') rememberDelivery(next.deliveries, copy, p.result)
      }
      break
    }
    case 'agent.terminal.output': {
      if (typeof p.chunk === 'string') {
        const oldLength = next.items.length
        addRelayCompletion(next.items, next.deliveries, p.chunk, Date.now() / 1000, p.process_id, true)
        if (next.items.length > oldLength) closeSegment()
      }
      break
    }
    case 'approval.request':
    case 'clarify.request': {
      const promptId = String(p.prompt_id ?? p.request_id ?? uid('p'))
      if (next.items.some((i) => i.kind === 'approval' && i.promptId === promptId)) break
      const isApproval = ev.type === 'approval.request'
      closeSegment()
      next.items.push({
        id: uid('ap'),
        kind: 'approval',
        ask: isApproval ? 'approval' : 'clarify',
        promptId,
        generation: p.execution_generation ?? ev.execution_generation,
        title: isApproval ? 'Needs your approval' : String(p.question ?? 'Question'),
        detail: isApproval ? approvalStep(p.command, p.description) : '',
        choices: Array.isArray(p.choices) ? p.choices.map(String) : isApproval ? ['once', 'always', 'deny'] : [],
        multi: Boolean(p.multi_select),
        status: 'open',
      })
      for (let i = next.items.length - 1; i >= 0; i--) {
        const it = next.items[i]
        if (it.kind === 'computer' && it.status === 'working') {
          next.items[i] = { ...it, status: 'control' }
          break
        }
      }
      break
    }
    case 'approval.settled':
    case 'clarify.settled': {
      const promptId = String(p.prompt_id ?? '')
      next.items = next.items.map((i) =>
        i.kind === 'approval' && i.promptId === promptId && i.status === 'open'
          ? { ...i, status: p.choice === 'deny' ? 'denied' : p.choice ? 'allowed' : 'withdrawn' }
          : i,
      )
      break
    }
    case 'session.usage': {
      const u = p.usage ?? {}
      next.usage = { model: u.model, input: u.input, output: u.output, tps: u.avg_tps, contextPercent: u.context_percent }
      break
    }
    case 'message.complete': {
      const finalText = typeof p.text === 'string' ? p.text : typeof p.content === 'string' ? p.content : ''
      const cur = live()
      if (isSilent(finalText) || (cur?.kind === 'assistant' && isSilent(cur.text))) {
        if (cur?.kind === 'assistant' && isSilent(cur.text)) next.items = next.items.filter((item) => item !== cur)
      } else if (finalText && !(cur && cur.kind === 'assistant' && cur.text.trim())) {
        // The final text can repeat the "on it" lines already shown this turn, glued on the front.
        const rest = withoutShown(finalText, next.items)
        if (!rest) { /* everything was already on screen */ }
        else if (cur && cur.kind === 'assistant') next.items[next.items.indexOf(cur)] = { ...cur, text: rest }
        else next.items.push({ id: uid('a'), kind: 'assistant', text: rest, tier: next.tier, ts: Date.now() / 1000 })
      }
      const interrupted = p.status === 'interrupted' || p.outcome === 'cancelled' || p.outcome === 'interrupted'
      if (interrupted) {
        const c = live()
        if (c && c.kind === 'assistant') next.items[next.items.indexOf(c)] = { ...c, stopped: true }
        next.items.push({ id: uid('n'), kind: 'meta', variant: 'notice', text: 'Stopped' })
      } else if (p.outcome === 'failed' || p.status === 'failed' || p.status === 'error' || p.error) {
        next.items.push({ id: uid('e'), kind: 'error', text: humanError(p.error ?? p.error_surface?.message ?? p.warning ?? 'The turn failed') })
      }
      closeSegment()
      // The answer ended: "Added to the answer in progress" goes.
      next.items = next.items.map((i) => (i.kind === 'user' && i.steered ? { ...i, steered: false } : i))
      next.items = next.items.map((i) => (i.kind === 'computer' && i.status === 'working' ? { ...i, status: 'done' } : i))
      next.items = next.items.map((i) => (i.kind === 'tool' && i.status === 'running' ? { ...i, status: 'done' } : i))
      // Stamp the real model (Hermes usage event) and thinking level (the hub) onto this turn's answer bubbles,
      // for the message's hold/info view. Walk back from the end over this turn's items, stopping at the user's message.
      const usedModel = next.usage?.model
      const usedThinking = next.turnThinking
      if (usedModel || usedThinking) {
        for (let i = next.items.length - 1; i >= 0; i--) {
          const it = next.items[i]
          if (it.kind === 'user' || it.kind === 'incoming') break
          if (it.kind === 'assistant' && !it.model) next.items[i] = { ...it, model: usedModel, thinking: usedThinking }
        }
      }
      next.status = 'idle'
      next.thinking = false
      next.activity = undefined
      break
    }
    case 'error':
    case 'gateway.error': {
      next.items.push({ id: uid('e'), kind: 'error', text: humanError(p.message ?? p.error ?? 'Gateway error') })
      next.status = 'idle'
      next.thinking = false
      next.activity = undefined
      break
    }
    default:
      break
  }
  return next
}

export function humanError(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw)
  if (/HTTP 402|not included in your free usage|add usage credits/i.test(text))
    return "This model isn't included in your plan (HTTP 402), so the message wasn't processed. Pick another model for this bot, or add credits with the provider."
  if (/HTTP 401|invalid api key|unauthorized/i.test(text)) return `The model provider rejected the credentials (401). ${text.slice(0, 120)}`
  if (/HTTP 429|rate limit/i.test(text)) return `The model provider is rate-limiting requests (429). Try again shortly or switch models. ${text.slice(0, 100)}`
  if (/connection refused|ECONNREFUSED|11434|8080|Connection error/i.test(text)) return `The model server isn't answering. ${text.slice(0, 160)}`
  if (/timeout/i.test(text)) return `The request timed out. ${text.slice(0, 160)}`
  if (/context/i.test(text) && /overflow|exceed|too long/i.test(text)) return `This chat is over the model's context limit. ${text.slice(0, 160)}`
  return text.slice(0, 300)
}

export function plain(text: string): string {
  return withoutFileLines(withoutCiteTokens(text))
    .replace(/^\s*\[SILENT\]\s*$/i, '')
    .replace(/```choices[\s\S]*?(```|$)/g, ' ')
    // a card block reads as what it shows: "Burj Khalifa", "Good News · Mac Miller"
    .replace(/```(?:map|place|location|music|song|track|product)[^\n]*\n([\s\S]*?)(```|$)/gi, (_w, inner: string) =>
      ` ${(/^\s*(?:name|title)\s*:\s*(.+)$/im.exec(inner)?.[1] ?? '').trim()} `)
    .replace(/```[\s\S]*?```/g, ' code ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' image ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#*_`>~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function previewDetailsOf(chat: ChatState | undefined): { text: string; ts?: number } | null {
  if (!chat) return null
  if (chat.status === 'thinking' || chat.status === 'streaming' || chat.status === 'sending') return null
  const items = foldRelays(chat.items)
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.kind === 'assistant' && it.streaming) continue
    if (it.kind === 'assistant' || it.kind === 'user' || it.kind === 'incoming') {
      const t = plain(it.text)
      if (t) return { text: t, ts: it.ts }
      if (it.kind === 'user' && (it.attachments?.length || it.images?.length)) return { text: 'Sent an attachment', ts: it.ts }
    }
  }
  return null
}

/** The chat list row's last message and time: the loaded chat's newest message, or the hub's (bot.preview), whichever
 *  is newer. A chat loaded earlier and not refreshed since used to keep showing an older message (Owner, Dec 2026). */
export function rowPreview(chat: ChatState | undefined, bot: { preview?: string | null; lastActive?: number | null }): { text: string | null; ts?: number } {
  const latest = chat?.loaded ? previewDetailsOf(chat) : null
  const hubTs = bot.lastActive ?? undefined
  if (latest && (!bot.preview || !hubTs || (latest.ts ?? 0) >= hubTs - 1)) return latest
  if (bot.preview) return { text: plain(bot.preview), ts: hubTs }
  return { text: latest?.text ?? null, ts: latest?.ts ?? hubTs }
}

export function previewOf(chat: ChatState | undefined): string | null {
  return previewDetailsOf(chat)?.text ?? null
}

/** Split one reply into a few chat bubbles, the way a person sends several messages: a short opening
 *  line stands alone, the rest is grouped into bubbles of a few paragraphs. Code blocks, lists and
 *  tables are never cut. */
/**
 * Some models write two answer parts in one turn and the parts arrive glued ("…deleting things.There's no…").
 * Put a paragraph break where a sentence ends and the next starts with no space. Words holding a link, path,
 * address or code are left alone.
 */
export function unglue(text: string): string {
  if (!/[a-z)\]"'”’][.!?][A-Z](?:[a-z]{2}|['’])/.test(text)) return text
  let fence = false
  return text.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (fence || line.includes('`')) return line
    return line.split(/(\s+)/).map((word) =>
      /:\/\/|[@\\/]|^www\./i.test(word) ? word : word.replace(/([a-z)\]"'”’]{2}[.!?])([A-Z](?:[a-z]{2}|['’]))/g, '$1\n\n$2')).join('')
  }).join('\n')
}

/** A trailing ```choices block (one option per line) turns into tappable choice cards. */
const CHOICES = /\n?```choices[^\n]*\n([\s\S]*?)(?:```|$)/
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)]|[A-Fa-f][.)])\s+(.+?)\s*$/
const cleanOption = (line: string) => line.replace(/\*\*|__|`/g, '').replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/[.;]$/, '').trim()

/**
 * Choices also come from a question that ends the reply with a short list of answers (bots often write it that
 * way instead of the block): "Which one should I book?\n1. The 9 am flight\n2. The 2 pm flight". Only short,
 * plain items right after a question count, so ordinary lists of places or products (with links) stay text.
 */
function trailingQuestionList(text: string): { body: string; options: string[] } | null {
  const lines = text.trimEnd().split('\n')
  const items: string[] = []
  let i = lines.length - 1
  for (; i >= 0; i--) {
    const m = LIST_ITEM.exec(lines[i]!)
    if (!m) break
    items.unshift(m[1]!)
  }
  if (items.length < 2 || items.length > 6) return null
  while (i >= 0 && !lines[i]!.trim()) i--
  const lead = (lines[i] ?? '').trim()
  const asks = /\?\s*(\*\*)?$/.test(lead) || (/:$/.test(lead) && /\b(choose|pick|prefer|which|options?|would you like|want me to)\b/i.test(lead))
  if (!asks) return null
  if (items.some((it) => it.length > 80 || /https?:\/\/|\]\(|[\\/][\w.-]+[\\/]/.test(it))) return null
  return { body: lines.slice(0, i + 1).join('\n').trimEnd(), options: items.map(cleanOption).filter(Boolean) }
}

export function splitChoices(text: string): { body: string; options: string[] } {
  const m = CHOICES.exec(text)
  if (!m) return trailingQuestionList(text) ?? { body: text, options: [] }
  const options = m[1]!.split('\n').map(cleanOption).filter(Boolean).slice(0, 8)
  return { body: (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trim(), options }
}

/** A message a bot prepared for Owner to send: who to, how, and the text. Shown as a card with a Send button. */
export interface Draft { to: string; cc: string; subject: string; via: string; text: string }

const DRAFT = /\n?```draft[^\n]*\n([\s\S]*?)```[ \t]*/
const DRAFT_HEAD = /^(to|cc|subject|via)\s*:\s*(.*)$/i

/**
 * A reply with a ```draft block: header lines (To:, Cc:, Subject:, Via:), a "---" line, then the text. The block
 * leaves the bubbles and comes back as the draft card.
 */
export function splitDraft(text: string): { body: string; draft: Draft | null } {
  const m = DRAFT.exec(text)
  if (!m) return { body: text, draft: null }
  const draft: Draft = { to: '', cc: '', subject: '', via: '', text: '' }
  const lines = m[1]!.replace(/\r/g, '').split('\n')
  let at = 0
  for (; at < lines.length; at++) {
    const line = lines[at]!
    if (/^\s*---\s*$/.test(line)) { at++; break }
    const head = DRAFT_HEAD.exec(line.trim())
    if (!head) break
    draft[head[1]!.toLowerCase() as 'to' | 'cc' | 'subject' | 'via'] = head[2]!.trim()
  }
  draft.text = lines.slice(at).join('\n').trim()
  if (!draft.text) return { body: text, draft: null }
  return { body: (text.slice(0, m.index) + text.slice(m.index + m[0].length)).replace(/\n{3,}/g, '\n\n').trim(), draft }
}

/** What tapping Send says to the bot. */
export const DRAFT_SEND = 'Send this draft now, exactly as shown.'

export function splitBubbles(raw: string): string[] {
  const text = unglue(raw)
  const blocks: string[] = []
  let cur: string[] = []
  let fence = false
  for (const line of text.replace(/\r/g, '').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (!fence && !line.trim()) {
      if (cur.length) blocks.push(cur.join('\n'))
      cur = []
    } else cur.push(line)
  }
  if (cur.length) blocks.push(cur.join('\n'))
  if (blocks.length <= 2) return linksApart([text.trim()])
  const joins = (prev: string, next: string) =>
    /^\s*([-*+]|\d+[.)]|\|)/.test(next) || /^\s*([-*+]|\d+[.)]|\|)/.test(prev.split('\n').pop() ?? '') || /:\s*$/.test(prev) || /^\s*(```|~~~)/.test(next)
  const out: string[] = []
  let i = 0
  if (blocks[0].length <= 160 && !/\n/.test(blocks[0]) && !joins(blocks[0], blocks[1])) {
    out.push(blocks[0])
    i = 1
  }
  let bubble = ''
  for (; i < blocks.length; i++) {
    const b = blocks[i]
    if (!bubble) bubble = b
    else if (joins(bubble, b) || bubble.length + b.length < 520 || out.length >= 3) bubble += `\n\n${b}`
    else {
      out.push(bubble)
      bubble = b
    }
  }
  if (bubble) out.push(bubble)
  return linksApart(out)
}

/** A link on its own paragraph becomes its own part, so the PC and the phone both show it as a link card. */
function linksApart(parts: string[]): string[] {
  const out: string[] = []
  for (const part of parts) {
    if (/```|~~~/.test(part) || !/https?:\/\//i.test(part)) {
      out.push(part)
      continue
    }
    let rest: string[] = []
    for (const block of part.split(/\n[ \t]*\n/)) {
      if (standaloneLink(block)) {
        if (rest.length) out.push(rest.join('\n\n'))
        rest = []
        out.push(block.trim())
      } else rest.push(block)
    }
    if (rest.length) out.push(rest.join('\n\n'))
  }
  return out.filter((p) => p.trim())
}


/** True while a bot is mid-answer, so a new message can be added to the answer in progress instead of
 *  waiting for it to finish. */
export function canSteer(chat?: ChatState): boolean {
  return !!chat?.sessionId && (chat.status === 'thinking' || chat.status === 'streaming')
}

/** Steering: hands a message to the turn that is running now. Returns "redirected" (the reply being written
 *  was cut and the bot continues with this message), "queued" (it reaches the model with the next tool result),
 *  or null when the turn already ended (Hermes says "rejected") so the caller sends it as a normal message.
 *  Hermes' Bot Chat requires the turn's execution_generation. */
export async function steerTurn(
  call: (method: string, params: Record<string, unknown>, timeoutS?: number) => Promise<any>,
  chat: ChatState,
  text: string,
): Promise<'redirected' | 'queued' | null> {
  if (!chat.sessionId || typeof chat.generation !== 'number') return null
  try {
    // Always redirect. While the model is thinking or writing, Hermes cancels that one request and goes on
    // with the message as a real user message in the same turn. While a tool runs, Hermes turns it into a
    // steer that reaches the model with the tool's result. Otherwise it answers "rejected" and the caller
    // sends it as the next message. (session.steer while the model was thinking only buffered the text:
    // with no tool call after it, the answer ended without reading it and the message was lost.)
    const res = await call('session.redirect',
      { session_id: chat.sessionId, text, execution_generation: chat.generation }, 15)
    return res?.status === 'redirected' || res?.status === 'queued' ? res.status : null
  } catch {
    return null
  }
}

/** Messages this device added to an answer that has ended, which the PC's transcript still doesn't have
 *  (reconcile swaps a matched item for the transcript's copy, which carries no steerSent). */
export function lostSteers(chat?: ChatState): UserItem[] {
  if (!chat || chat.status !== 'idle') return []
  // A turn that failed (the model's usage limit, a provider error) is not sent again by itself: the error line
  // says what happened and you decide (Owner, 8 Dec 2026).
  const failedAt = chat.items.map((i) => i.kind).lastIndexOf('error')
  return chat.items.filter((i, at): i is UserItem => i.kind === 'user' && !!i.steerSent && at > failedAt && !inTranscript(chat, i))
}

/** Hermes joins two corrections sent during one answer into one message, so a sent message also counts
 *  as delivered when a stored message of the owner's contains it. */
function inTranscript(chat: ChatState, item: UserItem): boolean {
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim()
  const text = norm(item.text)
  return !!text && chat.items.some((i) => i !== item && i.kind === 'user' && !i.steerSent && norm(i.text).includes(text))
}

/** Drop this device's copies of added messages that the transcript already shows (inside a joined one). */
export function withoutDeliveredSteers(chat: ChatState): ChatState {
  const extra = chat.items.filter((i) => i.kind === 'user' && i.steerSent && inTranscript(chat, i))
  return extra.length ? { ...chat, items: chat.items.filter((i) => !extra.includes(i)) } : chat
}

/** After a redirect, the cut reply stays as it is and the new answer starts in its own bubble
 *  (Hermes keeps streaming into the same segment). */
export function endLiveBubble(chat: ChatState): ChatState {
  const items = chat.items.map((i) => (i.id === chat.liveId && i.kind === 'assistant' ? { ...i, streaming: false } : i)) as Item[]
  return { ...chat, items, liveId: undefined }
}

/** A recipient's turn belongs to the relay until a new turn or a user-facing prompt starts. */
export function relayTurn(items: Item[], start: number): { end: number; reply?: AssistantItem } {
  let end = start + 1
  let reply: AssistantItem | undefined
  for (; end < items.length; end++) {
    const it = items[end]!
    if (it.kind === 'user' || it.kind === 'incoming' || it.kind === 'approval' || it.kind === 'error' ||
        (it.kind === 'meta' && (it.variant === 'message-from' || it.variant === 'notice'))) break
    if (it.kind === 'assistant' && !it.interim && !it.streaming && it.text.trim() && !isSilent(it.text)) reply = it
  }
  const before = items[end - 1]
  if (end < items.length && before?.kind === 'meta' && before.variant === 'time') end--
  return { end, reply }
}

/** What the asking bot did after a teammate's answer: wrote about it (also while still writing), ended that turn
 *  without a word (the chat went on to another message), or nothing yet (it may still be on it). */
function afterAnswer(items: Item[], at: number): 'wrote' | 'ended' | 'open' {
  for (let j = at + 1; j < items.length; j++) {
    const it = items[j]!
    // Another teammate's answer to the same hand-off doesn't end it: the bot answers once all are in (KHA-76).
    if (it.kind === 'user' || (it.kind === 'incoming' && it.relay !== 'answer')) return 'ended'
    if (it.kind === 'assistant' && it.text.trim() && !isSilent(it.text)) return 'wrote'
  }
  return 'open'
}

/** Keep the conversation itself in its read-only thread and show its final result in the user's chat.
 *  `busy`: the chat's bot is working right now, so an answer with nothing after it is still being handled. */
export function foldRelays(items: Item[], busy = false): Item[] {
  const out: Item[] = []
  // Bots asked together in one "Messaged A and B" line: that line opens their conversation, so their answers add
  // no "Message from" line of their own (KHA-76, Owner 9 Dec 2026: the one Messaged line, then the bot's answer).
  let together = new Set<string>()
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    const next = items[i + 1]
    if (it.kind === 'user') together = new Set()
    if (it.kind === 'meta' && it.variant === 'messaged') together = new Set((it.bots?.length ?? 0) > 1 ? it.bots : [])
    if (it.kind === 'meta' && it.variant === 'message-from' && next?.kind === 'incoming' &&
        next.relay && it.bots?.[0] === next.from) continue
    if (it.kind !== 'incoming' || !it.relay) {
      out.push(it)
      continue
    }
    if (it.relay === 'answer') {
      if (!together.has(it.from)) out.push({ id: `rl-${it.id}`, kind: 'meta', variant: 'message-from', bots: [it.from], relay: 'answer', ts: it.ts })
      // The bot that asked tells Owner the result in its own words ("Ghost found…", Owner 2026-11-21); the
      // teammate's own reply stays one tap away on the line above. Only when the asking bot's turn ended with no
      // summary (an older bot that answered [SILENT]) is the teammate's reply shown as it is, so nothing is lost.
      // While the asking bot is still on it, nothing shows: the reply used to flash in this chat and vanish when
      // the summary came (Owner, 7 Dec 2026).
      const next = afterAnswer(items, i)
      const open = next === 'open' && (busy || !!it.waiting)
      if (!it.relayPrivate && next !== 'wrote' && !open) out.push({ id: it.id, kind: 'assistant', text: it.text, ts: it.ts })
      continue
    }
    // The answer to a teammate goes back to the bot that asked, which tells Owner (Owner, 5 Dec 2026: "the response
    // should come to the main bot only"). Here it stays inside the shared thread, which holds both bots' messages.
    const { end, reply } = relayTurn(items, i)
    out.push({ id: `rl-${it.id}`, kind: 'meta', variant: 'relay-thread', bots: [it.from], relay: 'request',
      count: reply ? 2 : 1, ts: it.ts })
    i = end - 1
  }
  return out
}

/** A collapsed "N steps" row for consecutive tool calls. */
export interface StepGroup { kind: 'tools'; id: string; tools: ToolItem[] }

/** A bot's "what I'm doing" line between steps. Like OpenBot (behaviour only), it goes inside the steps list
 *  as a line of its own instead of a chat bubble (Owner 9 Dec 2026: "mine sends messages, it shouldn't"). */
function noteOf(it: Item): ToolItem | undefined {
  if (it.kind !== 'assistant' || !it.interim || it.image || !it.text.trim()) return undefined
  return { id: it.id, kind: 'tool', callId: it.id, name: '__note', args: {}, label: it.text.trim(), status: 'done', ts: it.ts }
}

/** Keep the replies in chat order; each run of steps and the bot's lines between them becomes one steps row. */
export function groupSteps<T extends Item>(items: T[]): (T | StepGroup)[] {
  const out: (T | StepGroup)[] = []
  let group: StepGroup | undefined
  for (const it of items) {
    const step: ToolItem | undefined = it.kind === 'tool' ? (it as Item as ToolItem) : noteOf(it)
    if (!step) {
      out.push(it)
      group = undefined
      continue
    }
    if (step.name === 'message_agent' || /cron/i.test(step.name)) continue
    if (!group) {
      group = { kind: 'tools', id: `g${it.id}`, tools: [] }
      out.push(group)
    }
    group.tools.push(step)
  }
  return out
}
