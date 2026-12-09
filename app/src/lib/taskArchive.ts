/** Tasks Owner archived on the Tasks page (KHA-71), by task key, kept on this device. */
import { create } from 'zustand'

const STORE_KEY = 'ghost.tasks.archived'
const KEEP = 300

function load(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : []
  } catch {
    return []
  }
}

function save(keys: string[]) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(keys))
  } catch (error) {
    console.warn('Tasks: archive not saved', error)
  }
}

interface ArchiveState {
  keys: ReadonlySet<string>
  toggle: (key: string) => void
}

export const useTaskArchive = create<ArchiveState>((set, get) => ({
  keys: new Set(load()),
  toggle: (key) => {
    const next = new Set(get().keys)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    const list = [...next].slice(-KEEP)
    save(list)
    set({ keys: new Set(list) })
  },
}))
