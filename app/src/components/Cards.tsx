import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronRight, Clock, Globe, Monitor, Wrench, Check, X, Sparkles, Search, SquareTerminal, FilePen, FileText, Brain, Image as ImageIcon, MessageCircleQuestion, Users, ListChecks, Mail, Calendar, BookOpen, type LucideIcon } from 'lucide-react'
import { hub } from '../lib/hub'
import { useGroove } from '../lib/store'
import { accentVars, Avatar } from './Avatar'
import type { ApprovalItem, ComputerItem, MetaItem, ToolItem } from '../types'
import { BotChip } from './Markdown'
import { activityFor } from '../lib/chat'
import { withoutCiteTokens } from '../lib/citations'
import { choiceText } from '../lib/choiceText'
import { webUrl } from '../lib/links'
import { agentBot } from '../lib/agents'

export { standaloneLink, webUrl } from '../lib/links'

interface Preview {
  title?: string
  description?: string
  image?: string | null
  site?: string
  favicon?: string | null
  error?: string
}
const previews = new Map<string, Promise<Preview>>()
function unfurl(url: string): Promise<Preview> {
  if (!previews.has(url)) {
    if (previews.size >= 200) previews.delete(previews.keys().next().value!)
    previews.set(url, hub.rest<Preview>(`/api/unfurl?url=${encodeURIComponent(url)}`).catch(() => ({ error: 'x' })))
  }
  return previews.get(url)!
}

export function SiteIcon({ url }: { url: URL }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="site-icon" aria-hidden="true">
      {failed || hub.demo ? <Globe size={14} /> : (
        <img src={hub.media(`/api/site-icon?origin=${encodeURIComponent(url.origin)}`)}
          alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      )}
    </span>
  )
}

export function SharedLink({ href, label }: { href: string; label?: string }) {
  const url = webUrl(href)
  const [preview, setPreview] = useState<Preview | null>(null)
  const host = url?.hostname.replace(/^www\./, '') ?? href
  const load = () => {
    if (!preview && url) void unfurl(url.href).then(setPreview)
  }
  return (
    <a className="shared-link" href={href} target="_blank" rel="noreferrer noopener" onFocus={load} onMouseEnter={load}>
      {url && <SiteIcon key={url.origin} url={url} />}
      <span className="shared-link-text">
        <strong>{label || preview?.title || host}</strong>
        <span>{host}</span>
      </span>
    </a>
  )
}

/** A link with its site icon. Hover (or focus) opens a preview card with title, summary and image. */
/** A link written as just its site's name ("liveriga.com"): the bot citing where a fact came from. It shows as a
 *  small pill with the site's icon after the sentence (Owner 9 Dec 2026, OpenBot's answers as the model). */
function isSourceLink(children: ReactNode, host: string | undefined): boolean {
  const text = (Array.isArray(children) ? children.join('') : String(children ?? '')).trim().toLowerCase().replace(/^www\./, '')
  return !!host && !!text && (text === host || host.endsWith(`.${text}`) || text.endsWith(`.${host}`))
}

export function LinkCard({ href, children }: { href: string; children: ReactNode }) {
  const [data, setData] = useState<Preview | null>(null)
  const [open, setOpen] = useState(false)
  const url = webUrl(href)
  const host = url?.hostname.replace(/^www\./, '')
  useEffect(() => {
    if (!open || !/^https?:\/\//i.test(href)) return
    let active = true
    void unfurl(href).then((preview) => { if (active) setData(preview) })
    return () => { active = false }
  }, [open, href])
  return (
    <span className="link-wrap" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
      <a className={isSourceLink(children, host) ? 'link source' : 'link'} href={href} target="_blank" rel="noreferrer noopener">
        {url && <SiteIcon key={url.origin} url={url} />}
        {children}
      </a>
      <AnimatePresence>
        {open && data && !data.error && data.title && (
          <motion.span className="link-card" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.05 }}>
            {data.image && webUrl(data.image) && <img src={data.image} alt="" loading="lazy" referrerPolicy="no-referrer" />}
            <span className="link-card-body">
              <span className="link-card-site">{data.site ?? host}</span>
              <span className="link-card-title">{data.title}</span>
              {data.description && <span className="link-card-desc">{data.description}</span>}
            </span>
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  )
}

/** "Messaged @Ghost", "Message from @Ghost", routine and notice lines between bubbles. */
/** `from`: the bot whose work this line is in, when it isn't the open chat's bot (the Tasks panel, KHA-76). */
export function MetaLine({ item, from }: { item: MetaItem; from?: string }) {
  if (item.variant === 'time') return <div className="meta-time">{item.text}</div>
  if (item.variant === 'notice') return <div className="meta-line muted">{item.text}</div>
  if (item.variant === 'routine')
    return (
      <div className="meta-line">
        <Clock size={13} />
        <span>Created routine</span>
        <span className="routine-name">{(item.routines ?? []).join(' and ')}</span>
      </div>
    )
  if (item.variant === 'relay-thread') {
    const other = item.bots?.[0] ?? ''
    const count = Math.max(1, item.count ?? 1)
    return (
      <div className="meta-line relay">
        <button className="relay-thread" onClick={() => openRelay(other, from)}>
          <span>{count} {count === 1 ? 'message' : 'messages'} with</span>
          <RelayBot profile={other} />
          <ChevronRight size={13} className="chev" />
        </button>
      </div>
    )
  }
  const verb = item.variant === 'messaged' ? 'Messaged' : 'Message from'
  const other = item.bots?.[0] ?? ''
  // The line itself opens the conversation between the two bots.
  return (
    <div className="meta-line relay">
      <button className="relay-thread" onClick={() => openRelay(other, from)} disabled={!other}>
        <span>{verb}</span>
        {(item.bots ?? []).map((b, i, all) => (
          <Fragment key={b}>
            {i > 0 && <span className={i === all.length - 1 ? 'relay-and' : 'relay-and comma'}>{i === all.length - 1 ? 'and' : ','}</span>}
            <RelayName profile={b} />
          </Fragment>
        ))}
        <ChevronRight size={13} className="chev" />
      </button>
    </div>
  )
}

/** Open (or close) the conversation between the open chat's bot and `profile`. From the Tasks panel (`from`), the
 *  asking bot's chat opens with that conversation in it. */
function openRelay(profile: string, from?: string) {
  const { active, page, relay, set, openBot } = useGroove.getState()
  if (from && from !== profile && (page !== 'chat' || active !== from)) {
    void openBot(from)
    useGroove.getState().set({ relay: { a: from, b: profile } })
    return
  }
  if (profile && active !== profile) set({ relay: relay?.a === active && relay.b === profile ? undefined : { a: active, b: profile } })
}

function RelayBot({ profile }: { profile: string }) {
  const bot = useGroove((s) => s.bots.find((b) => b.profile === profile)) ?? agentBot(profile)
  if (!bot) return <span>{profile === 'teammate' || !profile ? 'a teammate' : profile}</span>
  return (
    <span className="relay-bot">
      <Avatar bot={bot} size={16} rest />
      <span style={{ color: `color-mix(in srgb, ${accentVars(bot)['--accent']} 42%, light-dark(black, white))` }}>{bot.name}</span>
    </span>
  )
}

/** The bot's picture and name inside a relay line. A plain span: the whole line is the button. It used to be a
 *  button of its own inside the line's button, so a click on the name opened the chat and the line's own click
 *  closed it again at once ("clicking Forge opens nothing", Owner, 8 Dec 2026). */
function RelayName({ profile }: { profile: string }) {
  const bot = useGroove((s) => s.bots.find((b) => b.profile === profile)) ?? agentBot(profile)
  if (!bot) return <span>{profile === 'teammate' ? 'a teammate' : profile}</span>
  return (
    <span className="relay-name">
      <Avatar bot={bot} size={16} rest />
      <span>{bot.name}</span>
    </span>
  )
}

/** How long a run of steps took ("7s", "1m 26s"), from the first step's time to the last's; '' when unknown. */
function stepsTook(tools: ToolItem[]): string {
  const times = tools.map((t) => t.ts).filter((t): t is number => typeof t === 'number')
  if (times.length < 2) return ''
  const s = Math.round(Math.max(...times) - Math.min(...times))
  if (s < 1) return ''
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

/** A small picture of what a step does, beside its line (Owner 9 Dec 2026: "each has a little logo next to it"). */
function stepIcon(name: string): LucideIcon {
  const n = name.toLowerCase()
  if (n === '__note') return Sparkles
  if (/search/.test(n) && /web|google|brave|tavily|exa/.test(n)) return Search
  if (/web|browser|fetch|url|crawl|scrape/.test(n)) return Globe
  if (/computer|screen|mouse|keyboard/.test(n)) return Monitor
  if (/memory|recall|remember/.test(n)) return Brain
  if (/skill/.test(n)) return BookOpen
  if (/terminal|shell|exec|command|process/.test(n)) return SquareTerminal
  if (/image|vision|photo/.test(n)) return ImageIcon
  if (/clarify|ask/.test(n)) return MessageCircleQuestion
  if (/delegate|agent|subagent/.test(n)) return Users
  if (/todo|plan/.test(n)) return ListChecks
  if (/mail|gmail/.test(n)) return Mail
  if (/calendar/.test(n)) return Calendar
  if (/write|edit|patch|create/.test(n)) return FilePen
  if (/read|view|open|list|glob|grep|find|file/.test(n)) return FileText
  return Wrench
}

/** One row for a run of steps: "N steps · failed · time", opening to every step and the bot's lines between them,
 *  each with its icon. Open while the bot is still working, so you can watch it. */
export function ToolRow({ tools: all }: { tools: ToolItem[] }) {
  const running = all.some((t) => t.status === 'running')
  const [open, setOpen] = useState(running)
  useEffect(() => { if (running) setOpen(true) }, [running])
  const failed = all.filter((t) => t.status === 'error').length
  const took = stepsTook(all)
  if (!all.length) return null
  const current = [...all].reverse().find((t) => t.status === 'running')
  const lineOf = (t: ToolItem) => t.name === '__note' ? withoutCiteTokens(t.label ?? '') : t.label || activityFor(t.name, t.args)
  return (
    <div className="tools">
      <button className="tools-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>{current ? lineOf(current) : `${all.length} step${all.length > 1 ? 's' : ''}`}</span>
        {!running && failed > 0 && <span className="tools-failed">{failed} failed</span>}
        {!running && took && <span className="tools-took">{took}</span>}
        <ChevronRight size={13} className="chev" style={{ transform: open ? 'rotate(90deg)' : undefined }} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div className="tools-body" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}>
            {all.map((t) => {
              const Icon = stepIcon(t.name)
              return (
                <div key={t.id} className={`tool-line ${t.name === '__note' ? 'note' : t.status}`} aria-label={t.name === '__note' ? undefined : t.name}>
                  <span className="tool-icon">{t.status === 'running' ? <span className="spinner xs" /> : t.status === 'error' ? <X size={14} /> : <Icon size={14} />}</span>
                  <span className="tool-name selectable">{lineOf(t)}</span>
                </div>
              )
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

const COMPUTER_LABEL: Record<ComputerItem['status'], string> = {
  working: 'Working on the computer…',
  control: "You're in control",
  done: 'Finished on the computer',
  error: 'Computer action failed',
}

export function ComputerCard({ item }: { item: ComputerItem }) {
  return (
    <div className={`computer-card ${item.status}`}>
      <div className="computer-thumb">
        <Monitor size={20} />
        {item.status === 'working' && <span className="scan" />}
      </div>
      <div className="computer-text">
        <div className="computer-title">{COMPUTER_LABEL[item.status]}</div>
        <div className="computer-sub">{item.description}</div>
      </div>
    </div>
  )
}

/** Question / approval card: option chips the user taps. */
export function ApprovalCard({ item, profile }: { item: ApprovalItem; profile: string }) {
  const answer = useGroove((s) => s.answer)
  const settled = item.status !== 'open'
  const label = (c: string) => (c === 'once' ? 'Allow once' : c === 'always' ? 'Always allow' : c === 'deny' ? 'Deny' : c === 'session' ? 'Allow in this chat' : c)
  return (
    <motion.div className="ask-card" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.12 }}>
      <div className="ask-title">{item.title}</div>
      {item.detail && <div className="ask-detail selectable">{item.detail}</div>}
      {settled ? (
        <div className="ask-done">
          {item.status === 'denied' ? <X size={14} /> : <Check size={14} />}
          <span>{item.answer ? (item.ask === 'clarify' ? choiceText(item.answer).label : label(item.answer)) : item.status}</span>
        </div>
      ) : (
        <div className="ask-choices">
          {item.choices.map((c) => {
            const text = item.ask === 'clarify' ? choiceText(c) : undefined
            return (
              <button key={c} className={`ask-choice${c === 'deny' ? ' deny' : ''}${text?.note ? ' with-note' : ''}`} onClick={() => void answer(profile, item.id, c)}>
                {text ? <><span className="ask-choice-label">{text.label}{text.recommended && <em> Recommended</em>}</span>{text.note && <small>{text.note}</small>}</> : label(c)}
              </button>
            )
          })}
        </div>
      )}
    </motion.div>
  )
}

export function BotAvatarById({ profile, size = 28 }: { profile: string; size?: number }) {
  const bot = useGroove((s) => s.bots.find((b) => b.profile === profile))
  if (!bot) return <span style={{ width: size, height: size }} className="avatar-missing" />
  return <Avatar bot={bot} size={size} rest />
}
