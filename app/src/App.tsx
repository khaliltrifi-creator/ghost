import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react'
import { openWhenListed, useGroove } from './lib/store'
import { menuOwnsKey, startMacShell } from './lib/macShell'
import { installServiceWorker, syncNotificationIcons } from './lib/notifications'
import { Sidebar } from './components/Sidebar'
import { PageRail } from './components/PageRail'
import { ApprovalTray } from './components/ApprovalTray'
import { ContextMenu } from './components/ContextMenu'
import './styles/contextMenu.css'
import { ChatView } from './components/ChatView'
import { InfoPanel } from './components/InfoPanel'
import { Dialog, NewBotDialog } from './components/NewBotDialog'
import { SettingsModal, SettingsPage, SkillsPage } from './components/Pages'
import { ConnectorsModal, ConnectorsPage } from './components/ConnectorsPage'
import { TasksPage } from './components/TasksPage'
import { SearchPalette } from './components/SearchPalette'
import { PageViewer } from './components/FileCard'
import { hub, isTauri, computerWord } from './lib/hub'
import { WindowControls } from './components/WindowControls'
import { AskHost } from './components/AskHost'
import { DesktopUpdatePrompt } from './components/AppUpdates'
import { GhostLogo } from './components/GhostLogo'
import { usePhoneLayout } from './lib/phoneLayout'
import { installPhoneBack, usePhoneBackDismiss } from './lib/phoneBack'
import { phoneHaptic } from './lib/nativeActions'
import { Avatar, followPointerInChat } from './components/Avatar'
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react'
import { downloadFile, nameFromUrl } from './lib/files'
import { isOpenPicker } from './lib/focusRing'

const WorkflowCanvas = lazy(() => import('./components/WorkflowCanvas'))
const WorkflowsPage = lazy(() => import('./components/workflows/WorkflowsPage'))

function PairScreen({ rejected }: { rejected: boolean }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState(rejected ? `Your saved pairing was rejected. Use a fresh link from your ${computerWord()}.` : '')
  const [busy, setBusy] = useState(false)
  const native = isTauri()
  return (
    <main className="pair-screen">
      <form className="pair-card" onSubmit={async (event) => {
        event.preventDefault()
        setBusy(true)
        setError('')
        try {
          await hub.pair(value)
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : 'Could not reach the Ghost Hub.')
        } finally {
          setBusy(false)
        }
      }}>
        <h1>Pair with Ghost Bot</h1>
        <p>{native ? `Paste the full pairing link from Ghost Bot on your ${computerWord()}.` : `Open the pairing link from your ${computerWord()} in this browser, or paste it below.`}</p>
        <label htmlFor="pair-code">{native ? 'Pairing link' : 'Pairing link or code'}</label>
        <input id="pair-code" type="password" autoComplete="off" autoCapitalize="off" spellCheck={false} value={value} onChange={(event) => setValue(event.target.value)} />
        {error && <p className="pair-error" role="alert">{error}</p>}
        <button className="pill-btn primary" disabled={busy || !value.trim()}>{native ? 'Pair this device' : 'Pair this browser'}</button>
        <a href="?demo">Open demo</a>
      </form>
    </main>
  )
}

function Lightbox() {
  const [view, setView] = useState<{ list: string[]; at: number } | null>(null)
  const close = () => setView(null)
  usePhoneBackDismiss(Boolean(view), close)
  const step = (d: number) => setView((v) => (v && v.list.length > 1 ? { ...v, at: (v.at + d + v.list.length) % v.list.length } : v))
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<string | { list: string[]; at: number }>).detail
      setView(typeof d === 'string' ? { list: [d], at: 0 } : d)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      else if (e.key === 'ArrowRight') step(1)
      else if (e.key === 'ArrowLeft') step(-1)
    }
    window.addEventListener('groove:lightbox', on)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('groove:lightbox', on)
      window.removeEventListener('keydown', key)
    }
  }, [])
  const many = (view?.list.length ?? 0) > 1
  return (
    <AnimatePresence>
      {view && (
        <motion.div className="lightbox" onClick={close} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}>
          <motion.img key={view.list[view.at]} src={view.list[view.at]} alt="" onClick={(e) => many && e.stopPropagation()}
            initial={{ scale: 0.96, opacity: 0.6 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.96 }} transition={{ type: 'spring', stiffness: 260, damping: 28 }} />
          {many && <>
            <button className="lightbox-nav prev" aria-label="Previous picture" onClick={(e) => { e.stopPropagation(); step(-1) }}><ChevronLeft size={22} /></button>
            <button className="lightbox-nav next" aria-label="Next picture" onClick={(e) => { e.stopPropagation(); step(1) }}><ChevronRight size={22} /></button>
            <span className="lightbox-count">{view.at + 1} / {view.list.length}</span>
          </>}
          <button className="lightbox-dl" aria-label="Download picture"
            onClick={(e) => { e.stopPropagation(); const u = view.list[view.at]!; downloadFile({ url: u, name: nameFromUrl(u) }) }}>
            <Download size={18} />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function Toast() {
  const toast = useGroove((s) => s.toast)
  return (
    <AnimatePresence>
      {toast && (
        <motion.div key={toast.id} className="toast" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.1 }}>
          {toast.text}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** A reply from a bot whose chat is not on screen: its picture, name and the first lines. Tap to open. */
function NoticeBanner() {
  const notice = useGroove((s) => s.notice)
  const bot = useGroove((s) => s.bots.find((b) => b.profile === s.notice?.profile))
  const reduce = useReducedMotion()
  const dismiss = () => useGroove.setState({ notice: undefined })
  return (
    <AnimatePresence>
      {notice && bot && (
        <motion.div
          key={notice.id}
          className="notice"
          role="status"
          initial={reduce ? { opacity: 0 } : { y: -28, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={reduce ? { opacity: 0 } : { y: -20, opacity: 0 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
        >
          <button className="notice-main" onClick={() => (dismiss(), openWhenListed(notice.chat ?? bot.profile))}>
            <Avatar bot={bot} size={38} rest />
            <span className="notice-text">
              <span className="notice-name">{notice.title ?? bot.name}</span>
              <span className="notice-body">{notice.text}</span>
            </span>
          </button>
          <button className="notice-close" onClick={dismiss} aria-label="Dismiss">
            <X size={15} />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function DemoBadge() {
  const conn = useGroove((s) => s.conn)
  if (conn !== 'demo') return null
  return <div className="conn-badge demo">Demo data</div>
}

const IOS_APP = isTauri() && /iPhone|iPad|iPod/.test(navigator.userAgent)

/** Let the chat screen finish a back swipe at the finger's speed (UIKit does the same), then restore the default. */
function settleDuration(app: HTMLElement | null | undefined, distance: number, velocity: number) {
  if (!app) return
  const speed = Math.abs(velocity)
  const ms = speed > 0.05 ? Math.min(340, Math.max(160, distance / speed)) : 300
  app.style.setProperty('--nav-ms', `${Math.round(ms)}ms`)
  window.setTimeout(() => app.style.removeProperty('--nav-ms'), ms + 60)
}

export function App() {
  const reduceMotion = useReducedMotion()
  const init = useGroove((s) => s.init)
  const conn = useGroove((s) => s.conn)
  const page = useGroove((s) => s.page)
  const settingsStart = useGroove((s) => s.settingsStart)
  const searchOpen = useGroove((s) => s.searchOpen)
  const panelOpen = useGroove((s) => s.panelOpen)
  const [panelEver, setPanelEver] = useState(false)
  useEffect(() => { if (panelOpen) setPanelEver(true) }, [panelOpen])
  const phone = usePhoneLayout()
  useEffect(() => (phone ? undefined : followPointerInChat()), [phone])
  const newBotOpen = useGroove((s) => s.newBotOpen)
  const resetPending = useGroove((s) => s.resetPending)
  const confirmReset = useGroove((s) => s.confirmReset)
  const mobileView = useGroove((s) => s.mobileView)
  const set = useGroove((s) => s.set)
  const canShowApp = conn !== 'unpaired' && conn !== 'unauthorized'
  // Settings is a floating card over the app (phone and desktop); a tap outside or a drag down closes it.
  const settingsSheet = page === 'settings'
  const closeSettings = useCallback(() => set({ page: 'chat', settingsStart: undefined }), [set])
  const surfaces = useRef<HTMLDivElement>(null)
  // The iPhone app uses WebKit's own edge swipe for chat → roster; browsers and the Home Screen app use the JS strip.
  const backEdge = phone && !IOS_APP && mobileView === 'chat' && page === 'chat' && !panelOpen
  // Connectors & Plugins opens the same way: a card over the chat, not a page of its own.
  const connectorsCard = page === 'connectors'
  const stagePage = settingsSheet || connectorsCard ? 'chat' : page

  // iPhone app: a light tick when a switch, tab, choice or reaction is tapped (gestures and menus add their own).
  useEffect(() => {
    const tick = (event: Event) => {
      const target = (event.target as Element | null)?.closest?.('[role="switch"], [role="tab"], .choice, .bot-pick, .message-reaction-grid button, .emoji-row button, .reactions button')
      if (target && !(target as HTMLButtonElement).disabled) phoneHaptic('selection')
    }
    document.addEventListener('click', tick, true)
    return () => document.removeEventListener('click', tick, true)
  }, [])

  useEffect(() => {
    init()
  }, [init])

  // The Mac menu bar, Dock badge and menu-bar icon follow the bots.
  useEffect(() => startMacShell(), [])

  // Notification taps: a service worker message (phones, browsers) or a groovebot:// link (Windows).
  useEffect(() => {
    installServiceWorker(openWhenListed)
    if (!isTauri()) return
    let off: (() => void) | undefined
    let disposed = false
    void import('@tauri-apps/api/event').then(({ listen }) => listen<string>('groove-open', (e) => openWhenListed(e.payload)))
      .then((unlisten) => (disposed ? unlisten() : (off = unlisten))).catch(() => {})
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke<string | null>('launch_target'))
      .then((profile) => profile && openWhenListed(profile)).catch(() => {})
    return () => { disposed = true; off?.() }
  }, [])
  const startupReady = useGroove((s) => s.startupReady)
  const [startupTimedOut, setStartupTimedOut] = useState(false)
  useEffect(() => {
    if (startupReady) return
    const timer = window.setTimeout(() => setStartupTimedOut(true), 3000)
    return () => window.clearTimeout(timer)
  }, [startupReady])
  const bots = useGroove((s) => s.bots)
  useEffect(() => {
    if (bots.length) void syncNotificationIcons(bots)
  }, [bots])

  useEffect(() => {
    if (!phone || !canShowApp) return
    const app = surfaces.current?.parentElement
    const stage = surfaces.current?.querySelector<HTMLElement>('.stage')
    const roster = surfaces.current?.querySelector<HTMLElement>('.sidebar')
    const resetDrag = () => {
      app?.classList.remove('back-dragging')
      stage?.style.removeProperty('transform')
      roster?.style.removeProperty('transform')
      roster?.style.removeProperty('opacity')
    }
    const uninstall = installPhoneBack(
      () => {
        const { page, mobileView } = useGroove.getState()
        return page !== 'chat' || mobileView === 'chat'
      },
      () => {
        const state = useGroove.getState()
        if (state.page !== 'chat') state.set({ page: 'chat' })
        else if (state.panelOpen) {
          if (state.phoneDetail !== 'home') state.set({ phoneDetail: 'home' })
          else state.set({ panelOpen: false })
        } else if (state.relay) state.set({ relay: undefined })
        else state.set({ mobileView: 'list' })
      },
      (sync) => useGroove.subscribe((state, previous) => {
        if (state.page !== previous.page || state.mobileView !== previous.mobileView ||
          state.panelOpen !== previous.panelOpen || state.relay !== previous.relay) sync()
      }),
      {
        // Chat → roster follows the finger; overlays (details, relay, pages) keep the quick dismiss.
        available: () => {
          const s = useGroove.getState()
          return s.page === 'chat' && s.mobileView === 'chat' && !s.panelOpen && !s.relay
        },
        move: (dx) => {
          if (!app || !stage || !roster) return
          app.classList.add('back-dragging')
          const progress = Math.min(1, dx / window.innerWidth)
          stage.style.transform = `translate3d(${dx}px, 0, 0)`
          roster.style.transform = `translate3d(${-24 * (1 - progress)}%, 0, 0)`
          roster.style.opacity = String(0.68 + 0.32 * progress)
        },
        commit: (velocity) => {
          phoneHaptic()
          const left = window.innerWidth - (stage ? new DOMMatrixReadOnly(getComputedStyle(stage).transform).m41 : 0)
          settleDuration(app, left, velocity)
          useGroove.getState().set({ mobileView: 'list' })
          requestAnimationFrame(resetDrag)
        },
        cancel: (velocity) => {
          const moved = stage ? new DOMMatrixReadOnly(getComputedStyle(stage).transform).m41 : 0
          settleDuration(app, moved, velocity)
          resetDrag()
        },
        instant: () => {
          app?.classList.add('nav-instant')
          requestAnimationFrame(() => requestAnimationFrame(() => app?.classList.remove('nav-instant')))
        },
        forward: () => {
          const s = useGroove.getState()
          if (s.page === 'chat' && s.active && s.mobileView === 'list') s.set({ mobileView: 'chat' })
        },
        nativeGesture: IOS_APP
          ? (enabled) => void import('@tauri-apps/api/core').then(({ invoke }) => invoke('plugin:groove-native|back_gesture', { enabled })).catch(() => {})
          : undefined,
      },
      !isTauri() || IOS_APP,
    )
    return () => { uninstall(); resetDrag() }
  }, [canShowApp, phone])

  useEffect(() => {
    const clearSelection = (event: PointerEvent) => {
      const selection = window.getSelection()
      if (selection?.isCollapsed !== false || !(event.target instanceof Element)) return
      const text = selection.anchorNode?.parentElement?.closest('.selectable')
      if (text && !text.contains(event.target)) selection.removeAllRanges()
    }
    document.addEventListener('pointerdown', clearSelection, true)
    return () => document.removeEventListener('pointerdown', clearSelection, true)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (menuOwnsKey(e)) return // the Mac menu bar runs these (lib/macShell.ts)
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        set({ searchOpen: true })
      } else if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        set({ newBotOpen: true })
      } else if (mod && e.key === ',') {
        e.preventDefault()
        set({ page: 'settings' })
      } else if (mod && e.key.toLowerCase() === 'i') {
        e.preventDefault()
        set({ panelOpen: !useGroove.getState().panelOpen })
      } else if (e.key === 'Escape' && !isOpenPicker(e.target)) {
        const s = useGroove.getState()
        if (s.resetPending) set({ resetPending: undefined })
        else if (s.newBotOpen) set({ newBotOpen: false })
        else if (s.page !== 'chat') set({ page: 'chat' })
      } else if (mod && /^[1-9]$/.test(e.key)) {
        const s = useGroove.getState()
        const bot = s.bots.filter((b) => !b.hidden)[Number(e.key) - 1]
        if (bot) {
          e.preventDefault()
          void s.openBot(bot.profile)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [set])

  useEffect(() => {
    const viewport = window.visualViewport
    const mobile = window.matchMedia('(max-width: 720px)')
    if (!viewport) return
    const root = document.documentElement
    const props = ['--chat-viewport-height', '--phone-dock-safe-bottom']
    // The keyboard: the app takes exactly the visible area above it. iOS also pans the page to the
    // caret; the page itself never scrolls (it is fixed), so that pan is undone instead of followed,
    // which keeps the header, the transcript and the composer all on screen.
    let frame = 0
    let nativeHeight = 0
    const apply = () => {
      frame = 0
      if (!mobile.matches) return
      if (window.scrollY || document.documentElement.scrollTop) window.scrollTo(0, 0)
      const visibleHeight = nativeHeight > 0 ? Math.min(nativeHeight, viewport.height) : viewport.height
      const covered = window.innerHeight - visibleHeight
      if (viewport.scale < 1.02 && (nativeHeight > 0 || covered > 90) && document.activeElement?.matches('input, textarea, [contenteditable=true]')) {
        root.style.setProperty('--chat-viewport-height', `${Math.round(visibleHeight)}px`)
        root.style.setProperty('--phone-dock-safe-bottom', '0px')
        root.classList.add('keyboard-open')
      } else {
        props.forEach((name) => root.style.removeProperty(name))
        root.classList.remove('keyboard-open')
      }
      // After the size settles, keep the newest message in view above the composer.
      const transcript = document.querySelector<HTMLElement>('.app.view-chat .transcript')
      if (transcript && root.classList.contains('keyboard-open') && transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 240) {
        transcript.scrollTop = transcript.scrollHeight
      }
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply)
    }
    const settle = () => {
      schedule()
      window.setTimeout(schedule, 120)
      window.setTimeout(schedule, 320)
    }
    const keyboard = (event: Event) => {
      nativeHeight = Number((event as CustomEvent<number>).detail) || 0
      settle()
    }
    viewport.addEventListener('resize', schedule)
    viewport.addEventListener('scroll', schedule)
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('groove:native-keyboard', keyboard)
    document.addEventListener('focusin', settle)
    document.addEventListener('focusout', settle)
    return () => {
      viewport.removeEventListener('resize', schedule)
      viewport.removeEventListener('scroll', schedule)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('groove:native-keyboard', keyboard)
      document.removeEventListener('focusin', settle)
      document.removeEventListener('focusout', settle)
      cancelAnimationFrame(frame)
      props.forEach((name) => root.style.removeProperty(name))
      root.classList.remove('keyboard-open')
    }
  }, [])

  useEffect(() => {
    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    window.addEventListener('dragover', preventFileNavigation)
    window.addEventListener('drop', preventFileNavigation)
    return () => {
      window.removeEventListener('dragover', preventFileNavigation)
      window.removeEventListener('drop', preventFileNavigation)
    }
  }, [])

  if (conn === 'unpaired' || conn === 'unauthorized') return <PairScreen key={conn} rejected={conn === 'unauthorized'} />

  if (!startupReady && !startupTimedOut && conn !== 'closed') return (
    // No window controls on the loader (Owner, 27 Nov 2026: the "–□×" showed inside it); the screen stays draggable.
    <div className="startup-screen" role="status" aria-label="Loading" data-tauri-drag-region>
      <GhostLogo size={96} animated />
    </div>
  )
  return (
    <MotionConfig reducedMotion="user">
      <div className={`app view-${mobileView}${stagePage !== 'chat' ? ' on-page' : ''}${searchOpen ? ' search-open' : ''}`}>
        <div ref={surfaces} className="app-surfaces" inert={searchOpen || settingsSheet || connectorsCard || newBotOpen}>
        {!phone && <PageRail />}
        <Sidebar />
        <div className="stage">
          {stagePage === 'chat' ? (
              <div key="chat" className="stage-chat" data-panel-open={panelOpen}>
                <ChatView covered={phone && panelOpen} />
                {!phone && panelEver && (
                  // Desktop: the panel stays mounted after its first open and slides over on the compositor
                  // (CSS transform), so opening it is one cheap layout instead of building the panel again.
                  <div className={`panel-slot desk${panelOpen ? ' open' : ''}`} inert={!panelOpen} aria-hidden={!panelOpen}>
                    <InfoPanel />
                  </div>
                )}
                <AnimatePresence initial={false}>
                  {phone && panelOpen && (
                    <motion.div key={phone ? 'phone-panel' : 'desktop-panel'} className="panel-slot"
                      // Desktop: the panel takes its width at once (one layout pass) and slides in on the
                      // compositor, instead of animating width, which re-laid out the whole chat every frame.
                      initial={phone ? { x: '100%' } : { x: 36, opacity: 0 }}
                      animate={phone ? { x: 0 } : { x: 0, opacity: 1 }}
                      exit={phone ? { x: '100%' } : { x: 36, opacity: 0, transition: { duration: reduceMotion ? 0 : 0.16, ease: [0.4, 0, 1, 1] } }}
                      transition={reduceMotion ? { duration: 0 } : phone ? { type: 'spring', stiffness: 420, damping: 40 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
                      <InfoPanel />
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            ) : stagePage === 'tasks' ? (
              <TasksPage key="tasks" />
            ) : stagePage === 'workflows' ? (
              <Suspense fallback={<div role="status" className="empty-note">Opening Workflows…</div>}><WorkflowsPage /></Suspense>
            ) : stagePage === 'canvas' ? (
              <Suspense fallback={<div role="status" className="empty-note">Opening Canvas…</div>}><WorkflowCanvas /></Suspense>
            ) : stagePage === 'skills' ? (
              <SkillsPage key="skills" />
            ) : stagePage === 'connectors' ? (
              <ConnectorsPage key="connectors" />
            ) : (
              <SettingsPage key="settings" />
            )}
        </div>
        {backEdge && <div className="phone-back-edge" aria-hidden="true" />}
        </div>
        <WindowControls />
        <AnimatePresence>{settingsSheet && (phone ? (
          <Dialog key="settings-sheet" title="Settings" sheet floating onClose={closeSettings}>
            <SettingsPage embedded initialSection={settingsStart} />
          </Dialog>
        ) : <SettingsModal key="settings-modal" onClose={closeSettings} initialSection={settingsStart} />)}</AnimatePresence>
        <AnimatePresence>{connectorsCard && (phone ? (
          <Dialog key="connectors-sheet" title="Connectors & Plugins" sheet floating onClose={closeSettings}>
            <ConnectorsPage card />
          </Dialog>
        ) : <ConnectorsModal key="connectors-modal" onClose={closeSettings} />)}</AnimatePresence>
        <AnimatePresence>{newBotOpen && <NewBotDialog key="newbot" />}</AnimatePresence>
        <AnimatePresence>{resetPending && (
          <Dialog title="Start a new chat?" onClose={() => set({ resetPending: undefined })}>
            <p>Ghost Bot saves the current conversation on this {computerWord()} before opening a fresh chat.</p>
            <div className="dialog-foot">
              <button className="pill-btn" autoFocus onClick={() => set({ resetPending: undefined })}>Cancel</button>
              <button className="pill-btn primary" onClick={() => void confirmReset(resetPending)}>Start new chat</button>
            </div>
          </Dialog>
        )}</AnimatePresence>
        <SearchPalette />
        <AskHost />
        <DesktopUpdatePrompt />
        <PageViewer />
        <Lightbox />
        <NoticeBanner />
        <ApprovalTray />
        <ContextMenu />
        <Toast />
        <DemoBadge />
      </div>
    </MotionConfig>
  )
}
