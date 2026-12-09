/**
 * Threads on the iPhone (KHA-79): the same list the Mac and PC show (app/src/lib/threads.ts), read through the phone's
 * hub client. A bot can work on several threads at once, each its own Hermes session; the hub keeps the list
 * (hub/groove_hub/threads.py) and Hermes keeps the messages.
 *
 * A chat in the store is found by its chat key: the bot's own chat by the profile, a thread by "profile~threadId".
 * Every call to Hermes still goes to the profile (profileOf).
 */
import { create } from 'zustand'
import { hub } from './hub'

export interface Thread {
  id: string
  sessionId: string
  title: string
  /** Seconds. */
  created: number
  archived?: boolean
}

const SEP = '~'

export const threadKey = (profile: string, id: string) => `${profile}${SEP}${id}`
export const profileOf = (key: string) => (key.includes(SEP) ? key.slice(0, key.indexOf(SEP)) : key)
export const threadIdOf = (key: string): string | undefined => (key.includes(SEP) ? key.slice(key.indexOf(SEP) + 1) : undefined)
export const isThreadKey = (key: string) => key.includes(SEP)

/** Names an empty thread has until its first message renames it (KHA-78; older hubs said "New task"). */
export const isUnnamed = (title: string) => title === 'New thread' || title === 'New task'

interface ThreadsState {
  byProfile: Record<string, Thread[]>
  loaded: boolean
  load: () => Promise<void>
  /** Opens a thread with the bot and returns its chat key. */
  create: (profile: string, title: string) => Promise<string>
  update: (profile: string, id: string, fields: { title?: string; archived?: boolean; auto?: boolean }) => Promise<void>
  remove: (profile: string, id: string) => Promise<void>
}

export const useThreads = create<ThreadsState>((set, get) => ({
  byProfile: {},
  loaded: false,
  load: async () => {
    if (hub.demo) { set({ loaded: true }); return }
    try {
      const data = await hub.rest<{ threads: Record<string, Thread[]> }>('/api/threads')
      set({ byProfile: data.threads ?? {}, loaded: true })
    } catch (error) {
      console.warn('Threads: list not loaded', error)
    }
  },
  create: async (profile, title) => {
    const data = await hub.rest<{ thread: Thread }>('/api/threads/new', { profile, title })
    const rows = get().byProfile[profile] ?? []
    if (!rows.some((t) => t.id === data.thread.id)) set({ byProfile: { ...get().byProfile, [profile]: [...rows, data.thread] } })
    return threadKey(profile, data.thread.id)
  },
  update: async (profile, id, fields) => {
    const before = get().byProfile
    const { auto: _auto, ...shown } = fields
    set({ byProfile: { ...before, [profile]: (before[profile] ?? []).map((t) => (t.id === id ? { ...t, ...shown } : t)) } })
    try {
      await hub.rest('/api/threads/update', { profile, id, ...fields })
    } catch (error) {
      set({ byProfile: before })
      throw error
    }
  },
  remove: async (profile, id) => {
    const before = get().byProfile
    set({ byProfile: { ...before, [profile]: (before[profile] ?? []).filter((t) => t.id !== id) } })
    try {
      await hub.rest('/api/threads/delete', { profile, id })
    } catch (error) {
      set({ byProfile: before })
      throw error
    }
  },
}))

/** The thread a chat key names, if it is one. */
export function threadOf(key: string): Thread | undefined {
  const id = threadIdOf(key)
  if (!id) return undefined
  return useThreads.getState().byProfile[profileOf(key)]?.find((t) => t.id === id)
}
