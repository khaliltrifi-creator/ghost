/**
 * Right-click menus on the Mac and PC (KHA-74, Owner 9 Dec 2026: a right-click showed only the web view's "Reload").
 * Like OpenBot (its behaviour looked at, not its code): a right-click on a message, a bot, a thread or a task opens a
 * small menu of what you can do with it at the pointer; on text boxes and selected text the system's own Cut / Copy /
 * Paste menu stays; anywhere else nothing opens. The phone keeps its hold menus.
 */
import { create } from 'zustand'
import type { LucideIcon } from 'lucide-react'

export interface MenuItem {
  id: string
  label: string
  icon?: LucideIcon
  danger?: boolean
  disabled?: boolean
  /** Starts a new group: a thin line above this item. */
  divider?: boolean
  /** A second menu opened beside this item (Move to ▸). */
  submenu?: MenuItem[]
  run?: () => void
}

interface MenuState {
  open?: { x: number; y: number; items: MenuItem[] }
  show: (x: number, y: number, items: MenuItem[]) => void
  close: () => void
}

export const useContextMenu = create<MenuState>((set) => ({
  open: undefined,
  show: (x, y, items) => set({ open: { x, y, items } }),
  close: () => set({ open: undefined }),
}))

/** Whether text was selected when the right button went down. The Mac's web view selects the word under the pointer
 *  on a right-click before the menu event arrives, so the selection at that moment can't tell a real one from it
 *  (Owner 9 Dec 2026: the same message showed our menu or the system's depending on where the click landed). */
let selectedBefore = false

function hasSelection(): boolean {
  const selection = typeof window === 'undefined' ? null : window.getSelection()
  return !!selection && !selection.isCollapsed && selection.toString().trim().length > 0
}

if (typeof window !== 'undefined') {
  window.addEventListener('mousedown', (event) => { if (event.button === 2 || event.ctrlKey) selectedBefore = hasSelection() }, true)
}

/** Opens `items` at the pointer of a right-click (the caller decides when; the phone layout never calls this). */
export function openContextMenu(event: { clientX: number; clientY: number; preventDefault: () => void; stopPropagation: () => void }, items: MenuItem[]) {
  event.preventDefault()
  event.stopPropagation()
  // The word the web view picked out for its own menu isn't the user's selection: drop it under ours.
  if (!selectedBefore) window.getSelection()?.removeAllRanges()
  const shown = items.filter((item) => item.run || item.submenu?.length)
  if (shown.length) useContextMenu.getState().show(event.clientX, event.clientY, shown)
}

/** Where the system's edit menu is the right one: a text box, an editable area, or text the user selected. */
export function wantsSystemMenu(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, [contenteditable=""], [contenteditable="true"], iframe, .allow-system-menu')) return true
  return selectedBefore && hasSelection()
}

/** Keeps a menu of `width` x `height` on screen: it opens down-right of the pointer, flipped near an edge. */
export function placeMenu(x: number, y: number, width: number, height: number, viewW: number, viewH: number, pad = 6) {
  const left = x + width + pad > viewW ? Math.max(pad, x - width) : x
  const top = y + height + pad > viewH ? Math.max(pad, y - height) : y
  return { left, top }
}

/** Opens `items` under a button (a ⋯ menu), the same menu a right-click shows. */
export function openMenuUnder(el: HTMLElement, items: MenuItem[]) {
  const r = el.getBoundingClientRect()
  const shown = items.filter((item) => item.run || item.submenu?.length)
  if (shown.length) useContextMenu.getState().show(r.left, r.bottom + 4, shown)
}
