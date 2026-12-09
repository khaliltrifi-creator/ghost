/**
 * "Needs your OK": every bot's action waiting for Owner (send, post, pay, buy, delete). In that bot's chat the card
 * sits at the end of the conversation; on every other screen of the PC and web app it floats top right. One tap
 * answers: Approve lets it run this once, Deny stops it. "Always allow" lives in Approval rules.
 */
import { useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, ChevronDown, X } from 'lucide-react'
import { Avatar } from './Avatar'
import { useGroove } from '../lib/store'
import { useApprovals } from '../lib/approvalsLive'
import { approvalAge, approvalBadge, approvalHeadline, type PendingApproval } from '../lib/approvals'

const SHOWN = 3
const SWIPE_AWAY_PX = 90
/** A swipe ends with a mouse-up on the card: that is not a click on its title. */
let draggedAt = 0

/** Hide a floating card; the bot's chat keeps it and shows as unread until Owner looks. */
function putAway(item: PendingApproval) {
  useApprovals.getState().hide(item.id)
  const s = useGroove.getState()
  useGroove.setState({ unread: { ...s.unread, [item.profile]: true } })
}

/** The bot whose chat is on screen ('' when none), so its cards show in the chat instead of floating. */
const chatOnScreen = (s: ReturnType<typeof useGroove.getState>) =>
  s.page === 'chat' && !s.relay && (s.mobileView === 'chat' || !window.matchMedia('(max-width: 720px)').matches) ? s.active : ''

export function ApprovalTray() {
  const all = useApprovals((s) => s.list)
  const inChat = useGroove(chatOnScreen)
  const hidden = useApprovals((s) => s.hidden)
  // The Tasks page shows every waiting OK in its own panel, so nothing floats over it (KHA-71).
  const onTasks = useGroove((s) => s.page === 'tasks')
  const list = onTasks ? [] : all.filter((a) => a.profile !== inChat && !hidden[a.id])
  const reduce = useReducedMotion()
  const shown = list.slice(0, SHOWN)
  return (
    <div className="approval-tray" role="region" aria-label="Waiting for your OK">
      <AnimatePresence initial={false}>
        {shown.map((item) => (
          <motion.div key={item.id} layout={!reduce}
            initial={reduce ? { opacity: 0 } : { y: -16, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={reduce ? { opacity: 0 } : { x: 120, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            // Swipe it away to the right: it stays in that bot's chat.
            drag="x" dragConstraints={{ left: 0, right: 0 }} dragElastic={{ left: 0.05, right: 0.9 }}
            onDragStart={() => { draggedAt = Date.now() }}
            onDragEnd={(_, info) => { draggedAt = Date.now(); if (info.offset.x > SWIPE_AWAY_PX || info.velocity.x > 600) putAway(item) }}>
            <ApprovalCardView item={item} floating />
          </motion.div>
        ))}
      </AnimatePresence>
      {list.length > SHOWN && <div className="approval-more">{list.length - SHOWN} more waiting</div>}
    </div>
  )
}

/** This bot's waiting actions, at the end of its chat. */
export function ChatApprovals({ profile }: { profile: string }) {
  const all = useApprovals((s) => s.list)
  const list = all.filter((a) => a.profile === profile && !a.inChat)
  if (!list.length) return null
  return (
    <div className="chat-approvals">
      {list.map((item) => <ApprovalCardView key={item.id} item={item} />)}
    </div>
  )
}

export function ApprovalCardView({ item, floating = false }: { item: PendingApproval; floating?: boolean }) {
  const bot = useGroove((s) => s.bots.find((b) => b.profile === item.profile))
  const busy = useApprovals((s) => s.busy[item.id])
  const decide = useApprovals((s) => s.decide)
  const [open, setOpen] = useState(false)
  const name = bot?.name ?? item.profile
  const openChat = () => { if (Date.now() - draggedAt > 400) void useGroove.getState().openBot(item.profile) }
  return (
    <div className={`approval-card kind-${item.kind}`} role="alertdialog" aria-label={approvalHeadline(name, item)}>
      {floating && (
        <button className="approval-close" onClick={() => putAway(item)} aria-label="Hide (it stays in the chat)" title="Hide (it stays in the chat)">
          <X size={14} />
        </button>
      )}
      <div className="approval-top">
        <button className="approval-bot" onClick={openChat} aria-label={`Open ${name}`}>
          {bot ? <Avatar bot={bot} size={34} rest /> : <span className="approval-dot" />}
        </button>
        <div className="approval-text">
          <div className="approval-meta">
            <span className="approval-badge">{approvalBadge(item.kind)}</span>
            <span>Needs your OK · {approvalAge(item.ts)}</span>
          </div>
          {floating
            ? <button className="approval-headline as-link" onClick={openChat}>{approvalHeadline(name, item)}</button>
            : <div className="approval-headline">{approvalHeadline(name, item)}</div>}
          {item.rule && <div className="approval-rule">Your rule: “{item.rule}”</div>}
        </div>
      </div>
      {item.detail && (
        <>
          <button className={`approval-more-btn${open ? ' open' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>
            <ChevronDown size={14} /> {open ? 'Hide the exact step' : 'Show the exact step'}
          </button>
          {open && <pre className="approval-detail selectable">{item.detail}</pre>}
        </>
      )}
      <div className="approval-actions">
        <button className="approval-btn deny" disabled={Boolean(busy)} onClick={() => void decide(item.id, 'deny')}>
          <X size={15} /> {busy === 'deny' ? 'Denying…' : 'Deny'}
        </button>
        <button className="approval-btn approve" disabled={Boolean(busy)} onClick={() => void decide(item.id, 'once')}>
          <Check size={15} /> {busy === 'once' ? 'Approving…' : 'Approve'}
        </button>
      </div>
    </div>
  )
}
