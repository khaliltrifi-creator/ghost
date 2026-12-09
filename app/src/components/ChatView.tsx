import { placeSignIns } from '../lib/secure'
import { Activity as ReactActivity, createContext, Fragment, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDown, Check, ChevronLeft, ChevronRight, CircleHelp, Copy, CornerUpLeft, FileText, Forward, History, MailOpen, MessageSquare, MoreHorizontal, Search, SmilePlus, SquarePen, Trash2, TriangleAlert, WifiOff, X } from 'lucide-react'
import { hub, computerWord } from '../lib/hub'
import { HOME_SINCE, loadChat, loadOlderHistory, useGroove, type LiveWorkflowRun } from '../lib/store'
import { profileOf, threadKey, useThreads } from '../lib/threads'
import { placeThreads } from '../lib/threadRows'
import { newThreadWith, ThreadBar, ThreadCard } from './ThreadParts'
import { foldHandOffs } from '../lib/handOffs'
import { openContextMenu, wantsSystemMenu } from '../lib/contextMenu'
import { homeBot, homeGreeting, visitRows } from '../lib/home'
import { DRAFT_SEND, foldRelays, workflowLiveItems, groupSteps, isSilent, messageKey, plain, splitBubbles, splitChoices, splitDraft, type Draft } from '../lib/chat'
import { withoutCiteTokens } from '../lib/citations'
import { baseName, filesInText, shortPaths, withoutFileLines } from '../lib/files'
import { usePhoneLayout } from '../lib/phoneLayout'
import { usePhoneBackDismiss } from '../lib/phoneBack'
import { copyMessage, copyText, nativeMenu } from '../lib/nativeActions'
import { useMessageSwipe } from '../lib/messageSwipe'
import { Dialog } from './NewBotDialog'
import { openFindInChat } from './SearchPalette'
import { AHEAD_SCREENS, initialHidden, onRevealWholeChat, revealWholeChat, rowsForScreens } from '../lib/chatWindow'
import { cardSnippet, splitCards, type RichCard } from '../lib/cards'
import { ProductCarousel, RichCards } from './RichCards'
import { FileGroup, photoSnippet } from './FileCard'
import { Avatar, accentVars } from './Avatar'
import { SecureAsks, SignInCardView, useSignIns } from './SecureAsk'
import { ChatApprovals } from './ApprovalTray'
import { ApprovalCard, BotAvatarById, ComputerCard, MetaLine, SharedLink, standaloneLink, ToolRow } from './Cards'
import { Composer } from './Composer'
import { BotEditApproval } from './BotAbilities'
import { ChatImage, Markdown, MentionText } from './Markdown'
import { RelayPill, RelayView } from './RelayView'
import type { AssistantItem, Bot, IncomingItem, Item, Reaction, ToolItem, UserItem } from '../types'
import { ask } from '../lib/ask'
import { markDeniedSteps } from '../lib/tasks'
import { choiceText } from '../lib/choiceText'

const OWN_STEP_SLACK_S = 0.5

/** A workflow this bot leads, while it runs (KHA-70): its hand-off lines show as they happen, and the bot's work on
 *  its own steps stays out of sight (the run's report brings the result). Gone once the report is in the chat. */
function withWorkflowRuns(items: Item[], runs: LiveWorkflowRun[], profile: string): Item[] {
  const mine = runs.filter((r) => (r.lead || 'default') === profile)
  if (!mine.length) return items
  const hidden = mine.flatMap((r) => Object.values(r.steps).filter((st) => st.bot === profile && st.started)
    .map((st) => [st.started! - 1, (st.finished ?? Infinity) + OWN_STEP_SLACK_S] as const))
  const shown = hidden.length
    ? items.filter((it) => it.kind === 'user' || it.kind === 'meta' || !it.ts || !hidden.some(([a, b]) => it.ts! >= a && it.ts! <= b))
    : items
  const live = mine.filter((r) => !items.some((it) => it.kind === 'meta' && it.workflowRun === r.id)).flatMap((r) => workflowLiveItems(r))
  return live.length ? [...shown, ...live] : shown
}


/** Files dragged over the chat fire dragover many times a second; this long without one means the drag is over. */
const DRAG_HINT_IDLE_MS = 700
const QUICK = ['👍', '❤️', '😂', '🔥', '👀', '✅']
const PHONE_REACTIONS = ['👍', '👎', '❤️', '😂', '🎉', '😮', '🔥', '👀', '🙏', '😢', '💯', '✅']
type MenuEntry = { id: string; label: string; icon: string }
const menuFor = (mine: boolean): MenuEntry[][] => [
  [{ id: 'reply', label: 'Reply', icon: 'arrowshape.turn.up.left' }, { id: 'forward', label: 'Forward', icon: 'arrowshape.turn.up.right' },
    ...(mine ? [] : [{ id: 'unread', label: 'Mark as unread', icon: 'bubble.left' }])],
  [{ id: 'copy', label: 'Copy', icon: 'document.on.document' }, { id: 'select', label: 'Select Text', icon: 'text.cursor' }],
  [{ id: 'delete', label: 'Delete', icon: 'trash' }],
]

/** Delete one message from the chat in every app, after asking. */
function confirmDelete(profile: string, key: string) {
  void ask('Delete this message? It disappears from this chat on all your devices.', { confirm: 'Delete', danger: true })
    .then((yes) => { if (yes) void useGroove.getState().deleteMessage(profile, key) })
}
// New messages fade in briefly; nothing slides or scales (the reference app does not move content around).

/** Long or structured answers read as a document (no bubble), like the reference app; chat lines stay bubbles. */

function Reactions({ list, onToggle }: { list: Reaction[]; onToggle: (emoji: string) => void }) {
  const grouped = useMemo(() => {
    const m = new Map<string, { n: number; mine: boolean }>()
    for (const r of list) {
      const g = m.get(r.emoji) ?? { n: 0, mine: false }
      g.n++
      if (r.actor === 'user') g.mine = true
      m.set(r.emoji, g)
    }
    return [...m.entries()]
  }, [list])
  if (!grouped.length) return null
  return (
    <div className="reactions">
      <AnimatePresence initial={false}>
        {grouped.map(([emoji, g]) => (
          <motion.button key={emoji} className={`reaction${g.mine ? ' mine' : ''}`} onClick={() => onToggle(emoji)} initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12, ease: [0.2, 0, 0, 1] }}>
            <span>{emoji}</span>
            {g.n > 1 && <span className="reaction-n">{g.n}</span>}
          </motion.button>
        ))}
      </AnimatePresence>
    </div>
  )
}

/** Hover actions beside a message. Your own messages have no reaction button. */
function Actions({ mine, onReply, onReact, onForward, onDelete, text }: { mine: boolean; onReply: () => void; onReact: (emoji: string) => void; onForward: () => void; onDelete: () => void; text: string }) {
  const [picker, setPicker] = useState(false)
  const say = useGroove((s) => s.say)
  const closing = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(closing.current), [])
  // Close a moment after the pointer leaves, so a quick path to an emoji never closes the row.
  const leave = () => { window.clearTimeout(closing.current); closing.current = window.setTimeout(() => setPicker(false), 350) }
  const enter = () => window.clearTimeout(closing.current)
  return (
    <div className={`msg-actions${picker ? ' open' : ''}`} onMouseLeave={leave} onMouseEnter={enter}>
      <AnimatePresence>
        {picker && (
          <motion.div className="emoji-row" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.08 }}>
            {QUICK.map((e) => (
              <button key={e} onClick={() => (onReact(e), setPicker(false))}>
                {e}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
      {!mine && <button onClick={() => setPicker(!picker)} aria-label="React">
        <SmilePlus size={15} />
      </button>}
      <button onClick={onReply} aria-label="Reply">
        <CornerUpLeft size={15} />
      </button>
      <button onClick={() => void copyMessage(text).then(() => say('Copied'), () => say('Could not copy this message.'))} aria-label="Copy">
        <Copy size={14} />
      </button>
      <button onClick={onForward} aria-label="Forward">
        <Forward size={15} />
      </button>
      <button onClick={onDelete} aria-label="Delete">
        <Trash2 size={14} />
      </button>
    </div>
  )
}

function Quote({ name, snippet, onJump }: { name: string; snippet: string; onJump: () => void }) {
  return (
    <button className="quote" onClick={onJump} aria-label="Go to the message">
      <CornerUpLeft size={12} />
      <span className="quote-who">{name}</span>
      <span className="quote-snip">{snippet}</span>
    </button>
  )
}

/** A choice's name, and the short line under it when the bot wrote one ("Name — what it means", KHA-77). */
function ChoiceLabel({ option }: { option: string }) {
  const { label, note } = choiceText(option)
  if (!note) return <span className="choice-text">{option}</span>
  return <span className="choice-text with-note"><span>{label}</span><small>{note}</small></span>
}

/** Options a bot offered. Picking one sends it as your reply; the card then shows what you chose. */
function ChoiceCard({ profile, itemId, options }: { profile: string; itemId: string; options: string[] }) {
  const chosen = useGroove((s) => {
    const items = s.chats[profile]?.items ?? []
    const at = items.findIndex((i) => i.id === itemId)
    if (at < 0) return undefined
    const next = items.slice(at + 1).find((i): i is UserItem => i.kind === 'user')
    return next ? next.text.trim() : undefined
  })
  const send = useGroove((s) => s.send)
  return (
    <div className="choice-card" role="group" aria-label="Choose an option">
      {options.map((option, index) => {
        const picked = chosen !== undefined && chosen.toLowerCase() === option.toLowerCase()
        return (
          <button key={option} className={`choice${picked ? ' picked' : ''}`} disabled={chosen !== undefined}
            onClick={() => void send(profile, option)}>
            <span className="choice-n">{index + 1}</span>
            <ChoiceLabel option={option} />
            {picked && <Check size={15} />}
          </button>
        )
      })}
    </div>
  )
}

/** A message the bot prepared for you to send. Send tells the bot to send it as shown; Copy takes the text. */
function DraftCard({ profile, itemId, draft }: { profile: string; itemId: string; draft: Draft }) {
  const sent = useGroove((s) => {
    const items = s.chats[profile]?.items ?? []
    const at = items.findIndex((i) => i.id === itemId)
    return at >= 0 && items.slice(at + 1).some((i) => i.kind === 'user' && i.text.trim() === DRAFT_SEND)
  })
  const send = useGroove((s) => s.send)
  const say = useGroove((s) => s.say)
  const kind = /whatsapp|sms|text|imessage|telegram|message/i.test(draft.via) ? 'Message' : draft.subject || /mail/i.test(draft.via) ? 'Email' : 'Draft'
  return (
    <div className="draft-card">
      <div className="draft-head">
        <span className="draft-kind">{kind} draft{draft.via ? ` · ${draft.via}` : ''}</span>
        {draft.to && <span className="draft-line"><span>To</span>{draft.to}</span>}
        {draft.cc && <span className="draft-line"><span>Cc</span>{draft.cc}</span>}
        {draft.subject && <span className="draft-line"><span>Subject</span><strong>{draft.subject}</strong></span>}
      </div>
      <div className="draft-text selectable">{draft.text}</div>
      <div className="draft-actions">
        <button className="pill-btn sm" onClick={() => void copyText(draft.text).then(() => say('Copied'), () => say('Could not copy'))}>Copy</button>
        <button className="pill-btn sm primary" disabled={sent} onClick={() => void send(profile, DRAFT_SEND)}>{sent ? 'Sent to the bot' : 'Send'}</button>
      </div>
    </div>
  )
}

/** Long-press card: the message's actions on a translucent glass card (web and Home Screen app). */
function MessageCard({ mine, info, onAction, onClose }: { mine: boolean; info?: string; onAction: (id: string) => void; onClose: () => void }) {
  usePhoneBackDismiss(true, onClose)
  return createPortal(
    <motion.div className="glass-scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.14 }}>
      <motion.div className="glass-card message-card" role="menu" aria-label="Message actions"
        initial={{ opacity: 0, scale: 0.92, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96 }}
        transition={{ type: 'spring', stiffness: 420, damping: 32 }}>
        {!mine && <div className="message-reaction-grid">
          {PHONE_REACTIONS.slice(0, 7).map((emoji) => <button key={emoji} onClick={() => onAction(`react:${emoji}`)} aria-label={`React ${emoji}`}>{emoji}</button>)}
        </div>}
        {menuFor(mine).map((group) => <div key={group[0]!.id} className="message-menu-group">
          {group.map((item) => <button key={item.id} role="menuitem" onClick={() => onAction(item.id)}>{item.label}</button>)}
        </div>)}
        {info && <div className="message-model-info">{info}</div>}
      </motion.div>
    </motion.div>,
    document.body,
  )
}

/** "z-ai/glm-4.6" -> "glm-4.6": the real model id, without the maker prefix, for the message info line. */
function prettyModel(id: string): string {
  return id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id
}

/** The real model + thinking line shown when an assistant message is held (hidden until then). */
function messageInfo(item: UserItem | AssistantItem | IncomingItem): string | undefined {
  if (item.kind !== 'assistant' || !item.model) return undefined
  const think = item.thinking && item.thinking !== 'none' && item.thinking !== 'off' ? `${item.thinking} thinking` : 'no thinking'
  return `${prettyModel(item.model)} · ${think}`
}

/** A page a bot made (.page.tsx/.jsx/.json). Only the latest message for each page keeps its card (Owner, 27 Nov 2026:
 *  editing a page used to add a new card each time). Maps page path (lowercased) -> the id of its newest message. */
const isPagePath = (p: string) => /\.page\.(tsx|jsx|json)$/i.test(p)
/** The newest message for each page path. Null outside a chat transcript (the Tasks panel): every page card shows. */
const LatestPages = createContext<Map<string, string> | null>(null)

export const Bubble = memo(function Bubble({ item, bot, animate, chatKey }: {
  item: UserItem | AssistantItem | IncomingItem; bot: Bot; animate: boolean
  /** The chat the bubble is in: a thread's key, so Reply and picked choices stay in that thread (KHA-77). */
  chatKey?: string
}) {
  const profile = bot.profile
  const chat = chatKey ?? profile
  const mine = item.kind === 'user'
  const latestPages = useContext(LatestPages)
  const role = mine ? 'user' : 'assistant'
  const key = useMemo(() => messageKey(role, item.text), [role, item.text])
  const reactions = useGroove((s) => s.reactions[profile]?.[key])
  const react = useGroove((s) => s.react)
  const setReply = useGroove((s) => s.setReply)
  const fromBot = item.kind === 'incoming' ? item.from : undefined
  const sender = useGroove((s) => (fromBot ? s.bots.find((b) => b.profile === fromBot) : undefined))
  const ownName = useGroove((s) => s.userName.trim().split(/\s+/)[0])  // "Owner: ...", as a chat log reads
  const who = mine ? 'You' : fromBot ? (useGroove.getState().bots.find((b) => b.profile === fromBot)?.name ?? fromBot) : bot.name
  const snippet = shortPaths(plain(item.text)).slice(0, 140)
  const onReact = useCallback((emoji: string) => void react(profile, key, emoji, snippet), [react, profile, key, snippet])
  // A long reply shows as several bubbles; Reply quotes the bubble you picked (hovered, held or swiped), not all of them.
  const partAt = useRef<number | null>(null)
  const partsRef = useRef<string[]>([])
  const onReply = useCallback(() => {
    const part = partAt.current !== null ? partsRef.current[partAt.current] : undefined
    setReply(chat, { key, name: who, snippet: part ? shortPaths(plain(part)).slice(0, 140) : snippet })
  }, [setReply, chat, key, who, snippet])
  const replyToPart = (i: number) => { partAt.current = i; onReply() }
  const notePart = (event: React.PointerEvent) => {
    const at = (event.target as HTMLElement).closest<HTMLElement>('[data-part]')?.dataset.part
    partAt.current = at === undefined ? null : Number(at)
  }
  const phone = usePhoneLayout()
  // Files, pictures and drafts are replied to on their own, with the same quote as the iPhone ("📄 report.pdf").
  // The phone layout swipes instead, so there is no button there.
  const replyWith = phone ? undefined : (quote: string) => setReply(chat, { key, name: who, snippet: quote })
  const [card, setCard] = useState(false)
  const [forward, setForward] = useState(false)
  const presenting = useRef(false)
  const handleAction = (action: string) => {
    setCard(false)
    const state = useGroove.getState()
    if (action.startsWith('react:')) onReact(action.slice(6))
    else if (action === 'reply') onReply()
    else if (action === 'forward') setForward(true)
    else if (action === 'delete') confirmDelete(profile, key)
    else if (action === 'unread') {
      state.set({ unread: { ...state.unread, [profile]: true }, newSince: { ...state.newSince, [profile]: item.ts ? item.ts - 0.001 : undefined } })
    } else if (action === 'copy') {
      void copyMessage(item.text).then(() => state.say('Copied'), () => state.say('Could not copy this message.'))
    } else if (action === 'select') {
      const content = row.current?.querySelector('.phone-msg-content')
      if (!content) return
      content.classList.add('select-text')
      const range = document.createRange()
      range.selectNodeContents(content.querySelector('.bubble') ?? content)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      document.addEventListener('pointerdown', (event) => {
        if (!content.contains(event.target as Node)) content.classList.remove('select-text')
      }, { once: true, capture: true })
    }
  }
  const openActions = async () => {
    if (presenting.current) return
    presenting.current = true
    window.getSelection()?.removeAllRanges()
    try {
      const action = await nativeMenu(menuFor(mine), mine ? [] : PHONE_REACTIONS)
      if (action) handleAction(action)
      else if (action === undefined) setCard(true)
    } finally {
      presenting.current = false
    }
  }
  const { row, gestures } = useMessageSwipe(phone, onReply, () => void openActions())
  const stamp = item.ts ? new Date(item.ts * 1000) : undefined
  const streaming = item.kind === 'assistant' && item.streaming
  // A line that only names a file is dropped from the text: the file shows as its card or picture below.
  const { body, options, draft, cards } = useMemo(() => {
    if (mine) return { body: item.text, options: [] as string[], draft: null, cards: [] as RichCard[] }
    const split = splitChoices(withoutCiteTokens(item.text))
    // A ```draft block becomes the draft card; while the reply is still coming it stays in the text.
    const { body: rest, draft: found } = streaming ? { body: split.body, draft: null } : splitDraft(split.body)
    // ```map, ```music and ```product blocks become cards under the message (lib/cards.ts).
    const rich = splitCards(rest)
    return { options: split.options, draft: found, cards: streaming ? [] : rich.cards, body: streaming ? rich.body : withoutFileLines(rich.body) }
  }, [mine, item.text, streaming])
  // A long reply is shown as a few consecutive bubbles (lists, tables and code stay whole), as before 0.1.3.
  const parts = useMemo(() => (mine || !body.trim() ? [] : splitBubbles(body)), [mine, body])
  partsRef.current = parts
  const userLink = mine ? standaloneLink(item.text) : null
  // files a bot wrote and mentioned by path get the same cards the user's own attachments use
  // (a product card's photo path belongs to its card, not to a separate file card)
  const madeFiles = useMemo(() => {
    if (mine || streaming) return []
    // Keep a page's card only in its newest message, so an edited page refreshes in place instead of stacking cards.
    return filesInText(splitCards(item.text).body).filter((p) => !isPagePath(p) || !latestPages || latestPages.get(p.toLowerCase()) === item.id)
  }, [mine, item.text, streaming, latestPages, item.id])
  const jump = (text: string, retried = false): void => {
    // The quote may be any bubble of a long reply, so match the bubbles' own text.
    // Only this chat's messages: the PC keeps a few recent chats drawn (hidden) so switching back is instant.
    const nodes = [...(row.current?.closest('.transcript') ?? document).querySelectorAll<HTMLElement>('.msg[data-snip]')]
    const probe = text.slice(0, 60)
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (nodes[i].dataset.snip!.startsWith(probe) || [...nodes[i].querySelectorAll('.bubble')].some((b) => plain(b.textContent ?? '').startsWith(probe.slice(0, 40)))) {
        nodes[i].scrollIntoView({ block: 'center', behavior: 'smooth' })
        nodes[i].classList.remove('flash')
        void nodes[i].offsetWidth
        nodes[i].classList.add('flash')
        return
      }
    }
    // The quoted message may be older than what is on screen: show the whole chat, then look again.
    if (!retried) {
      revealWholeChat(profile)
      requestAnimationFrame(() => requestAnimationFrame(() => jump(text, true)))
    }
  }
  const animatedAtMount = useRef(animate).current
  const actions = <Actions mine={mine} onReply={onReply} onReact={onReact} onForward={() => setForward(true)} onDelete={() => confirmDelete(profile, key)} text={item.text} />
  return (
    <div ref={row} className={`msg ${item.kind}${animatedAtMount ? ' message-enter' : ''}`}
      data-snip={snippet} data-item={item.id} data-who={mine ? ownName || 'You' : who} {...gestures} onPointerDownCapture={notePart}
      onContextMenu={phone ? gestures.onContextMenu : (e) => !(e.target as Element).closest('a') && !wantsSystemMenu(e.target) && openContextMenu(e, [
        // The Mac and PC right-click menu, like OpenBot's (KHA-74); selected text keeps the system's Copy menu.
        { id: 'reply', label: 'Reply', icon: CornerUpLeft, run: onReply },
        { id: 'copy', label: 'Copy message', icon: Copy, run: () => handleAction('copy') },
        { id: 'forward', label: 'Forward', icon: Forward, run: () => setForward(true) },
        { id: 'react', label: 'React', icon: SmilePlus, submenu: QUICK.map((emoji) => ({ id: emoji, label: emoji, run: () => onReact(emoji) })) },
        ...(mine ? [] : [{ id: 'unread', label: 'Mark as unread', icon: MailOpen, run: () => handleAction('unread') }]),
        { id: 'delete', label: 'Delete', icon: Trash2, danger: true, divider: true, run: () => confirmDelete(profile, key) },
      ])}>
      <span className="message-reply-indicator" aria-hidden="true"><CornerUpLeft size={19} /></span>
      {stamp && <time className="message-time" dateTime={stamp.toISOString()}>
        <span>{stamp.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
        <span>{stamp.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
      </time>}
      <div className="phone-msg-content">
      {item.kind === 'incoming' && (
        <button className="msg-avatar" onClick={() => void useGroove.getState().openBot(item.from)} aria-label={`Open ${who}`}>
          <BotAvatarById profile={item.from} size={22} />
        </button>
      )}
      {/* A teammate's message takes that teammate's colour, so its links read as theirs (same on the phone). */}
      <div className="msg-col" style={sender ? (accentVars(sender) as React.CSSProperties) : undefined}>
        {item.kind === 'incoming' && (
          <span className="msg-from" style={{ color: sender && `light-dark(color-mix(in srgb, ${sender.color} 42%, black), ${sender.color})` }}>
            {who}
          </span>
        )}
        {item.kind === 'user' && item.reply && <Quote name={item.reply.name} snippet={shortPaths(item.reply.snippet)} onJump={() => jump(item.reply!.snippet)} />}
        {item.kind === 'user' && (item.attachments?.length || item.images?.length) ? (
          <div className="msg-files">
            {item.attachments?.length ? <FileGroup files={item.attachments.map((f) => ({ name: f.name, url: hub.media(f.url), mime: f.mime, size: f.size }))} onReply={replyWith} /> : null}
            {!item.attachments?.length && item.images?.map((name) => (
              <span key={name} className="msg-file">
                <FileText size={16} /> {name}
              </span>
            ))}
          </div>
        ) : null}
        {item.kind === 'user' && item.text && (
          <div className="bubble-row">
            {userLink ? <SharedLink key={userLink.href} {...userLink} /> : (
              <div className={`bubble${item.pending ? ' pending' : ''}`}>
                <div className="bubble-text selectable">
                  <MentionText text={item.text} />
                </div>
              </div>
            )}
            {!phone && actions}
          </div>
        )}
        {item.kind === 'user' && item.steered && <div className="steer-note">Added to the answer in progress</div>}
        {item.kind === 'assistant' && item.image && (
          <div className="bubble-row">
            <div className="bubble"><ChatImage src={item.image} alt="Generated image" /></div>
            {replyWith && <button className="msg-action card-reply" onClick={() => replyWith(photoSnippet(1))} aria-label="Reply to this picture">
              <CornerUpLeft size={15} />
            </button>}
          </div>
        )}
        {!mine &&
          parts.map((part, i) => {
            const link = streaming ? null : standaloneLink(part)
            return (
            <motion.div
              key={i}
              className="bubble-row"
              data-part={i}
              initial={animate && i > 0 ? { opacity: 0 } : false}
              animate={{ opacity: 1 }}
              transition={{ delay: i * 0.45, duration: 0.12, ease: 'linear' }}
            >
              {link ? <SharedLink key={link.href} {...link} /> : (
                <div className="bubble"><Markdown text={part} streaming={streaming} /></div>
              )}
              {!phone && (parts.length > 1
                ? <Actions mine={mine} onReply={() => replyToPart(i)} onReact={onReact} onForward={() => setForward(true)} onDelete={() => confirmDelete(profile, key)} text={part} />
                : actions)}
            </motion.div>
            )
          })}
        {cards.map((c, i) => {
          // A reply's products sit together in one sideways row (ChatGPT style), where the first product was.
          if (c.kind === 'product') {
            if (cards.findIndex((x) => x.kind === 'product') !== i) return null
            const products = cards.filter((x): x is Extract<RichCard, { kind: 'product' }> => x.kind === 'product')
            return (
              <div key={i} className="bubble-row rich-card-row product-carousel-row">
                <ProductCarousel cards={products} onReply={phone ? undefined : (p) => setReply(chat, { key, name: who, snippet: cardSnippet([p]) })} />
              </div>
            )
          }
          // Each card is replied to on its own, like a message (Owner, 2026-11-21); replying to one product quoted
          // every card in the reply (Owner, 2026-12-04), so the quote now names only the card you picked.
          return (
            <div key={i} className="bubble-row rich-card-row">
              <RichCards cards={[c]} />
              {!phone && <button className="msg-action card-reply" onClick={() => setReply(chat, { key, name: who, snippet: cardSnippet([c]) })} aria-label="Reply to this card">
                <CornerUpLeft size={15} />
              </button>}
            </div>
          )
        })}
        {draft && (replyWith ? <div className="bubble-row rich-card-row">
          <DraftCard profile={chat} itemId={item.id} draft={draft} />
          <button className="msg-action card-reply" onClick={() => replyWith(`\u270F\uFE0F Draft${draft.to ? ` to ${draft.to}` : ''}: ${draft.text.slice(0, 80)}`)} aria-label="Reply to this draft">
            <CornerUpLeft size={15} />
          </button>
        </div> : <DraftCard profile={chat} itemId={item.id} draft={draft} />)}
        {options.length > 0 && <ChoiceCard profile={chat} itemId={item.id} options={options} />}
        {madeFiles.length > 0 && (
          <div className="msg-files">
            <FileGroup files={madeFiles.map((path) => ({ name: baseName(path), url: hub.localFile(path) }))} onReply={replyWith} />
          </div>
        )}
        {reactions?.length ? <Reactions list={reactions} onToggle={onReact} /> : null}
      </div>
      </div>
      <AnimatePresence>{card && <MessageCard mine={mine} info={messageInfo(item)} onAction={handleAction} onClose={() => setCard(false)} />}</AnimatePresence>
      {forward && createPortal(<Dialog title="Forward to" onClose={() => setForward(false)} sheet={phone}>
        {useGroove.getState().bots.filter((target) => !target.hidden).map((target) =>
          <button key={target.profile} className="card card-row message-forward-row" onClick={() => {
            const state = useGroove.getState()
            const text = `Forwarded from ${who}\n\n${item.text}`
            setForward(false)
            state.set({ drafts: { ...state.drafts, [target.profile]: [state.drafts[target.profile], text].filter(Boolean).join('\n\n') } })
            void state.openBot(target.profile)
            window.dispatchEvent(new CustomEvent('groove:draft', { detail: { profile: target.profile, text: useGroove.getState().drafts[target.profile] } }))
          }}><Avatar bot={target} size={28} rest />{target.name}</button>)}
      </Dialog>, document.body)}
    </div>
  )
})

/** Live activity derived from gateway events, with the bot's own step list when it keeps one. */
export function StatusLine({ text, todos }: { text: string; todos?: { text: string; status: string }[] }) {
  return (
    <div className="status-block" role="status" aria-live="polite">
      <div className="status-line">
        <span className="status-dots" aria-hidden="true"><i /><i /><i /></span>
        <span className="shimmer">{text}</span>
      </div>
      {/* A plan shows only for a real multi-part job, not a one- or two-step task. */}
      {todos && todos.length > 2 && (
        <ol className="live-steps">
          {todos.map((t, i) => (
            <li key={i} className={`live-step ${/complete|done/.test(t.status) ? 'done' : /progress|active/.test(t.status) ? 'active' : /cancel/.test(t.status) ? 'cancelled' : ''}`}>
              <span className="live-step-mark">{/complete|done/.test(t.status) ? <Check size={11} /> : null}</span>
              <span>{t.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** Consecutive tool calls collapse into a steps row (lib/chat groupSteps). */
export function groupItems(items: Item[]): (Item | { kind: 'tools'; id: string; tools: ToolItem[] })[] {
  return groupSteps(foldHandOffs(markDeniedSteps(items)))
}

const scrolling = new WeakMap<HTMLElement, () => void>()

/** Scroll with a short ease-out and let a new touch or wheel input take over. */
function glide(el: HTMLElement, to: number, ms = 205) {
  scrolling.get(el)?.()
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.scrollTop = to
    return
  }
  const from = el.scrollTop
  const start = performance.now()
  let frame = 0
  const stop = () => {
    cancelAnimationFrame(frame)
    el.removeEventListener('pointerdown', stop)
    el.removeEventListener('wheel', stop)
    scrolling.delete(el)
  }
  scrolling.set(el, stop)
  el.addEventListener('pointerdown', stop, { passive: true })
  el.addEventListener('wheel', stop, { passive: true })
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / ms)
    el.scrollTop = from + (to - from) * (1 - Math.pow(1 - t, 3))
    if (t < 1 && el.isConnected) frame = requestAnimationFrame(step)
    else stop()
  }
  frame = requestAnimationFrame(step)
}

/** Phone fast-scroll: a thumb on the right edge that appears while scrolling and can be dragged. */
function Scrubber({ scroller }: { scroller: React.RefObject<HTMLDivElement | null> }) {
  const thumb = useRef<HTMLDivElement>(null)
  const drag = useRef<{ startY: number; startTop: number } | null>(null)
  const span = useRef(0)
  const fade = useRef(0)
  const endDrag = () => {
    drag.current = null
    window.clearTimeout(fade.current)
    fade.current = window.setTimeout(() => thumb.current?.classList.remove('on'), 800)
  }
  useEffect(() => {
    const el = scroller.current
    const control = thumb.current
    if (!el || !control) return
    let frame = 0
    const update = () => {
      frame = 0
      const max = el.scrollHeight - el.clientHeight
      const track = el.clientHeight - 130
      if (max < el.clientHeight * 1.5 || track < 48) {
        control.classList.remove('on')
        return
      }
      const height = Math.min(37, Math.max(24, track * el.clientHeight / el.scrollHeight))
      span.current = track - height
      control.style.height = `${height}px`
      control.style.transform = `translateY(${60 + span.current * (el.scrollTop / max)}px)`
      control.classList.add('on')
      if (!drag.current) endDrag()
    }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update) }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(fade.current)
      el.removeEventListener('scroll', onScroll)
    }
  }, [scroller])
  return (
    <div ref={thumb} className="scrubber"
      onPointerDown={(e) => {
        const el = scroller.current
        if (!el) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { startY: e.clientY, startTop: el.scrollTop }
      }}
      onPointerMove={(e) => {
        const el = scroller.current
        if (!el || !drag.current) return
        const max = el.scrollHeight - el.clientHeight
        el.scrollTop = drag.current.startTop + ((e.clientY - drag.current.startY) / Math.max(1, span.current)) * max
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      aria-hidden="true" />
  )
}

/** Rows drawn in the first frame of a chat that just opened (a screen or two); the rest follow a frame later. */
const QUICK_ROWS = 14

/** One greeting per visit, as on the iPhone: picked when the app opens, kept while it stays open. */
const HOME_PICK = Math.random()

/** Home: the main bot's chat, showing only this visit until "Load old messages" (Owner, 8 Dec 2026). Returns when the
 *  visit started while that is on, else null (the whole chat). */
function useHomeSince(profile: string) {
  // Mac and PC load the whole chat at once (Owner, 9 Dec 2026, KHA-74); the phone keeps the visit cut.
  const phone = usePhoneLayout()
  return useGroove((s) => (phone && !s.homeHistory && homeBot(s.bots)?.profile === profile ? HOME_SINCE : null))
}

/** Home with nothing said yet this visit: the bot's picture and the greeting, as on the iPhone. */
function HomeGreeting({ bot }: { bot: Bot }) {
  const name = useGroove((s) => s.userName)
  const greeting = useMemo(() => homeGreeting(name, new Date(), HOME_PICK), [name])
  return (
    <div className="hello home-hello">
      <span className="home-hello-face"><Avatar bot={bot} size={64} /></span>
      <div className="home-hello-greeting">{greeting}</div>
      <div className="hello-role">{bot.name} is here.</div>
    </div>
  )
}

/** Home's "Load old messages" / "Hide old messages" switch, beside the bot's name at the top of the chat. */
function HomeHistoryButton({ profile }: { profile: string }) {
  const isHome = useGroove((s) => homeBot(s.bots)?.profile === profile)
  const history = useGroove((s) => s.homeHistory)
  const set = useGroove((s) => s.set)
  const phone = usePhoneLayout()
  if (!isHome || !phone) return null
  return (
    <button className="head-pill home-history glass" onClick={() => set({ homeHistory: !history })} aria-pressed={history}
      title={history ? 'Show only this visit' : 'Show the earlier messages'}>
      <History size={15} aria-hidden />
      <span>{history ? 'Hide old messages' : 'Load old messages'}</span>
    </button>
  )
}

function Transcript({ bot, chatKey = bot.profile }: { bot: Bot; chatKey?: string }) {
  // A task thread (lib/threads.ts) shows whole, without Home's visit cut or the bot chat's workflow lines.
  const own = chatKey === bot.profile
  const homeSince = useHomeSince(bot.profile)
  const since = own ? homeSince : null
  const chat = useGroove((s) => s.chats[chatKey])
  const newSince = useGroove((s) => (own ? s.newSince[bot.profile] : undefined))
  const scroller = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const mounted = useRef(false)
  const phone = usePhoneLayout()
  const [away, setAway] = useState(false)
  const workflowRuns = useGroove((s) => s.workflowRuns)
  const items = useMemo(() => (own ? withWorkflowRuns(visitRows(chat?.items ?? [], since), Object.values(workflowRuns), bot.profile) : chat?.items ?? []),
    [chat?.items, since, workflowRuns, bot.profile, own])
  const allSignins = useSignIns(bot.profile)
  const signins = useMemo(() => (since === null ? allSignins : allSignins.filter((card) => card.at >= since * 1000)), [allSignins, since])
  const deleted = useGroove((s) => s.deleted[bot.profile])
  const threads = useThreads((s) => s.byProfile[bot.profile])
  const working = !!chat && chat.status !== 'idle' && chat.status !== 'opening'
  const grouped = useMemo(() => {
    const embeddedImages = new Set<string>()
    const visible = items.slice().reverse().filter((item) => {
      if (deleted && (item.kind === 'user' || item.kind === 'assistant' || item.kind === 'incoming') && !(item.kind === 'assistant' && item.streaming) &&
        deleted[messageKey(item.kind === 'user' ? 'user' : 'assistant', item.text)]) return false
      if (item.kind === 'user') embeddedImages.clear()
      if ((item.kind === 'assistant' || item.kind === 'incoming') && isSilent(item.text)) return false
      if (item.kind !== 'assistant' || item.streaming) return true
      for (const match of item.text.matchAll(/!\[[^\]]*\]\(<?([^\s)>]+)>?\)/g)) {
        embeddedImages.add(match[1]!)
      }
      return !item.image || !embeddedImages.has(item.image)
    })
    const rows = placeSignIns(groupItems(foldRelays(visible.reverse(), working)), own ? signins : [], bot.profile)
    return own ? placeThreads(rows, (threads ?? []).filter((t) => !t.archived)) : rows
  }, [items, deleted, signins, bot.profile, working, own, threads])
  // The newest message that holds each page path; earlier cards for the same page are dropped (C1).
  const latestPages = useMemo(() => {
    const map = new Map<string, string>()
    for (const it of grouped) {
      if (it.kind !== 'assistant' || it.streaming || !it.text) continue
      for (const p of filesInText(splitCards(it.text).body)) if (isPagePath(p)) map.set(p.toLowerCase(), it.id)
    }
    return map
  }, [grouped])
  let firstNew = newSince === undefined ? -1 : grouped.findIndex((item) =>
    ((item.kind === 'assistant' && !item.streaming && (item.text.trim() || item.image)) || item.kind === 'incoming') &&
    item.ts !== undefined && item.ts > newSince,
  )
  while (firstNew > 0) {
    const previous = grouped[firstNew - 1]
    if (previous.kind !== 'meta' || (previous.variant !== 'time' && previous.variant !== 'message-from')) break
    if (previous.ts !== undefined && previous.ts <= newSince!) break
    firstNew--
  }
  // Replies arrive whole (as in the reference): while the bot works, only the status line shows.
  const busy = chat?.status === 'sending' || chat?.status === 'thinking' || chat?.status === 'streaming'
  const showThinking = Boolean(chat?.thinking || busy)

  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current
    if (!el) return
    const to = el.scrollHeight - el.clientHeight
    if (smooth) glide(el, to)
    else el.scrollTop = to
  }, [])

  useLayoutEffect(() => {
    stick.current = true
    toBottom()
    mounted.current = false
    const t = setTimeout(() => (mounted.current = true), 250)
    return () => clearTimeout(t)
  }, [chatKey, toBottom])

  // A chat that finished loading, or that slides into view on a phone, opens at the newest message
  // unless the reader has scrolled up.
  const loaded = Boolean(chat?.loaded)
  const shown = useGroove((s) => s.mobileView === 'chat' && s.active === bot.profile)
  useLayoutEffect(() => {
    if (stick.current) toBottom()
  }, [loaded, shown, toBottom])

  // A long chat opens with its newest few screens; older ones are added as the reader scrolls up (lib/chatWindow).
  // The first drawn row is kept by its id, not its position: an older page from the PC or a refresh adds rows
  // at the top, and a position would then point at another row and move the whole view (undefined: not set
  // yet, null: everything is drawn).
  const [fromId, setFromId] = useState<string | null | undefined>(undefined)
  const fromAt = fromId ? grouped.findIndex((it) => it.id === fromId) : -1
  const start = Math.min(fromId === undefined || (fromId && fromAt < 0) ? initialHidden(grouped.length, firstNew) : fromId === null ? 0 : fromAt, grouped.length)
  const hidden = fromId === undefined ? null : start
  const setHidden = useCallback((n: number) => setFromId(n <= 0 ? null : grouped[n]?.id ?? null), [grouped])
  // A chat opens with only its newest few rows, so switching bots paints at once; the rest of its first screens go
  // in a frame later, above what is on screen (switching between bots' chats lagged on the PC, Owner 8 Dec 2026).
  const [quick, setQuick] = useState(true)
  const windowed = start ? grouped.slice(start) : grouped
  const rendered = quick && windowed.length > QUICK_ROWS ? windowed.slice(-QUICK_ROWS) : windowed
  /** Where rendered[0] sits in grouped. */
  const first = grouped.length - rendered.length
  useEffect(() => {
    if (!quick) return
    let later = 0
    const frame = requestAnimationFrame(() => { later = window.setTimeout(() => setQuick(false), 0) })
    return () => { cancelAnimationFrame(frame); window.clearTimeout(later) }
  }, [quick])
  const anchor = useRef<{ el: Element; top: number } | null>(null)
  const olderOnPC = since === null ? chat?.older ?? 0 : 0
  const fetchingOlder = Boolean(chat?.loadingOlder)
  useLayoutEffect(() => { setFromId(undefined); anchor.current = null }, [chatKey, since])
  // Home's old messages going in or out: open at the newest message again, with a short fade.
  const firstSince = useRef(since)
  useLayoutEffect(() => {
    if (firstSince.current === since) return
    firstSince.current = since
    stick.current = true
    toBottom()
    inner.current?.animate?.([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' })
  }, [since, toBottom])
  useLayoutEffect(() => {
    if (hidden === null && loaded && grouped.length) setHidden(start)
  }, [hidden, loaded, grouped.length, start, setHidden])
  useEffect(() => onRevealWholeChat((profile) => {
    if (profile !== bot.profile) return
    // A search result or a quoted message from before this visit: Home shows the old messages first.
    if (since !== null) useGroove.getState().set({ homeHistory: true })
    setFromId(null)
    void loadOlderHistory(profile, true)
  }), [bot.profile, since])
  // The first row on screen (no wrapper per row: the transcript's CSS styles rows as direct children).
  const holdFirstRow = () => {
    const first = inner.current && [...inner.current.children].find((child) => !child.classList.contains('hello') && !child.classList.contains('older-loader'))
    if (first) anchor.current = { el: first, top: first.getBoundingClientRect().top }
  }
  const loadOlder = useCallback(() => {
    const el = scroller.current
    const body = inner.current
    if (!el || !body || anchor.current || hidden === null || !el.clientHeight || quick) return
    // Only while the reader is up in the chat: on a phone the chat slides in at the top before it moves to the
    // newest message, and that drew (and fetched) the whole chat on every open.
    if (stick.current) return
    if (el.scrollTop > AHEAD_SCREENS * el.clientHeight) return
    if (!start) {
      // Everything loaded is drawn: ask the PC for the page before it.
      if (!olderOnPC || fetchingOlder) return
      holdFirstRow()
      void loadOlderHistory(chatKey)
      return
    }
    holdFirstRow()
    setHidden(Math.max(0, start - rowsForScreens(rendered.length, body.scrollHeight, el.clientHeight)))
  }, [start, hidden, rendered.length, setHidden, olderOnPC, fetchingOlder, chatKey, quick])
  // The rest of the first screens went in above: stay at the newest message in the same frame (no flash of the
  // older rows before the scroll catches up).
  useLayoutEffect(() => { if (!quick && stick.current) toBottom() }, [quick, toBottom])
  // Older rows went in above: keep the row the reader was looking at where it was, then check again
  // (a short chat fills up to a few screens at once).
  useLayoutEffect(() => {
    const el = scroller.current
    const held = anchor.current
    if (fetchingOlder && held) return // the page is still on its way
    anchor.current = null
    if (el && held && !stick.current && held.el.isConnected) {
      const moved = held.el.getBoundingClientRect().top - held.top
      if (Math.abs(moved) > 0.5) el.scrollTop += moved
    }
    loadOlder()
  }, [start, loaded, loadOlder, grouped[0]?.id, fetchingOlder])
  // How many rows the transcript had at the last render: a row at or past it is a new message.
  const seenLength = useRef(0)
  useEffect(() => { seenLength.current = grouped.length })

  useEffect(() => {
    const el = inner.current
    if (!el) return
    let frame = 0
    const ro = new ResizeObserver(() => {
      if (!stick.current || frame) return
      frame = requestAnimationFrame(() => { frame = 0; toBottom() })
    })
    ro.observe(el)
    if (scroller.current) ro.observe(scroller.current)
    return () => { ro.disconnect(); cancelAnimationFrame(frame) }
  }, [toBottom])

  // Replies that arrive while the reader is scrolled up: counted for the "1 new message" pill.
  const [unseen, setUnseen] = useState(0)
  const bubbles = grouped.filter((it) => (it.kind === 'assistant' && !it.streaming && (it.text.trim() || it.image)) || it.kind === 'incoming').length
  const lastBubbles = useRef(bubbles)
  useEffect(() => { setUnseen(0); lastBubbles.current = 0 }, [bot.profile])
  useEffect(() => {
    const grew = bubbles - lastBubbles.current
    lastBubbles.current = bubbles
    if (grew > 0 && lastBubbles.current !== grew && !stick.current) setUnseen((n) => n + grew)
  }, [bubbles])

  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    stick.current = gap < 80
    if (stick.current && unseen) setUnseen(0)
    const far = gap > 400
    if (far !== away) setAway(far)
    // While an older page loads the reader can keep scrolling: hold the row where it is now.
    if (fetchingOlder && anchor.current) holdFirstRow()
    loadOlder()
  }

  // Only messages that arrive now animate in. Older rows added above while scrolling up were mounting with the
  // entrance animation and flickered (Owner, 2026-11-21).
  const renderItem = (it: (typeof grouped)[number], at: number) => {
    const animate = mounted.current && at >= seenLength.current
    switch (it.kind) {
      case 'user':
      case 'assistant':
      case 'incoming':
        return it.kind === 'assistant' && ((!it.text.trim() && !it.image) || it.streaming) ? null : <Bubble item={it} bot={bot} animate={animate} chatKey={chatKey} />
      case 'meta':
        return <MetaLine item={it} />
      case 'signin':
        return <SignInCardView card={it.card} />
      case 'thread':
        return <ThreadCard bot={bot} thread={it.thread} />
      case 'tools':
        return <ToolRow tools={it.tools} />
      case 'computer':
        return <ComputerCard item={it} />
      case 'approval':
        return <ApprovalCard item={it} profile={chatKey} />
      case 'error':
        return (
          <div className="error-line">
            <TriangleAlert size={14} />
            <span className="selectable">{it.text}</span>
          </div>
        )
      default:
        return null
    }
  }

  return (
    <div className="transcript-wrap">
      <div className="transcript scroll" ref={scroller} onScroll={onScroll}>
        <div className="transcript-inner" ref={inner}>
          {since !== null && !grouped.length && <HomeGreeting bot={bot} />}
          {since === null && chat?.loaded && !items.length && (
            <div className="hello">
              <Avatar bot={bot} size={64} />
              <div className="hello-name">{bot.name}</div>
              <div className="hello-role">{bot.description || bot.role}</div>
            </div>
          )}
          {/* A small loader in a fixed-height slot while older messages come in (no jumping scrollbar). */}
          {(start > 0 || olderOnPC > 0 || fetchingOlder) && (
            <div className="older-loader" aria-hidden={!fetchingOlder}>{fetchingOlder && <span className="spinner sm" role="status" aria-label="Loading older messages" />}</div>
          )}
          <LatestPages.Provider value={latestPages}>
          {rendered.map((it, index) => (
            <Fragment key={it.id}>
              {index + first === firstNew && <div className="new-divider" role="separator" aria-label="New messages">New</div>}
              {renderItem(it, index + first)}
            </Fragment>
          ))}
          </LatestPages.Provider>
          {showThinking && <StatusLine text={chat?.activity ?? 'Thinking'} todos={chat?.todos} />}
          <SecureAsks profile={bot.profile} />
          <ChatApprovals profile={bot.profile} />
        </div>
      </div>
      {phone && <Scrubber scroller={scroller} />}
      <AnimatePresence>
        {unseen > 0 && (
          <motion.div key="new-pill" className="new-pill" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.16 }}>
            <button className="new-pill-go" onClick={() => { stick.current = true; setUnseen(0); toBottom(true) }}>
              <ArrowDown size={14} strokeWidth={2.4} />
              <span>{unseen} new {unseen === 1 ? 'message' : 'messages'}</span>
            </button>
            <button className="new-pill-x" onClick={() => setUnseen(0)} aria-label="Dismiss"><X size={13} strokeWidth={2.4} /></button>
          </motion.div>
        )}
        {away && !unseen && (
          <motion.button className="to-bottom glass" onClick={() => ((stick.current = true), toBottom(true))} aria-label="Jump to latest" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }} transition={{ duration: 0.14 }}>
            <ArrowDown size={16} />
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  )
}

/** Chats kept drawn (hidden) on the PC after you leave them, so going back to one is instant. */
const KEPT_CHATS = 4

/**
 * The open chat's transcript, plus the last few chats you had open, kept drawn but hidden (React's Activity), so
 * switching back and forth between bots shows them at once instead of drawing them again. Slots keep their place
 * (a page card's frame would reload if moved); a new chat takes the slot used longest ago. Phones keep one.
 */
type Slot = { key: string; used: number }

function ChatStack({ bot, chatKey, opening }: { bot: Bot; chatKey: string; opening: boolean }) {
  const phone = usePhoneLayout()
  const bots = useGroove((s) => s.bots)
  const keep = phone ? 1 : KEPT_CHATS
  // Slots hold chat keys: a bot's chat, or one of its task threads (lib/threads.ts).
  const [slots, setSlots] = useState<Slot[]>(() => [{ key: chatKey, used: Date.now() }])
  const current = slots.find((slot) => slot.key === chatKey)
  if (!current || slots.length > keep) {
    // Set while rendering (React redraws at once, before showing anything): the open chat always has a slot.
    const others = slots.filter((slot) => slot.key !== chatKey).sort((a, b) => b.used - a.used).slice(0, keep - 1)
    const kept = slots.filter((slot) => others.includes(slot))
    const free = slots.findIndex((slot) => !kept.includes(slot))
    const next = slots.map((slot) => (kept.includes(slot) ? slot : null))
    const mine = { key: chatKey, used: Date.now() }
    if (free >= 0) next[free] = mine
    else next.push(mine)
    setSlots(next.filter((slot): slot is Slot => slot !== null))
  } else if (current.used < (slots.reduce((a, slot) => Math.max(a, slot.used), 0))) {
    setSlots(slots.map((slot) => (slot === current ? { ...slot, used: Date.now() } : slot)))
  }
  return (
    <>
      {slots.map(({ key }) => {
        const shown = key === chatKey
        const owner = shown ? bot : bots.find((b) => b.profile === profileOf(key))
        if (!owner) return null
        return (
          <ReactActivity key={key} mode={shown ? 'visible' : 'hidden'}>
            {shown && opening ? <div className="chat-loading"><span className="spinner" /></div> : <Transcript bot={owner} chatKey={key} />}
          </ReactActivity>
        )
      })}
    </>
  )
}

export function ChatView({ covered = false }: { covered?: boolean }) {
  const active = useGroove((s) => s.active)
  const bot = useGroove((s) => s.bots.find((b) => b.profile === active))
  // The open tab: one of the bot's task threads, or its own chat.
  const tab = useGroove((s) => s.chatTab[active])
  const tabThread = useThreads((s) => (tab ? s.byProfile[active]?.find((t) => threadKey(active, t.id) === tab) : undefined))
  const chatKey = tab && tabThread ? tab : active
  useEffect(() => { if (chatKey !== active) void loadChat(chatKey) }, [chatKey, active])
  const banner = useGroove((s) => s.chats[chatKey]?.banner)
  const closed = useGroove((s) => s.conn === 'closed')
  // A reconnect that takes under 4 s (a wake from sleep, a hub restart, a network blip) is not worth a banner.
  const [offline, setOffline] = useState(false)
  useEffect(() => {
    if (!closed) { setOffline(false); return }
    const timer = window.setTimeout(() => setOffline(true), 4000)
    return () => window.clearTimeout(timer)
  }, [closed])
  const notice = offline ? { kind: 'offline', text: `Reconnecting to your ${computerWord()}…` } : banner
  const opening = useGroove((s) => s.chats[chatKey]?.status === 'opening' && !s.chats[chatKey]?.items.length)
  const panelOpen = useGroove((s) => s.panelOpen)
  const set = useGroove((s) => s.set)
  const [drag, setDrag] = useState(false)
  // The "Drop files" hint goes away by itself once files stop being dragged over the chat: a drag that ends in
  // another window (the Mac's Ask box) or outside the app never sends this one its dragleave.
  const dragTimer = useRef(0)
  const dragging = useCallback(() => {
    setDrag(true)
    window.clearTimeout(dragTimer.current)
    dragTimer.current = window.setTimeout(() => setDrag(false), DRAG_HINT_IDLE_MS)
  }, [])
  useEffect(() => () => window.clearTimeout(dragTimer.current), [])
  const [menu, setMenu] = useState(false)
  const menuBusy = useRef(false)
  usePhoneBackDismiss(menu, () => setMenu(false))
  const phone = usePhoneLayout()
  const relay = useGroove((s) => s.relay)

  if (!bot) return <main className="chat empty" />
  const relayOpen = relay && relay.a === active ? relay : undefined
  const profileActions = async () => {
    if (menuBusy.current) return
    menuBusy.current = true
    const action = await nativeMenu([[
      { id: 'profile', label: 'View Profile', icon: 'person.crop.circle' },
      { id: 'find', label: 'Find in Chat', icon: 'magnifyingglass' },
      ...(!relayOpen ? [{ id: 'thread', label: 'New thread', icon: 'bubble.left.and.bubble.right' }] : []),
      ...(!opening && !relayOpen ? [{ id: 'new', label: 'Start a new chat', icon: 'square.and.pencil' }] : []),
    ]], [], true)
    menuBusy.current = false
    if (useGroove.getState().active !== active) return
    if (action === undefined) setMenu(true)
    if (action === 'profile') set({ panelOpen: true, phoneDetail: 'home' })
    if (action === 'find') openFindInChat(active)
    if (action === 'new') set({ resetPending: active })
    if (action === 'thread') void newThreadWith(active)
  }

  return (
    <main
      className={`chat${drag ? ' dropping' : ''}`}
      inert={covered}
      style={accentVars(bot) as React.CSSProperties}
      onDragOver={(e) => {
        if (relayOpen || opening || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        dragging()
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDrag(false)
      }}
      onDrop={(e) => {
        setDrag(false)
        if (relayOpen || opening || !e.dataTransfer.files.length) return
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('groove:drop-files', { detail: { profile: bot.profile, files: Array.from(e.dataTransfer.files) } }))
      }}
    >
      <header className="chat-head drag" data-tauri-drag-region>
        <button className="icon-btn ghost back glass no-drag" onClick={() => { setMenu(false); set({ mobileView: 'list' }) }} aria-label="Back to bots">
          <ChevronLeft size={20} />
        </button>
        <div className="head-center no-drag">
          {relayOpen ? (
            <RelayPill pair={relayOpen} onClose={() => set({ relay: undefined })} />
          ) : (
            <button className="head-pill bot-title glass" onClick={() => set({ panelOpen: !panelOpen, phoneDetail: 'home' })} aria-expanded={panelOpen} aria-label={panelOpen ? 'Hide details' : 'Show details'}>
              <Avatar bot={bot} size={22} rest />
              <span className="bot-title-name">{bot.name}</span>
              {!phone && <ChevronRight className="bot-title-chevron" size={15} aria-hidden />}
            </button>
          )}
          {!relayOpen && <HomeHistoryButton profile={bot.profile} />}
        </div>
        <div className="head-right no-drag" onKeyDown={(event) => event.key === 'Escape' && setMenu(false)}>
          {phone && (
            <>
              <button className="icon-btn phone-chat-actions glass" aria-label="Chat actions" aria-expanded={menu} onClick={() => menu ? setMenu(false) : void profileActions()}>
                <MoreHorizontal size={20} />
              </button>
              <AnimatePresence>{menu && <>
                <button className="menu-scrim" onClick={() => setMenu(false)} tabIndex={-1} aria-label="Close chat actions" />
                <motion.div className="menu phone-chat-menu glass-card" initial={{ opacity: 0, scale: 0.92 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}>
                  <button className="menu-item" onClick={() => { setMenu(false); set({ panelOpen: true, phoneDetail: 'home' }) }}><CircleHelp size={17} /> View Profile</button>
                  <button className="menu-item" onClick={() => { setMenu(false); openFindInChat(active) }}><Search size={17} /> Find in Chat</button>
                  <button className="menu-item" disabled={!!relayOpen} onClick={() => { setMenu(false); void newThreadWith(active) }}><MessageSquare size={17} /> New thread</button>
                  <button className="menu-item" disabled={opening || !!relayOpen} onClick={() => { setMenu(false); set({ resetPending: bot.profile }) }}><SquarePen size={17} /> Start a new chat</button>
                </motion.div>
              </>}</AnimatePresence>
            </>
          )}
        </div>
      </header>

      {relayOpen && <RelayView pair={relayOpen} onClose={() => set({ relay: undefined })} />}
      {!relayOpen && tabThread && <ThreadBar bot={bot} thread={tabThread} />}
      <div className="chat-body" hidden={!!relayOpen}>
          <ChatStack bot={bot} chatKey={chatKey} opening={opening} />
          <Fragment key={chatKey}>
          <AnimatePresence>
            {notice && (
              <motion.div className={`banner ${notice.kind}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.1 }}>
                {notice.kind === 'offline' ? <WifiOff size={14} /> : <TriangleAlert size={14} />}
                <span className="selectable">{notice.text}</span>
              </motion.div>
            )}
          </AnimatePresence>
          <BotEditApproval />
          <Composer bot={bot} chatKey={chatKey} />
          </Fragment>
      </div>
      {drag && <div className="drop-hint"><span>Drop files to add to chat</span></div>}
    </main>
  )
}
