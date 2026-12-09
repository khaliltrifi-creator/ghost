import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence } from 'motion/react'
import { ChevronRight, Copy, EyeOff, Trash2, Folder, MessageCircle, MessagesSquare, MoreHorizontal, Pin, Share, UserRound, Wrench } from 'lucide-react'
import { openContextMenu, type MenuItem } from '../lib/contextMenu'
import { newThreadWith } from './ThreadParts'
import { hub, computerWord } from '../lib/hub'
import { plain, previewOf } from '../lib/chat'
import { copyMessage, nativeMenu, phoneHaptic, shareMessage, type MenuChoice } from '../lib/nativeActions'
import { usePhoneLayout } from '../lib/phoneLayout'
import { useGroove } from '../lib/store'
import type { Bot } from '../types'
import { Avatar } from './Avatar'
import { Dialog } from './NewBotDialog'
import { ask } from '../lib/ask'

const icons = { read: MessageCircle, pin: Pin, move: Folder, share: Share, hide: EyeOff, more: MoreHorizontal, profile: UserRound, abilities: Wrench, 'copy-id': Copy, clear: Trash2 }

export function useBotHoldMenu(bot: Bot) {
  const phone = usePhoneLayout()
  const [fallback, setFallback] = useState<MenuChoice[]>()
  const point = useRef<{ x: number; y: number } | undefined>(undefined)
  const timer = useRef(0)
  const held = useRef(false)
  const presenting = useRef(false)
  const alive = useRef(true)
  // The finger that held the bot lifts while the sheet is already open: that release must not pick an item.
  // An item acts only when the press started on it (or from the keyboard), never from the lift of the hold.
  const shownAt = useRef(0)
  const downOn = useRef('')
  const clear = () => { window.clearTimeout(timer.current); point.current = undefined }
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; clear() }
  }, [])

  const preview = () => {
    const chat = useGroove.getState().chats[bot.profile]
    return { name: bot.name, text: (chat?.loaded ? previewOf(chat) : bot.preview ? plain(bot.preview) : null)?.slice(0, 450) || bot.role }
  }
  const present = async (items: MenuChoice[]) => {
    if (!alive.current || presenting.current) return
    presenting.current = true
    const choice = await nativeMenu([items], [], false, preview())
    presenting.current = false
    if (!alive.current) return
    if (choice === undefined) { shownAt.current = Date.now(); downOn.current = ''; setFallback(items) }
    else if (choice) void act(choice)
  }
  const act = async (choice: string) => {
    setFallback(undefined)
    phoneHaptic()
    const state = useGroove.getState()
    if (choice === 'move') {
      void present([
        ...state.sections.map((name) => ({ id: `group:${name}`, label: name, icon: 'folder' })),
        { id: 'unassigned', label: 'Unassigned', icon: 'tray' },
      ])
    } else if (choice.startsWith('group:') || choice === 'unassigned') {
      const section = choice === 'unassigned' ? null : choice.slice(6)
      void hub.rest('/api/roster/move', { kind: 'bot', id: bot.profile, section, before: null })
        .then(() => state.loadRoster()).catch((error: Error) => state.say(error.message))
    } else if (choice === 'more') {
      void present([
        { id: 'profile', label: 'View Profile', icon: 'person.crop.circle' },
        { id: 'abilities', label: 'Abilities', icon: 'wrench' },
        { id: 'copy-id', label: 'Copy ID', icon: 'doc.on.doc' },
        { id: 'clear', label: 'Clear Chat', icon: 'trash' },
        ...(bot.profile === 'default' ? [] : [{ id: 'delete', label: 'Delete Bot', icon: 'trash' }]),
      ])
    } else if (choice === 'read') {
      if (state.unread[bot.profile]) state.markRead(bot.profile)
      else state.set({ unread: { ...state.unread, [bot.profile]: true } })
    } else if (choice === 'pin') {
      // Several bots can be pinned.
      void state.updateBot(bot.profile, { featured: !bot.featured }).catch((error: Error) => state.say(error.message))
    } else if (choice === 'hide') {
      void state.updateBot(bot.profile, { hidden: true }).then(
        () => state.say(`${bot.name} is hidden. Bring it back from Settings.`),
        (error: Error) => state.say(error.message),
      )
    } else if (choice === 'share') {
      const template = `# ${bot.name}\n\n${bot.description || bot.role || 'Ghost Bot'}`
      void shareMessage(template).catch(() => {})
    } else if (choice === 'copy-id') {
      void copyMessage(bot.profile).then(() => state.say('ID copied'), () => state.say('Could not copy.'))
    } else if (choice === 'delete') {
      // Deleting is for good: the bot's chats, memory and routines go, and the other bots are told. Typing the name
      // confirms it; a backup is kept on the PC.
      if (!await ask(`Delete ${bot.name} for good? Its chats, memory and routines are removed, and your other bots are told it no longer exists. A backup stays on your ${computerWord()}. Type ${bot.name} to confirm.`, { confirm: 'Delete', danger: true, typed: bot.name })) return
      void hub.rest('/api/bots/delete', { profile: bot.profile, confirm: bot.name }).then(() => {
        state.say(`${bot.name} was deleted.`)
        void useGroove.getState().loadRoster()
      }, (error: Error) => state.say(error.message))
    } else if (choice === 'clear') {
      if (!await ask(`Clear ${bot.name}'s chat? It is saved in the archive on your ${computerWord()} and a new empty chat starts. The bot keeps its memory.`, { confirm: 'Clear chat' })) return
      if (state.active === bot.profile && state.chats[bot.profile]?.sessionId) {
        state.set({ resetPending: bot.profile })
        void state.confirmReset(bot.profile)
      } else {
        void hub.rest('/api/chat/new', { profile: bot.profile }).then(() => {
          const now = useGroove.getState()
          const chats = { ...now.chats }
          delete chats[bot.profile]
          now.set({ chats, unread: { ...now.unread, [bot.profile]: false } })
          void now.loadRoster()
        }, (error: Error) => state.say(error.message))
      }
    } else if (choice === 'profile' || choice === 'abilities') {
      void state.openBot(bot.profile)
      state.set({
        panelOpen: true, phoneDetail: choice === 'abilities' ? 'abilities' : 'home',
      })
    }
  }
  /** The right-click menu on the Mac and PC: the hold menu's actions in one list, with New thread first. */
  const desktopItems = (): MenuItem[] => {
    const state = useGroove.getState()
    const run = (id: string) => () => void act(id)
    return [
      { id: 'thread', label: 'New thread', icon: MessagesSquare, run: () => void newThreadWith(bot.profile) },
      { id: 'profile', label: 'View profile', icon: UserRound, run: run('profile') },
      { id: 'read', label: state.unread[bot.profile] ? 'Mark read' : 'Mark unread', icon: MessageCircle, divider: true, run: run('read') },
      { id: 'pin', label: bot.featured ? 'Unpin' : 'Pin', icon: Pin, run: run('pin') },
      { id: 'move', label: 'Move to', icon: Folder, submenu: [
        ...state.sections.map((name) => ({ id: `group:${name}`, label: name, icon: Folder, run: run(`group:${name}`) })),
        { id: 'unassigned', label: 'Unassigned', run: run('unassigned') },
      ] },
      { id: 'abilities', label: 'Abilities', icon: Wrench, divider: true, run: run('abilities') },
      { id: 'copy-id', label: 'Copy ID', icon: Copy, run: run('copy-id') },
      { id: 'hide', label: 'Hide', icon: EyeOff, run: run('hide') },
      { id: 'clear', label: 'Clear chat', icon: Trash2, divider: true, danger: true, run: run('clear') },
      ...(bot.profile === 'default' ? [] : [{ id: 'delete', label: 'Delete bot', icon: Trash2, danger: true, run: run('delete') }]),
    ]
  }
  const open = () => {
    if (held.current) return
    held.current = true
    clear()
    phoneHaptic('hold')
    const unread = useGroove.getState().unread[bot.profile]
    void present([
      { id: 'read', label: unread ? 'Mark Read' : 'Mark Unread', icon: 'bubble.left' },
      { id: 'pin', label: bot.featured ? 'Unpin' : 'Pin', icon: bot.featured ? 'pin.slash' : 'pin' },
      { id: 'move', label: 'Move to', icon: 'folder' },
      { id: 'share', label: 'Share as Template…', icon: 'square.and.arrow.up' },
      { id: 'hide', label: 'Hide', icon: 'eye.slash' },
      { id: 'more', label: 'More', icon: 'ellipsis' },
    ])
  }
  return {
    handlers: {
      onPointerDown: (event: PointerEvent) => {
        if (!phone || !event.isPrimary || event.pointerType !== 'touch' || !(event.target instanceof Element) ||
          !event.currentTarget.contains(event.target) || event.target.closest('.swipe-actions')) return
        held.current = false
        clear()
        point.current = { x: event.clientX, y: event.clientY }
        timer.current = window.setTimeout(open, 420)
      },
      onPointerMoveCapture: (event: PointerEvent) => {
        const start = point.current
        if (start && Math.hypot(start.x - event.clientX, start.y - event.clientY) > 8) clear()
      },
      onPointerUp: clear,
      onPointerCancel: clear,
      onContextMenu: (event: MouseEvent) => {
        event.preventDefault()
        // On the Mac and PC a right-click opens a menu at the pointer, like OpenBot's (KHA-74).
        if (!phone) openContextMenu(event, desktopItems())
      },
    },
    consumeClick: () => {
      if (!held.current) return false
      held.current = false
      return true
    },
    menu: createPortal(
      <AnimatePresence>{fallback && (
        <Dialog title={bot.name} sheet={phone} onClose={() => setFallback(undefined)}>
          <div className="roster-hold-preview"><Avatar bot={bot} size={30} /><p>{preview().text}</p></div>
          <div className="roster-hold-actions">
            {fallback.map((item) => {
              const Icon = icons[item.id as keyof typeof icons] ?? Folder
              return <button key={item.id} type="button" className={item.id === 'hide' || item.id === 'clear' || item.id === 'delete' ? 'danger' : undefined} onPointerDown={() => { downOn.current = item.id }}
                onClick={(event) => {
                  const started = downOn.current === item.id || event.detail === 0
                  downOn.current = ''
                  if (started && Date.now() - shownAt.current > 300) void act(item.id)
                }}>
                <Icon size={18} /><span>{item.label}</span>
                {(item.id === 'move' || item.id === 'more') && <ChevronRight size={16} />}
              </button>
            })}
          </div>
        </Dialog>
      )}</AnimatePresence>,
      document.body,
    ),
  }
}
