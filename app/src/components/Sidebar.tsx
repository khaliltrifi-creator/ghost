import { FIRST, ShowMore, useShowMore } from './ShowMore'
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronDown, Clock, LayoutGrid, ListChecks, Network, Plug, Plus, Search, Sparkles, Star, X } from 'lucide-react'
import { useGroove } from '../lib/store'
import { hub } from '../lib/hub'
import { UsageMeter } from './UsageMeter'
import { usePhoneLayout } from '../lib/phoneLayout'
import { rowPreview } from '../lib/chat'
import { Avatar, lookAt, lookAway } from './Avatar'
import { openHomeSearch } from './SearchPalette'
import { usePhoneBackDismiss } from '../lib/phoneBack'
import { SwipeRow } from './SwipeRow'
import { useBotHoldMenu } from './BotHoldMenu'
import type { Bot } from '../types'
import { initials } from '../lib/initials'
import { useNeedsYou } from './TasksPage'



function lastActiveLabel(timestamp: number): string {
  const date = new Date(timestamp * 1000)
  const now = new Date()
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  }
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'
  if (timestamp * 1000 >= Date.now() - 6 * 86400000) return date.toLocaleDateString([], { weekday: 'long' })
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

function Row({ bot, active }: { bot: Bot; active: boolean }) {
  const open = useGroove((s) => s.openBot)
  const chat = useGroove((s) => s.chats[bot.profile])
  const unread = useGroove((s) => s.unread[bot.profile])
  const routines = useGroove((s) => s.routines[bot.profile])
  const scheduled = routines?.filter((routine) => routine.enabled).length ?? 0
  const busy = chat && (chat.status === 'thinking' || chat.status === 'streaming' || chat.status === 'sending')
  const latest = useMemo(() => rowPreview(chat, bot), [chat, bot])
  const preview = latest.text ?? bot.role
  const lastActive = latest.ts ?? bot.lastActive
  return (
    <button className={`row look${active ? ' active' : ''}`} onClick={() => void open(bot.profile)} aria-current={active}
      onPointerMove={(e) => e.pointerType === 'mouse' && lookAt(e.currentTarget, e, 120)}
      onPointerLeave={(e) => lookAway(e.currentTarget)}>
      <span className="row-avatar">
        <Avatar bot={bot} size={36} />
      </span>
      <span className="row-text">
        <span className="row-heading">
          <span className="row-name">{bot.name}</span>
          {lastActive ? <span className="row-time">{lastActiveLabel(lastActive)}</span> : null}
        </span>
        <span className="row-preview">{busy && chat?.status !== 'streaming' ? <span className="shimmer">{chat?.activity ?? 'Thinking'}</span> : busy ? 'Typing…' : preview}</span>
      </span>
      {scheduled > 0 && <span className="row-routines" aria-label={`${scheduled} scheduled ${scheduled === 1 ? 'routine' : 'routines'}`}><Clock size={12} /> {scheduled}</span>}
      {unread && !active && <span className="row-unread" />}
    </button>
  )
}

/** On the PC a right-click on a bot opens the same menu a hold opens on a phone (Mark read, Pin, Move to, Hide...). */
function RightClickMenu({ bot, children }: { bot: Bot; children: React.ReactNode }) {
  const hold = useBotHoldMenu(bot)
  return (
    <div onContextMenu={hold.handlers.onContextMenu}>
      {children}
      {hold.menu}
    </div>
  )
}

function Featured({ bot, active }: { bot: Bot; active: boolean }) {
  const open = useGroove((s) => s.openBot)
  const chat = useGroove((s) => s.chats[bot.profile])
  const [hover, setHover] = useState(false)
  const hold = useBotHoldMenu(bot)
  const preview = rowPreview(chat, bot).text
  return (
    <div className="featured-wrap" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button {...hold.handlers} className={`featured look${active ? ' active' : ''}`} onClick={() => { if (!hold.consumeClick()) void open(bot.profile) }}
        onPointerMove={(e) => e.pointerType === 'mouse' && lookAt(e.currentTarget, e, 140)}
        onPointerLeave={(e) => lookAway(e.currentTarget)}>
        <span className="featured-avatar">
          <Avatar bot={bot} size={60} />
          <span className="featured-star">
            <Star size={9} fill="currentColor" strokeWidth={0} />
          </span>
        </span>
        <span className="featured-name">{bot.name}</span>
      </button>
      <AnimatePresence>
        {hover && preview && (
          <motion.div className="featured-card" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.03 } }} transition={{ delay: 0.25, duration: 0.04 }}>
            <div className="featured-card-head">
              <Avatar bot={bot} size={18} rest />
              <span>{bot.name}</span>
            </div>
            <div className="featured-card-text">{preview}</div>
          </motion.div>
        )}
      </AnimatePresence>
      {hold.menu}
    </div>
  )
}

type RosterDrag = { kind: 'group' | 'bot'; id: string }
type Destination = { section: string | null; row?: string; edge?: 'before' | 'after' }
type SortControls = {
  drag: RosterDrag | null
  target: Destination | null
  start: (event: DragEvent, item: RosterDrag) => void
  end: () => void
  over: (event: DragEvent, section: string | null, row?: string) => void
  drop: (event: DragEvent, section: string | null, rows: Bot[], row?: string) => void
}

function Section({ name, section, bots, active, sort }: {
  name: string; section: string | null; bots: Bot[]; active: string; sort?: SortControls
}) {
  const collapsed = useGroove((s) => s.collapsed[name])
  const set = useGroove((s) => s.set)
  const all = useGroove((s) => s.collapsed)
  const target = sort?.target?.section === section ? sort.target : null
  // PC: 5 bots per section and "Show more"; the open bot always shows, and a drag shows them all.
  const [limit, more, less] = useShowMore(`section:${name}`)
  const capped = Boolean(sort) && !sort?.drag
  const shown = capped ? bots.filter((b, i) => i < limit || b.profile === active) : bots
  return (
    <div className="section" data-target={target && !target.row ? target.edge ?? 'group' : undefined}
      onDragOver={(event) => sort?.over(event, section)}
      onDrop={(event) => sort?.drop(event, section, bots)}>
      <button className="section-head" onClick={() => set({ collapsed: { ...all, [name]: !collapsed } })} aria-expanded={!collapsed}
        draggable={Boolean(sort && section !== null)}
        onDragStart={(event) => section !== null && sort?.start(event, { kind: 'group', id: section })}
        onDragEnd={sort?.end}>
        <span>{name}</span>
        {bots.length > 0 && <span className="section-count" aria-label={`${bots.length} ${bots.length === 1 ? 'bot' : 'bots'}`}>{bots.length}</span>}
        <ChevronDown size={13} className="section-chev" style={{ transform: collapsed ? 'rotate(-90deg)' : undefined }} />
      </button>
      <div className="section-content" data-collapsed={Boolean(collapsed)} inert={collapsed}>
        <div className="section-body">
          {shown.map((b) => (
            sort ? (
              <div key={b.profile} className="roster-row" draggable
                data-dragging={sort.drag?.kind === 'bot' && sort.drag.id === b.profile || undefined}
                data-target={target?.row === b.profile ? target.edge : undefined}
                onDragStart={(event) => sort.start(event, { kind: 'bot', id: b.profile })}
                onDragEnd={sort.end}
                onDragOver={(event) => sort.over(event, section, b.profile)}
                onDrop={(event) => sort.drop(event, section, bots, b.profile)}>
                <RightClickMenu bot={b}><Row bot={b} active={b.profile === active} /></RightClickMenu>
              </div>
            ) : <SwipeRow key={b.profile} bot={b}><Row bot={b} active={b.profile === active} /></SwipeRow>
          ))}
          {capped && <ShowMore left={bots.length - shown.length} onClick={more} onLess={limit > FIRST ? less : undefined} />}
        </div>
      </div>
    </div>
  )
}

function AppsMenu({ onClose }: { onClose: () => void }) {
  const set = useGroove((s) => s.set)
  const go = (page: 'skills' | 'connectors') => {
    set({ page })
    onClose()
  }
  return (
    <motion.div className="menu apps-menu" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.08 }}>
      <button className="menu-item" onClick={() => go('skills')}>
        <Sparkles size={15} /> Skills
      </button>
      <button className="menu-item" onClick={() => go('connectors')}>
        <Plug size={15} /> Connectors &amp; Plugins
      </button>
    </motion.div>
  )
}

const WIDTH_KEY = 'groove.sidebarWidth'
const MIN_W = 220
const MAX_W = 440
function applyWidth(px: number | null) {
  if (px) document.documentElement.style.setProperty('--sidebar-user-w', `${px}px`)
  else document.documentElement.style.removeProperty('--sidebar-user-w')
}
try {
  const saved = Number(localStorage.getItem(WIDTH_KEY))
  if (saved >= MIN_W && saved <= MAX_W) applyWidth(saved)
} catch { /* storage blocked: default width */ }

/** Drag the sidebar's right edge to resize it (PC). Double-click puts it back. */
function ResizeEdge() {
  const start = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const edge = event.currentTarget
    const left = edge.parentElement!.getBoundingClientRect().left
    edge.setPointerCapture(event.pointerId)
    document.documentElement.classList.add('resizing-sidebar')
    let width = 0
    const move = (e: PointerEvent) => {
      width = Math.round(Math.min(MAX_W, Math.max(MIN_W, e.clientX - left)))
      applyWidth(width)
    }
    const up = () => {
      edge.removeEventListener('pointermove', move)
      edge.removeEventListener('pointerup', up)
      edge.removeEventListener('pointercancel', up)
      document.documentElement.classList.remove('resizing-sidebar')
      try { if (width) localStorage.setItem(WIDTH_KEY, String(width)) } catch { /* not saved */ }
    }
    edge.addEventListener('pointermove', move)
    edge.addEventListener('pointerup', up)
    edge.addEventListener('pointercancel', up)
  }
  const reset = () => {
    applyWidth(null)
    try { localStorage.removeItem(WIDTH_KEY) } catch { /* nothing saved */ }
  }
  return <div className="sidebar-resize no-drag" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" onPointerDown={start} onDoubleClick={reset} />
}

export function Sidebar() {
  const bots = useGroove((s) => s.bots)
  const sections = useGroove((s) => s.sections)
  const active = useGroove((s) => s.active)
  const page = useGroove((s) => s.page)
  const userName = useGroove((s) => s.userName)
  const rosterError = useGroove((s) => s.rosterError)
  const conn = useGroove((s) => s.conn)
  const set = useGroove((s) => s.set)
  const [apps, setApps] = useState(false)
  const phone = usePhoneLayout()
  const waiting = useNeedsYou()
  const [drag, setDrag] = useState<RosterDrag | null>(null)
  const dragging = useRef<RosterDrag | null>(null)
  const [target, setTarget] = useState<Destination | null>(null)
  const saving = useRef(false)
  usePhoneBackDismiss(apps, () => setApps(false))

  const visible = useMemo(() => bots.filter((b) => !b.hidden), [bots])
  // Several bots can be pinned; they sit side by side at the top, in their saved order.
  const pinned = visible.filter((b) => b.featured).sort((a, b) => (a.order || Infinity) - (b.order || Infinity))
  const rest = visible.filter((b) => !b.featured)
  const known = new Set(sections)
  const loose = rest.filter((b) => !b.section || !known.has(b.section))
  const current = page === 'chat' ? active : ''
  // The custom MIME type keeps roster sorting separate from drops from Explorer.
  const mime = 'application/x-groove-roster'
  const insertion = (event: DragEvent) =>
    event.clientY < event.currentTarget.getBoundingClientRect().top + event.currentTarget.clientHeight / 2 ? 'before' : 'after'
  const end = () => { dragging.current = null; setDrag(null); setTarget(null) }
  const sort: SortControls = {
    drag, target, end,
    start(event, item) {
      if (saving.current) { event.preventDefault(); return }
      event.stopPropagation()
      event.dataTransfer.setData(mime, item.id)
      event.dataTransfer.effectAllowed = 'move'
      dragging.current = item
      setDrag(item)
    },
    over(event, section, row) {
      const drag = dragging.current
      if (!drag || !event.dataTransfer.types.includes(mime) || (drag.kind === 'group' && section === null)) return
      if (drag.kind === 'group' && row) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'move'
      const edge = row || drag.kind === 'group' ? insertion(event) : undefined
      setTarget((last) => last?.section === section && last.row === row && last.edge === edge ? last : { section, row, edge })
    },
    drop(event, section, rows, row) {
      const drag = dragging.current
      if (!drag || !event.dataTransfer.types.includes(mime) || (drag.kind === 'group' && (row || section === null))) return
      event.preventDefault()
      event.stopPropagation()
      end()
      if ((drag.kind === 'bot' ? row : section) === drag.id) return
      const ids = drag.kind === 'bot' ? rows.map((bot) => bot.profile) : sections
      const anchor = drag.kind === 'bot' ? row : section
      const edge = insertion(event)
      const before = anchor == null ? null : ids[ids.indexOf(anchor) + (edge === 'after' ? 1 : 0)] ?? null
      saving.current = true
      void hub.rest('/api/roster/move', { ...drag, section, before })
        .then(() => useGroove.getState().loadRoster())
        .catch((error: Error) => useGroove.getState().say(error.message))
        .finally(() => { saving.current = false })
    },
  }
  const sortRows = (list: Bot[]) => list.sort((a, b) => (a.order || Infinity) - (b.order || Infinity))

  return (
    <aside className="sidebar">
      {!phone && <ResizeEdge />}
      <div className="sidebar-top drag" data-tauri-drag-region>
        <button className="mobile-profile me-badge no-drag" onClick={() => set({ page: 'settings' })} aria-label="Profile settings">
          {initials(userName || 'Me')}
        </button>
        {phone && <UsageMeter />}
        <div className="sidebar-actions no-drag">
          {/* The phone has no side column, so Tasks sits here (KHA-71); the PC hides it beside the canvas button. */}
          <button className="icon-btn sidebar-canvas sidebar-tasks" onClick={() => set({ page: 'tasks' })}
            aria-label={waiting ? `Threads, ${waiting} waiting for you` : 'Threads'} title="Threads">
            <ListChecks size={17} strokeWidth={2.2} />
            {waiting > 0 && <span className="rail-badge" aria-hidden="true">{waiting > 9 ? '9+' : waiting}</span>}
          </button>
          <button className="icon-btn sidebar-canvas" onClick={() => set({ page: 'canvas' })} aria-label="Canvas" title="Canvas">
            <Network size={17} strokeWidth={2.2} />
          </button>
          <button className="icon-btn desktop-search" onClick={() => set({ searchOpen: true })} aria-label="Search">
            <Search size={17} strokeWidth={2.2} />
          </button>
          <button className="icon-btn" onClick={() => set({ newBotOpen: true })} aria-label="New bot">
            <Plus size={19} strokeWidth={2.2} />
          </button>
        </div>
      </div>

      <div className="sidebar-list scroll" onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setTarget(null)
      }}>
        {pinned.length > 0 && <div className={`featured-row${pinned.length > 1 ? ' many' : ''}`}>
          {pinned.map((b) => (
            <div key={b.profile} className="featured-drag" draggable={!phone}
              onDragStart={phone ? undefined : (event) => sort.start(event, { kind: 'bot', id: b.profile })} onDragEnd={end}>
              <Featured bot={b} active={b.profile === current} />
            </div>
          ))}
        </div>}
        {sections.map((name) => {
          const list = sortRows(rest.filter((b) => b.section === name))
          return list.length || !phone ? <Section key={name} name={name} section={name} bots={list} active={current} sort={phone ? undefined : sort} /> : null
        })}
        {(loose.length > 0 || drag?.kind === 'bot') && <Section name={sections.length ? 'Unassigned' : 'Bots'} section={null} bots={sortRows(loose)} active={current} sort={phone ? undefined : sort} />}
        {!visible.length && (
          <div className="empty-note">
            {conn === 'connecting' ? 'Connecting…' : rosterError ? `Bots are unavailable: ${rosterError}` : 'No bots yet. Press + to create one.'}
          </div>
        )}
      </div>

      {!phone && <div className="sidebar-usage"><UsageMeter /></div>}
      <div className="sidebar-foot">
        <div className="apps-wrap">
          <button className="icon-btn" onClick={() => setApps(!apps)} aria-label="Skills and connectors" aria-expanded={apps}>
            <LayoutGrid size={17} strokeWidth={2.1} />
          </button>
          <AnimatePresence>{apps && <AppsMenu onClose={() => setApps(false)} />}</AnimatePresence>
          {apps && <div className="menu-scrim" onClick={() => setApps(false)} />}
        </div>
        <button id="groove-home-search" className="mobile-search-trigger" onClick={openHomeSearch} aria-haspopup="dialog">
          <Search size={18} /> <span>Search</span>
        </button>
      </div>
    </aside>
  )
}
