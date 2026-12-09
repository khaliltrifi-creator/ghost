/** The Tasks page (KHA-71, Owner 9 Dec 2026: "a task thread view where I can approve, deny, etc."): every bot's
 *  latest work in sections (Needs you, Working, Done) and, beside the list, the open task: what was asked, the
 *  steps, the answer, the approvals and questions with their buttons, Stop, a reply box and Open in chat.
 *  The data is the bots' own chats (lib/tasks.ts); nothing new is stored. */
import { useMemo, useState, type FormEvent } from 'react'
import { ArrowUp, Check, CircleAlert, CircleDashed, Loader2, MessageSquare, Plus, Square, X } from 'lucide-react'
import { useGroove } from '../lib/store'
import { useApprovals } from '../lib/approvalsLive'
import { approvalAge } from '../lib/approvals'
import { activityFor } from '../lib/chat'
import { groupTasks, needsYouCount, SECTION_LABEL, TASK_LABEL, taskOf, taskTitle, type BotTask, type TaskStep } from '../lib/tasks'
import { Avatar } from './Avatar'
import { Markdown } from './Markdown'
import { ApprovalCard } from './Cards'
import { ApprovalCardView } from './ApprovalTray'
import type { Bot } from '../types'
import '../styles/tasks.css'

/** Every visible bot's task, recomputed only when chats, bots or hub approvals change. */
export function useTasks(): BotTask[] {
  const bots = useGroove((s) => s.bots)
  const chats = useGroove((s) => s.chats)
  const approvals = useApprovals((s) => s.list)
  return useMemo(() => {
    const name = (profile: string) => bots.find((b) => b.profile === profile)?.name ?? profile
    const describe = (tool: string, args: unknown) => activityFor(tool, args, name)
    return bots
      .filter((b) => !b.hidden)
      .map((b) => taskOf(chats[b.profile], approvals.filter((a) => a.profile === b.profile).length, describe))
      .filter((t): t is BotTask => t !== null)
  }, [bots, chats, approvals])
}

/** The number on the side column's Tasks button. */
export function useNeedsYou(): number {
  return needsYouCount(useTasks())
}

const age = (ts?: number) => (ts ? approvalAge(ts) : '')

function StateChip({ task }: { task: BotTask }) {
  return <span className={`task-chip state-${task.state}`}><span className="task-dot" />{TASK_LABEL[task.state]}</span>
}

function TaskRow({ task, bot, open, onOpen }: { task: BotTask; bot?: Bot; open: boolean; onOpen: () => void }) {
  return (
    <button className={`task-row${open ? ' open' : ''}`} onClick={onOpen} aria-current={open ? 'true' : undefined}>
      {bot ? <Avatar bot={bot} size={30} rest /> : <span className="task-avatar-missing" />}
      <span className="task-row-text">
        <span className="task-row-top"><b>{bot?.name ?? task.profile}</b><small>{age(task.ts)}</small></span>
        <span className="task-row-title">{taskTitle(task)}</span>
        <StateChip task={task} />
      </span>
    </button>
  )
}

function StepIcon({ status }: { status: TaskStep['status'] }) {
  if (status === 'done') return <Check size={13} />
  if (status === 'running') return <Loader2 size={13} className="spin" />
  if (status === 'error') return <CircleAlert size={13} />
  return <CircleDashed size={13} />
}

function ReplyBox({ task, name }: { task: BotTask; name: string }) {
  const send = useGroove((s) => s.send)
  const answer = useGroove((s) => s.answer)
  const [text, setText] = useState('')
  // A question with no ready answers is answered by typing; otherwise the text goes to the bot as a message.
  const freeAsk = task.asks.find((a) => a.ask === 'clarify' && !a.choices.length)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const value = text.trim()
    if (!value) return
    if (freeAsk) void answer(task.profile, freeAsk.id, value)
    else void send(task.profile, value)
    setText('')
  }
  return (
    <form className="task-reply" onSubmit={submit}>
      <textarea value={text} rows={1} placeholder={freeAsk ? `Answer ${name}` : `Message ${name} about this task`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) submit(e) }} />
      <button className="task-send" type="submit" disabled={!text.trim()} aria-label="Send"><ArrowUp size={16} /></button>
    </form>
  )
}

function TaskPanel({ task, bot }: { task: BotTask; bot?: Bot }) {
  const stop = useGroove((s) => s.stop)
  const set = useGroove((s) => s.set)
  const openBot = useGroove((s) => s.openBot)
  // As in the chat: a hub OK whose request the chat draws as its own card (inChat) shows once, as that card.
  const hubAsks = useApprovals((s) => s.list).filter((a) => a.profile === task.profile && !a.inChat)
  const fromBot = useGroove((s) => s.bots.find((b) => b.profile === task.from))
  const name = bot?.name ?? task.profile
  const openInChat = () => { set({ page: 'chat', mobileView: 'chat' }); void openBot(task.profile) }
  return (
    <section className="task-panel" aria-label={`Task of ${name}`}>
      <header className="task-panel-head">
        {bot && <Avatar bot={bot} size={34} rest />}
        <div className="task-panel-who">
          <b>{name}</b>
          <StateChip task={task} />
        </div>
        <div className="task-panel-actions">
          {task.state === 'working' && (
            <button className="pill-btn" onClick={() => void stop(task.profile)}><Square size={13} /> Stop</button>
          )}
          <button className="pill-btn" onClick={openInChat}><MessageSquare size={14} /> Open in chat</button>
        </div>
      </header>
      <div className="task-panel-body scroll">
        {task.request && (
          <div className="task-block">
            <div className="task-label">{fromBot ? `${fromBot.name} asked` : 'You asked'}{task.ts ? ` · ${age(task.ts)}` : ''}</div>
            <div className="task-request selectable">{task.request}</div>
          </div>
        )}
        {(hubAsks.length > 0 || task.asks.length > 0) && (
          <div className="task-block">
            <div className="task-label">Waiting for you</div>
            <div className="task-asks">
              {hubAsks.map((a) => <ApprovalCardView key={a.id} item={a} />)}
              {task.asks.map((a) => <ApprovalCard key={a.id} item={a} profile={task.profile} />)}
            </div>
          </div>
        )}
        {task.steps.length > 0 && (
          <div className="task-block">
            <div className="task-label">Steps</div>
            <ol className="task-steps">
              {task.steps.map((s, i) => (
                <li key={i} className={`task-step ${s.status}`}><StepIcon status={s.status} /><span>{s.text}</span></li>
              ))}
            </ol>
          </div>
        )}
        {task.state === 'working' && !task.answer && <div className="task-activity shimmer">{task.activity ?? 'Working'}</div>}
        {task.answer && (
          <div className="task-block">
            <div className="task-label">{task.state === 'working' ? 'Writing' : 'Answer'}</div>
            <div className="task-answer selectable"><Markdown text={task.answer} streaming={task.streaming} /></div>
          </div>
        )}
        {task.error && <div className="task-error"><CircleAlert size={14} /> <span className="selectable">{task.error}</span></div>}
      </div>
      <ReplyBox key={task.profile} task={task} name={name} />
    </section>
  )
}

function NewTask({ bots, onStarted, onCancel }: { bots: Bot[]; onStarted: (profile: string) => void; onCancel: () => void }) {
  const send = useGroove((s) => s.send)
  const [profile, setProfile] = useState(bots[0]?.profile ?? '')
  const [text, setText] = useState('')
  const start = (event: FormEvent) => {
    event.preventDefault()
    const value = text.trim()
    if (!value || !profile) return
    void send(profile, value)
    onStarted(profile)
  }
  return (
    <form className="task-new" onSubmit={start}>
      <div className="task-label">What do you want done?</div>
      <textarea autoFocus rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Describe the task"
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) start(e) }} />
      <div className="task-new-foot">
        <select className="field" value={profile} onChange={(e) => setProfile(e.target.value)} aria-label="Bot">
          {bots.map((b) => <option key={b.profile} value={b.profile}>{b.name}</option>)}
        </select>
        <button type="button" className="pill-btn" onClick={onCancel}><X size={13} /> Cancel</button>
        <button type="submit" className="pill-btn primary" disabled={!text.trim() || !profile}>Start task</button>
      </div>
    </form>
  )
}

export function TasksPage() {
  const bots = useGroove((s) => s.bots)
  const tasks = useTasks()
  const groups = groupTasks(tasks)
  const [openProfile, setOpenProfile] = useState<string>()
  const [composing, setComposing] = useState(false)
  const shown = groups.flatMap((g) => g.tasks)
  const current = shown.find((t) => t.profile === openProfile) ?? shown[0]
  const visible = bots.filter((b) => !b.hidden)
  const waiting = needsYouCount(tasks)
  return (
    <div className="tasks-page">
      <aside className="tasks-list" aria-label="Tasks">
        <header className="tasks-head">
          <h2>Tasks</h2>
          {waiting > 0 && <span className="tasks-waiting">{waiting} waiting for you</span>}
          <button className="icon-btn" onClick={() => setComposing(true)} aria-label="New task" title="New task"><Plus size={17} /></button>
        </header>
        {composing && <NewTask bots={visible} onCancel={() => setComposing(false)}
          onStarted={(p) => { setComposing(false); setOpenProfile(p) }} />}
        <div className="tasks-scroll scroll">
          {groups.map((g) => (
            <div key={g.section} className="tasks-section">
              <div className="tasks-section-title">{SECTION_LABEL[g.section]} <span>{g.tasks.length}</span></div>
              {g.tasks.map((t) => (
                <TaskRow key={t.profile} task={t} bot={bots.find((b) => b.profile === t.profile)}
                  open={t.profile === current?.profile} onOpen={() => setOpenProfile(t.profile)} />
              ))}
            </div>
          ))}
          {!groups.length && <p className="empty-note">No tasks yet. Ask a bot something, or press + to start one.</p>}
        </div>
      </aside>
      {current
        ? <TaskPanel key={current.profile} task={current} bot={bots.find((b) => b.profile === current.profile)} />
        : <div className="task-panel empty"><p className="empty-note">Pick a task to see its steps and answer it.</p></div>}
    </div>
  )
}
