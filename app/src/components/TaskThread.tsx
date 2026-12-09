/**
 * The open task on the Tasks page (KHA-71), as OpenBot's thread panel: a header with the task's state and title,
 * Archive, Open in chat and Close; the task as a chat (your request in the bot's colour, the steps line, the
 * answer); the "needs you" card; and a message box for this task. Built from the chat's own pieces.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { Archive, ArchiveRestore, ArrowUp, MessageSquare, RotateCcw, Square, TriangleAlert, X } from 'lucide-react'
import { useGroove } from '../lib/store'
import { foldRelays, isSilent } from '../lib/chat'
import { accentVars } from './Avatar'
import { ApprovalCard, ComputerCard, MetaLine, ToolRow } from './Cards'
import { Bubble, groupItems, StatusLine } from './ChatView'
import { QuestionsCard } from './QuestionsCard'
import { NeedsYouCard } from './NeedsYouCard'
import { TaskIcon } from './TaskIcon'
import { taskTitle, type BotTask } from '../lib/tasks'
import type { Bot } from '../types'

function dayLine(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const today = new Date()
  if (d.toDateString() === today.toDateString()) return `Today ${time}`
  const yesterday = new Date(today.getTime() - 86_400_000)
  if (d.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`
}

function Transcript({ task, bot }: { task: BotTask; bot: Bot }) {
  const chat = useGroove((s) => s.chats[task.chatKey])
  const send = useGroove((s) => s.send)
  const scroller = useRef<HTMLDivElement>(null)
  // Waiting permissions and questions are in the "needs you" card below, not in the chat.
  const working = task.state === 'working' || task.state === 'waiting'
  // As in the bot's chat: a teammate's answer is a "Message from" line, the asking bot tells Owner (KHA-76).
  const rows = useMemo(() => groupItems(foldRelays(task.turn.filter((i) => !(i.kind === 'approval' && i.status === 'open') &&
    !((i.kind === 'assistant' || i.kind === 'incoming') && isSilent(i.text))), working)), [task.turn, working])
  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [rows.length, working, task.key])
  return (
    <div className="task-thread scroll" ref={scroller}>
      <div className="transcript-inner task-thread-inner">
        {task.ts && <div className="task-day">{dayLine(task.ts)}</div>}
        {rows.map((it, index) => {
          let row: React.ReactNode = null
          switch (it.kind) {
            case 'user':
            case 'incoming':
              row = <Bubble item={it} bot={bot} animate={false} chatKey={task.chatKey} />
              break
            case 'assistant':
              row = (!it.text.trim() && !it.image) || it.streaming ? null : <Bubble item={it} bot={bot} animate={false} chatKey={task.chatKey} />
              break
            case 'meta': row = <MetaLine item={it} from={task.profile} />; break
            case 'tools': row = <ToolRow tools={it.tools} />; break
            case 'computer': row = <ComputerCard item={it} />; break
            case 'approval': row = <ApprovalCard item={it} profile={task.chatKey} />; break
            case 'error':
              row = (
                <div className="error-line">
                  <TriangleAlert size={14} />
                  <span className="selectable">{it.text}</span>
                  {task.state === 'failed' && index === rows.length - 1 && task.request && (
                    <button type="button" className="task-retry" onClick={() => void send(task.chatKey, task.request)}>
                      <RotateCcw size={13} /> Retry
                    </button>
                  )}
                </div>
              )
              break
          }
          return <Fragment key={it.id}>{row}</Fragment>
        })}
        {working && <StatusLine text={task.state === 'waiting' ? 'Waiting' : chat?.activity ?? 'Thinking'} todos={chat?.todos} />}
      </div>
    </div>
  )
}

function ThreadComposer({ task, name, focusKey }: { task: BotTask; name: string; focusKey: number }) {
  const send = useGroove((s) => s.send)
  const answer = useGroove((s) => s.answer)
  const stop = useGroove((s) => s.stop)
  // Reply on a message of this thread quotes it here, and goes with the next message (KHA-77).
  const reply = useGroove((s) => s.replyTo[task.chatKey])
  const setReply = useGroove((s) => s.setReply)
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (focusKey) box.current?.focus() }, [focusKey])
  // An open question takes the typed text as its answer ("Something else" or no answers to pick).
  const ask = task.asks.find((a) => a.ask === 'clarify')
  const working = task.state === 'working' || task.state === 'waiting'
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const value = text.trim()
    if (!value) return
    if (ask) void answer(task.chatKey, ask.id, value)
    else void send(task.chatKey, value)
    setText('')
  }
  return (
    <form className="task-reply" onSubmit={submit}>
      {reply && (
        <div className="task-reply-quote">
          <span>{reply.snippet}</span>
          <button type="button" onClick={() => setReply(task.chatKey, undefined)} aria-label={`Cancel reply to ${reply.name}`}><X size={13} /></button>
        </div>
      )}
      <textarea ref={box} value={text} rows={1} placeholder={ask ? 'Type your answer' : `Message ${name} in this thread`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) submit(e) }} />
      {working && !text.trim()
        ? <button className="task-send" type="button" onClick={() => void stop(task.chatKey)} aria-label="Stop"><Square size={11} fill="currentColor" /></button>
        : <button className="task-send" type="submit" disabled={!text.trim()} aria-label="Send"><ArrowUp size={16} /></button>}
    </form>
  )
}

/** Opens the bot's chat with this task's thread open in it (the bot's own chat for a task that started there). */
export function openTaskInChat(task: Pick<BotTask, 'profile' | 'chatKey'>) {
  const state = useGroove.getState()
  state.set({ page: 'chat', mobileView: 'chat', chatTab: { ...state.chatTab, [task.profile]: task.chatKey } })
  void state.openBot(task.profile)
}

export function TaskThread({ task, bot, archived, onArchive, onClose }: {
  task: BotTask; bot: Bot; archived: boolean; onArchive: () => void; onClose: () => void
}) {
  const [focusKey, setFocusKey] = useState(0)
  // The step a permission waits on: the command of the tool call still running.
  const running = [...task.turn].reverse().find((i) => i.kind === 'tool' && i.status === 'running')
  const step = running?.kind === 'tool' ? String(running.args?.command ?? running.args?.path ?? running.label ?? '') || undefined : undefined
  const openInChat = () => openTaskInChat(task)
  return (
    <section className="task-panel" aria-label={taskTitle(task)} style={accentVars(bot) as CSSProperties}>
      <header className="task-panel-head">
        <TaskIcon state={task.state} />
        <h2 className="task-panel-title">{taskTitle(task, 60)}</h2>
        <button className="task-head-btn" onClick={onArchive} aria-label={archived ? 'Unarchive' : 'Archive'} title={archived ? 'Unarchive' : 'Archive'}>
          {archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
        </button>
        <button className="task-head-btn" onClick={openInChat} aria-label="Open in chat" title="Open in chat"><MessageSquare size={16} /></button>
        <button className="task-head-btn" onClick={onClose} aria-label="Close panel" title="Close (Esc)"><X size={17} /></button>
      </header>
      <Transcript task={task} bot={bot} />
      <div className="task-foot">
        <NeedsYouCard profile={task.chatKey} actionsOf={task.pending ? task.profile : undefined} name={bot.name} asks={task.asks} step={step} onTypeAnswer={() => setFocusKey((n) => n + 1)} />
        {!task.asks.length && !task.pending && <QuestionsCard chatKey={task.chatKey} name={bot.name} questions={task.questions} />}
        <ThreadComposer task={task} name={bot.name} focusKey={focusKey} />
      </div>
    </section>
  )
}
