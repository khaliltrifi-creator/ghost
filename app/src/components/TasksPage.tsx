/** The Tasks page (KHA-71). Owner, 9 Dec 2026: it must look and behave like OpenBot's Threads page (rebuilt here,
 *  not copied). A start box with a bot picker; under it the tasks in thin rows grouped Needs you / Working /
 *  Waiting / Archived; a click opens the task in a panel on the right (components/TaskThread). A task started here
 *  waits a few seconds so Undo can take it back. The data is the bots' own chats (lib/tasks.ts). */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Archive, ArchiveRestore, ArrowUp, Check, ChevronDown, ChevronLeft, MessageSquare, Mic, PanelRight, Search, Square, X } from 'lucide-react'
import { loadChat, useGroove } from '../lib/store'
import { hub } from '../lib/hub'
import { useVoiceRecording } from '../lib/voiceRecording'
import { threadKey, useThreads } from '../lib/threads'
import { useApprovals } from '../lib/approvalsLive'
import { useTaskArchive } from '../lib/taskArchive'
import { useTaskHold, type HeldTask } from '../lib/taskHold'
import { groupTasks, needsYouCount, SECTION_LABEL, taskOf, taskStatusText, taskTitle, threadTaskOf, type BotTask } from '../lib/tasks'
import { Avatar } from './Avatar'
import { TaskIcon } from './TaskIcon'
import { openTaskInChat, TaskThread } from './TaskThread'
import { openContextMenu } from '../lib/contextMenu'
import { usePhoneLayout } from '../lib/phoneLayout'
import type { Bot } from '../types'
import '../styles/tasks.css'

const BUSY = new Set(['sending', 'thinking', 'streaming', 'stopping'])

/** Every visible bot's tasks: the latest request in its chat, and each of its task threads (lib/threads.ts).
 *  Recomputed only when chats, bots, threads or hub approvals change. */
export function useTasks(): BotTask[] {
  const bots = useGroove((s) => s.bots)
  const chats = useGroove((s) => s.chats)
  const approvals = useApprovals((s) => s.list)
  const threads = useThreads((s) => s.byProfile)
  // Thread chats load in the background, so their state and questions show here and on the badge.
  useEffect(() => {
    for (const b of bots) for (const t of threads[b.profile] ?? []) {
      const key = threadKey(b.profile, t.id)
      if (!t.archived && !useGroove.getState().chats[key]) void loadChat(key)
    }
  }, [bots, threads])
  return useMemo(() => bots.filter((b) => !b.hidden).flatMap((b) => {
    const waiting = approvals.filter((a) => a.profile === b.profile).length
    const own = threads[b.profile] ?? []
    // A hub approval ("send this email?") belongs to the thread that is working, else to the bot's chat.
    const busy = [...own].reverse().find((t) => BUSY.has(chats[threadKey(b.profile, t.id)]?.status ?? 'idle'))
    const list = own.map((t) => threadTaskOf({ key: threadKey(b.profile, t.id), title: t.title, created: t.created },
      chats[threadKey(b.profile, t.id)], busy?.id === t.id ? waiting : 0))
    const main = taskOf(chats[b.profile], busy ? 0 : waiting)
    return main ? [main, ...list] : list
  }), [bots, chats, approvals, threads])
}

/** Archived tasks: threads carry it on the hub (every device); tasks from a bot's chat on this device. */
export function useArchived(): ReadonlySet<string> {
  const local = useTaskArchive((s) => s.keys)
  const threads = useThreads((s) => s.byProfile)
  return useMemo(() => {
    const all = new Set(local)
    for (const [profile, rows] of Object.entries(threads)) for (const t of rows) if (t.archived) all.add(threadKey(profile, t.id))
    return all
  }, [local, threads])
}

/** The number on the Tasks button: what waits for Owner to approve or answer. */
export function useNeedsYou(): number {
  return needsYouCount(useTasks())
}

/** A held task shown under Waiting until it goes to the bot. */
function heldAsTask(h: HeldTask): BotTask {
  return { profile: h.profile, chatKey: h.profile, key: h.id, state: 'waiting', request: h.text, from: '', answer: '', ts: h.at / 1000, turn: [], asks: [], pending: 0, questions: [] }
}

function BotPicker({ bots, value, onChange }: { bots: Bot[]; value: string; onChange: (profile: string) => void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const wrap = useRef<HTMLDivElement>(null)
  const bot = bots.find((b) => b.profile === value)
  useEffect(() => {
    if (!open) return
    const away = (event: MouseEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false) }
    const esc = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false) } }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc, true)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc, true) }
  }, [open])
  const shown = bots.filter((b) => b.name.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <div className="task-picker" ref={wrap}>
      <button type="button" className="task-picker-btn" onClick={() => { setOpen(!open); setQuery('') }} aria-haspopup="listbox" aria-expanded={open}
        aria-label={`Start the thread with ${bot?.name ?? 'a bot'}`}>
        {bot && <Avatar bot={bot} size={16} rest />}
        <span>{bot?.name ?? 'Pick a bot'}</span>
        <ChevronDown size={13} style={{ transform: open ? 'rotate(180deg)' : undefined }} />
      </button>
      {open && (
        <div className="task-picker-pop" role="listbox" aria-label="Bots">
          <label className="task-picker-search">
            <Search size={13} />
            <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search bots"
              onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) { onChange(shown[0].profile); setOpen(false) } }} />
          </label>
          {shown.map((b) => (
            <button type="button" key={b.profile} role="option" aria-selected={b.profile === value} className="task-picker-item"
              onClick={() => { onChange(b.profile); setOpen(false) }}>
              <Avatar bot={b} size={16} rest />
              <span>{b.name}</span>
              {b.profile === value && <Check size={14} />}
            </button>
          ))}
          {!shown.length && <div className="task-picker-none">No bot by that name</div>}
        </div>
      )}
    </div>
  )
}

function StartBox({ bots, profile, setProfile }: { bots: Bot[]; profile: string; setProfile: (p: string) => void }) {
  const start = useTaskHold((s) => s.start)
  const say = useGroove((s) => s.say)
  const [text, setText] = useState('')
  // The mic writes what Owner says into the box (Owner, 9 Dec 2026); it is sent with the arrow, like typed text.
  const voice = useVoiceRecording(profile, async (blob) => {
    const { text: spoken } = await hub.transcribe(blob)
    if (!spoken) { say('I did not catch any speech.'); return }
    setText((now) => (now.trim() ? `${now.trimEnd()} ${spoken}` : spoken))
  }, (message) => say(`Dictation: ${message}`))
  const listening = voice.status === 'recording' || voice.status === 'starting'
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const value = text.trim()
    if (!value || !profile) return
    start(profile, value)
    setText('')
  }
  return (
    <form className="task-start" onSubmit={submit}>
      <BotPicker bots={bots} value={profile} onChange={setProfile} />
      <textarea rows={1} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={listening ? 'Listening…' : voice.status === 'transcribing' ? 'Writing down what you said…' : 'Start a new thread'}
        aria-label="What do you want to get done?"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) submit(e)
          else if (e.key === 'Escape' && listening) void voice.finish('cancel')
        }} />
      <button type="button" className={`task-mic${listening ? ' on' : ''}`} disabled={!profile || voice.status === 'transcribing'}
        onClick={() => void (listening ? voice.finish('stop') : voice.start())}
        aria-label={listening ? 'Stop and write it down' : 'Speak the message'} title={listening ? 'Stop (Esc throws it away)' : 'Speak the message'}>
        {voice.status === 'transcribing' || voice.status === 'starting' ? <span className="spinner sm" />
          : listening ? <Square size={12} fill="currentColor" /> : <Mic size={16} />}
      </button>
      <button type="submit" className="task-send" disabled={!text.trim() || !profile} aria-label="Start thread"><ArrowUp size={16} /></button>
    </form>
  )
}

/** "Dana took “…”" with Undo (while it still waits to go), Open and a close button. */
function TookStrip({ bots, onOpen }: { bots: Bot[]; onOpen: (chatKey: string) => void }) {
  const last = useTaskHold((s) => s.last)
  const held = useTaskHold((s) => s.held)
  const undo = useTaskHold((s) => s.undo)
  const dismiss = useTaskHold((s) => s.dismiss)
  if (!last) return null
  const bot = bots.find((b) => b.profile === last.profile)
  const canUndo = held.some((h) => h.id === last.id)
  return (
    <div className="task-took" role="status">
      {bot && <Avatar bot={bot} size={16} rest />}
      <span className="task-took-who">{bot?.name ?? last.profile}</span>
      <span className="task-took-what">{last.error ? `couldn't start “${taskTitle({ request: last.text, answer: '' }, 40)}”: ${last.error}`
        : `took “${taskTitle({ request: last.text, answer: '' }, 60)}”`}</span>
      {canUndo && <button type="button" onClick={() => undo(last.id)}>Undo</button>}
      {last.chatKey && <button type="button" onClick={() => onOpen(last.chatKey!)}>Open</button>}
      <button type="button" className="task-took-x" onClick={dismiss} aria-label="Dismiss"><X size={14} /></button>
    </div>
  )
}

function TaskRow({ task, bot, open, archived, onOpen, onArchive }: {
  task: BotTask; bot?: Bot; open: boolean; archived: boolean; onOpen: () => void; onArchive: () => void
}) {
  const blue = !archived && (task.state === 'answered' || task.state === 'approval' || task.state === 'question')
  const phone = usePhoneLayout()
  const held = task.key.startsWith('held-')
  // Right-click on the Mac and PC (KHA-74): open it, open it in the bot's chat, archive it.
  const menu = (e: React.MouseEvent) => {
    if (phone || held) return
    openContextMenu(e, [
      { id: 'open', label: 'Open', icon: PanelRight, run: onOpen },
      { id: 'chat', label: 'Open in chat', icon: MessageSquare, run: () => openTaskInChat(task) },
      { id: 'archive', label: archived ? 'Unarchive' : 'Archive', icon: archived ? ArchiveRestore : Archive, divider: true, run: onArchive },
    ])
  }
  return (
    <button className={`task-row${open ? ' open' : ''}`} onClick={onOpen} onContextMenu={menu} aria-current={open ? 'true' : undefined}>
      <TaskIcon state={task.state} />
      <span className="task-row-title">{taskTitle(task)}</span>
      <span className={`task-row-status${blue ? ' blue' : ''} state-${task.state}`}>{taskStatusText(task)}</span>
      {bot ? <Avatar bot={bot} size={18} rest /> : <span className="task-avatar-missing" />}
    </button>
  )
}

export function TasksPage() {
  const allBots = useGroove((s) => s.bots)
  const bots = useMemo(() => allBots.filter((b) => !b.hidden), [allBots])
  const tasks = useTasks()
  const held = useTaskHold((s) => s.held)
  const archived = useArchived()
  const toggleLocal = useTaskArchive((s) => s.toggle)
  const updateThread = useThreads((s) => s.update)
  const say = useGroove((s) => s.say)
  const [openKey, setOpenKey] = useState<string>()
  const [profile, setProfile] = useState('')
  useEffect(() => { if (!profile && bots[0]) setProfile(bots[0].profile) }, [profile, bots])
  const groups = groupTasks([...tasks, ...held.map(heldAsTask)], archived)
  const current = openKey ? tasks.find((t) => t.chatKey === openKey) : undefined
  const toggleArchive = (task: BotTask) => {
    if (task.chatKey === task.profile) return toggleLocal(task.key)
    const id = task.chatKey.slice(task.profile.length + 1)
    updateThread(task.profile, id, { archived: !archived.has(task.key) }).catch((e: Error) => say(`Not archived: ${e.message}`))
  }
  const currentBot = current && bots.find((b) => b.profile === current.profile)
  useEffect(() => {
    if (!current) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) setOpenKey(undefined) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [current])
  const empty = !groups.length
  const set = useGroove((s) => s.set)
  return (
    <div className={`tasks-page${current ? ' with-panel' : ''}`}>
      <div className="tasks-main scroll">
        {/* The phone has no side column: a back button to the bots. */}
        <header className="tasks-phone-head">
          <button className="icon-btn" onClick={() => set({ page: 'chat', mobileView: 'list' })} aria-label="Back to bots"><ChevronLeft size={20} /></button>
          <h2>Threads</h2>
        </header>
        <div className={`tasks-col${empty ? ' empty' : ''}`}>
          {empty && <h1 className="tasks-hello">What do you want to get done?</h1>}
          <StartBox bots={bots} profile={profile} setProfile={setProfile} />
          <TookStrip bots={bots} onOpen={setOpenKey} />
          {groups.map((g) => (
            <section key={g.section} className="tasks-group" aria-label={SECTION_LABEL[g.section]}>
              <h3 className="tasks-group-title">{SECTION_LABEL[g.section]} <span>{g.tasks.length}</span></h3>
              {g.tasks.map((t) => (
                <TaskRow key={t.key} task={t} bot={bots.find((b) => b.profile === t.profile)}
                  open={t.chatKey === current?.chatKey && !t.key.startsWith('held-')} archived={g.section === 'archived'}
                  onOpen={() => { if (!t.key.startsWith('held-')) { setOpenKey(t.chatKey); void loadChat(t.chatKey) } }}
                  onArchive={() => toggleArchive(t)} />
              ))}
            </section>
          ))}
        </div>
      </div>
      {current && currentBot && (
        <TaskThread key={current.chatKey} task={current} bot={currentBot} archived={archived.has(current.key)}
          onArchive={() => toggleArchive(current)} onClose={() => setOpenKey(undefined)} />
      )}
    </div>
  )
}
