import type { Thread } from './threads'

/** A thread's start, as a row of the bot's chat (KHA-74): the chat shows each thread where it began, as a card
 *  you open. Placed before the first message that came after it. */
export interface ThreadRow { kind: 'thread'; id: string; thread: Thread; ts: number }

export function placeThreads<T extends { kind: string }>(rows: T[], threads: Thread[]): (T | ThreadRow)[] {
  const timeline: (T | ThreadRow)[] = rows.slice()
  for (const thread of [...threads].sort((a, b) => a.created - b.created)) {
    const next = timeline.findIndex((row) => 'ts' in row && typeof row.ts === 'number' && row.ts > thread.created)
    timeline.splice(next === -1 ? timeline.length : next, 0, { kind: 'thread', id: `thread-${thread.id}`, thread, ts: thread.created })
  }
  return timeline
}
