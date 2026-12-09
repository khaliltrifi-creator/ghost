/**
 * Tasks (KHA-71): each bot's latest piece of work, read from its chat, as one task Owner can follow and answer
 * from the Tasks page: what was asked, the steps, the answer, and what waits for Owner (approvals, questions).
 * Our own design; OpenBot's threads were only looked at for how it feels. No package imports: the app tests run
 * this file directly in Node.
 */
import type { ApprovalItem, ChatState, Item } from '../types'

export type TaskState = 'approval' | 'question' | 'working' | 'failed' | 'stopped' | 'answered'
export type TaskSection = 'needs' | 'working' | 'done'

export interface TaskStep {
  text: string
  status: 'done' | 'running' | 'pending' | 'error'
}

export interface BotTask {
  profile: string
  state: TaskState
  /** What Owner (or a teammate bot) asked for. */
  request: string
  /** Who asked: '' for Owner, else the bot's profile. */
  from: string
  /** The bot's answer so far (the last answer bubble of the turn). */
  answer: string
  streaming: boolean
  ts?: number
  steps: TaskStep[]
  /** Hermes approvals and questions of this chat still waiting for Owner. */
  asks: ApprovalItem[]
  /** Hub approvals ("Needs your OK" cards) of this bot. */
  pending: number
  activity?: string
  error?: string
}

export const TASK_LABEL: Record<TaskState, string> = {
  approval: 'Waiting for your OK',
  question: 'Waits for your answer',
  working: 'Working',
  failed: 'Failed',
  stopped: 'Stopped',
  answered: 'Answered',
}

export const SECTION_LABEL: Record<TaskSection, string> = { needs: 'Needs you', working: 'Working', done: 'Done' }

export function taskSection(state: TaskState): TaskSection {
  if (state === 'approval' || state === 'question') return 'needs'
  return state === 'working' ? 'working' : 'done'
}

const BUSY = new Set(['sending', 'thinking', 'streaming', 'stopping'])
const TODO_STATUS: Record<string, TaskStep['status']> = { completed: 'done', done: 'done', in_progress: 'running', active: 'running', cancelled: 'done' }

/** Where the latest request starts: Owner's last message, or a teammate's request if that came later. */
function requestIndex(items: Item[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.kind === 'user' || (it.kind === 'incoming' && it.relay === 'request')) return i
  }
  return -1
}

function stepsOf(turn: Item[], todos: ChatState['todos'], describe: (name: string, args: unknown) => string): TaskStep[] {
  if (todos?.length) return todos.map((t) => ({ text: t.text, status: TODO_STATUS[t.status] ?? 'pending' }))
  const steps: TaskStep[] = []
  for (const it of turn) {
    if (it.kind === 'tool') {
      steps.push({ text: it.label || describe(it.name, it.args), status: it.status === 'running' ? 'running' : it.status === 'error' ? 'error' : 'done' })
    } else if (it.kind === 'computer') {
      steps.push({ text: it.description || describe(it.name, undefined), status: it.status === 'error' ? 'error' : it.status === 'done' ? 'done' : 'running' })
    }
  }
  return steps
}

/** The task a bot's chat shows now, or null when the chat has no request yet (or isn't loaded). */
export function taskOf(chat: ChatState | undefined, pending = 0, describe: (name: string, args: unknown) => string = (n) => n): BotTask | null {
  if (!chat) return null
  const items = chat.items
  const start = requestIndex(items)
  const asks = items.filter((i): i is ApprovalItem => i.kind === 'approval' && i.status === 'open')
  if (start < 0 && !asks.length && !pending) return null
  const head = start >= 0 ? items[start] : undefined
  const turn = start >= 0 ? items.slice(start + 1) : items
  const answers = turn.filter((i) => i.kind === 'assistant' && !i.interim)
  const last = answers.at(-1)
  const error = [...turn].reverse().find((i) => i.kind === 'error')
  const working = BUSY.has(chat.status)
  const state: TaskState = pending || asks.some((a) => a.ask === 'approval') ? 'approval'
    : asks.length ? 'question'
      : working ? 'working'
        : error ? 'failed'
          : last?.kind === 'assistant' && last.stopped ? 'stopped'
            : 'answered'
  return {
    profile: chat.profile,
    state,
    request: head?.kind === 'user' || head?.kind === 'incoming' ? head.text : '',
    from: head?.kind === 'incoming' ? head.from : '',
    answer: last?.kind === 'assistant' ? last.text : '',
    streaming: last?.kind === 'assistant' && Boolean(last.streaming),
    ts: head?.ts ?? last?.ts,
    steps: stepsOf(turn, working ? chat.todos : undefined, describe),
    asks,
    pending,
    activity: working ? chat.activity : undefined,
    error: error?.kind === 'error' ? error.text : undefined,
  }
}

/** Tasks in their sections: Needs you first, then Working, then Done; newest first inside each. */
export function groupTasks(tasks: BotTask[]): { section: TaskSection; tasks: BotTask[] }[] {
  const order: TaskSection[] = ['needs', 'working', 'done']
  return order
    .map((section) => ({
      section,
      tasks: tasks.filter((t) => taskSection(t.state) === section).sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0)),
    }))
    .filter((g) => g.tasks.length > 0)
}

/** How many tasks wait for Owner, for the side column's badge. */
export function needsYouCount(tasks: BotTask[]): number {
  return tasks.filter((t) => taskSection(t.state) === 'needs').length
}

/** A request cut to one line for the list. */
export function taskTitle(task: Pick<BotTask, 'request' | 'answer'>, max = 90): string {
  const text = (task.request || task.answer || 'Waiting for your OK').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}
