/** A task's state as a small round icon (KHA-71): a spinning arc while it runs or waits for you, an empty ring
 *  while it waits to start, a filled tick when answered, a cross when it failed. */
import { CircleCheck, CircleSlash, CircleX } from 'lucide-react'
import type { TaskState } from '../lib/tasks'

export function TaskIcon({ state, size = 15 }: { state: TaskState; size?: number }) {
  if (state === 'answered') return <CircleCheck size={size} className="task-icon done" fill="currentColor" stroke="var(--bg)" aria-label="Answered" />
  if (state === 'failed') return <CircleX size={size} className="task-icon failed" aria-label="Failed" />
  if (state === 'stopped') return <CircleSlash size={size} className="task-icon stopped" aria-label="Stopped" />
  if (state === 'waiting') return <span className="task-icon ring" style={{ width: size, height: size }} aria-label="Waiting" />
  return <span className="task-icon arc" style={{ width: size, height: size }} aria-label={state === 'working' ? 'Working' : 'Waits for you'} />
}
