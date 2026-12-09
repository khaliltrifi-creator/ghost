/**
 * A task started from the Tasks page waits a few seconds before it goes to the bot, so Undo can still take it back
 * (as OpenBot's "took … Undo" strip does, KHA-71). Kept outside the page: leaving the page still sends it.
 */
import { create } from 'zustand'
import { useGroove } from './store'

export const HOLD_MS = 4000

export interface HeldTask {
  id: string
  profile: string
  text: string
  at: number
}

interface HoldState {
  held: HeldTask[]
  /** The last task handed over, for the "took" strip (stays after it is sent, until dismissed). */
  last?: HeldTask
  start: (profile: string, text: string) => void
  undo: (id: string) => HeldTask | undefined
  dismiss: () => void
}

const timers = new Map<string, number>()

export const useTaskHold = create<HoldState>((set, get) => ({
  held: [],
  start: (profile, text) => {
    const task: HeldTask = { id: `held-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, profile, text, at: Date.now() }
    set({ held: [...get().held, task], last: task })
    timers.set(task.id, window.setTimeout(() => {
      timers.delete(task.id)
      set({ held: get().held.filter((h) => h.id !== task.id) })
      void useGroove.getState().send(profile, text)
    }, HOLD_MS))
  },
  undo: (id) => {
    const task = get().held.find((h) => h.id === id)
    const timer = timers.get(id)
    if (!task || timer === undefined) return undefined
    window.clearTimeout(timer)
    timers.delete(id)
    set({ held: get().held.filter((h) => h.id !== id), last: undefined })
    return task
  },
  dismiss: () => set({ last: undefined }),
}))
