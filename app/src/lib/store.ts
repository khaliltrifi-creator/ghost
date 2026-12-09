import { ChatReads, latestReply } from './chatReads'
import { create } from 'zustand'
import { hub, HubError, isTauri, type ConnState, type HermesEvent, type HubMessage } from './hub'
import { secureAsk, secureReply, type SecureAsk, type SignInCard, upsertSignIn } from './secure'
import { applyOlderPage, pagingOf, resumeTail, withOlderPage } from './historyPages'
import { applyEvent, canSteer, endLiveBubble, humanError, itemsFromHistory, lostSteers, withoutDeliveredSteers, mergeInterim, messageKey, plain, previewOf, reconcile, restorePrompts, steerTurn, uid } from './chat'
import { createLibraryLoader } from './library'
import { warmProfiles } from './startup'
import { homeBot } from './home'
import { isPhoneLayout } from './phoneLayout'
import { currentSubscription } from './notifications'
import { useApprovals } from './approvalsLive'
import { isThreadKey, profileOf, threadOf, useThreads } from './threads'
import type {
  Attachment, Bot, ChatState, ConnectorsData, Health, Item, LibraryItem, ModelPolicy, ModelProvider, ModelTier, Reaction, ReplyRef,
  Routine, Skill,
} from '../types'

export type Panel = 'activity' | 'library' | 'abilities'
export type PhoneDetail = 'home' | 'library' | 'routines' | 'abilities'
export type Page = 'chat' | 'tasks' | 'workflows' | 'canvas' | 'skills' | 'connectors' | 'settings'
type SendOptions = { tier?: 'fast' | 'deep'; attachments?: Attachment[] }
type QueuedMessage = { text: string; opts: SendOptions; item?: Item }
const queuedMessages = new Map<string, QueuedMessage[]>()
const sendTimers = new Map<string, number>()
const sending = new Set<string>()

interface State {
  conn: ConnState
  bots: Bot[]
  sections: string[]
  rosterError?: string
  startupReady: boolean
  userName: string
  active: string
  /** The tab open in each bot's chat: a task thread's key (lib/threads.ts), else the bot's own chat. */
  chatTab: Record<string, string>
  chats: Record<string, ChatState>
  /** Workflow runs as they go, by run id: the lead bot's chat draws their hand-off lines live (KHA-70). */
  workflowRuns: Record<string, LiveWorkflowRun>
  unread: Record<string, boolean>
  markRead: (profile: string) => void
  newSince: Record<string, number | undefined>
  resetPending?: string
  reactions: Record<string, Record<string, Reaction[]>>
  /** Messages deleted from a chat (by messageKey), hidden in every app. */
  deleted: Record<string, Record<string, true>>
  /** Secure asks from Hermes waiting for an answer (codes, logins), newest last. Never kept on disk. */
  asks: SecureAsk[]
  /** Sign-in cards bots started (botctl signin), from the last hour. */
  signins: SignInCard[]
  answerAsk: (id: string, value: string | null) => void
  health?: Health
  models: ModelProvider[]
  routines: Record<string, Routine[]>
  skills: Record<string, Skill[]>
  connectors: Record<string, ConnectorsData>
  library: Record<string, LibraryItem[]>
  replyTo: Record<string, (ReplyRef & { key: string }) | undefined>
  drafts: Record<string, string>
  panelOpen: boolean
  panel: Panel
  phoneDetail: PhoneDetail
  page: Page
  settingsStart?: 'usage'
  collapsed: Record<string, boolean>
  searchOpen: boolean
  searchProfile?: string
  newBotOpen: boolean
  mobileView: 'list' | 'chat'
  /** Home (the main bot's chat) shows only this visit until "Load old messages" is pressed (Owner, 8 Dec 2026). */
  homeHistory: boolean
  toast?: { id: number; text: string }
  /** A reply that arrived from a bot whose chat is not on screen (shown as a banner, per bot). */
  /** The in-app banner. `chat` is the chat key it opens (a thread's), `title` the name line ("Dana · Riga plan"). */
  notice?: { id: number; profile: string; text: string; chat?: string; title?: string }
  /** Bots whose banners and system notifications are switched off. */
  muted: Record<string, boolean>
  /** Bot-to-bot conversation open over the chat (A is the open bot). */
  relay?: { a: string; b: string }

  init: () => void
  loadRoster: () => Promise<void>
  loadHealth: () => Promise<void>
  loadModels: () => Promise<void>
  openBot: (profile: string) => Promise<void>
  send: (profile: string, text: string, opts?: SendOptions, batch?: QueuedMessage[]) => Promise<void>
  stop: (profile: string) => Promise<void>
  confirmReset: (profile: string) => Promise<void>
  answer: (profile: string, itemId: string, choice: string) => Promise<void>
  react: (profile: string, key: string, emoji: string, snippet: string) => Promise<void>
  setReply: (profile: string, reply?: ReplyRef & { key: string }) => void
  loadReactions: (profile: string) => Promise<void>
  deleteMessage: (profile: string, key: string) => Promise<void>
  loadRoutines: (profile: string) => Promise<void>
  toggleRoutine: (profile: string, id: string, enabled: boolean) => Promise<void>
  loadSkills: (profile: string) => Promise<void>
  loadConnectors: (profile: string) => Promise<void>
  loadLibrary: (profile: string, refresh?: boolean) => Promise<LibraryItem[]>
  updateBot: (profile: string, meta: Partial<Bot>, description?: string) => Promise<void>
  setModels: (profile: string, models: ModelPolicy) => Promise<void>
  setThinking: (profile: string, level: string, tier?: ModelTier) => Promise<string>
  createBot: (input: Record<string, unknown>) => Promise<string>
  setSections: (sections: string[]) => Promise<void>
  say: (text: string) => void
  notify: (profile: string, text: string, thread?: { key: string; title: string }) => void
  setMuted: (profile: string, muted: boolean) => Promise<void>
  set: (patch: Partial<State>) => void
}

const PREFS_KEY = 'groove.prefs'
function loadPrefs(): Record<string, any> {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')
  } catch {
    return {}
  }
}
function savePrefs(s: State) {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({ collapsed: s.collapsed, active: s.active, panelOpen: s.panelOpen, panel: s.panel, userName: s.userName, drafts: s.drafts, unread: s.unread, newSince: s.newSince, muted: s.muted }),
    )
  } catch {
    /* storage blocked: preferences reset next launch */
  }
}

/** When this visit started: Home shows the main bot's messages from here on (lib/home.ts visitRows). */
export const HOME_SINCE = Date.now() / 1000
let openedHome = false

const emptyChat = (profile: string): ChatState => ({ profile, loaded: false, status: 'idle', items: [], thinking: false, deliveries: {} })
const prefs = loadPrefs()
let toastId = 0

export const useGroove = create<State>((set, get) => ({
  conn: 'connecting',
  startupReady: false,
  bots: [],
  sections: [],
  userName: prefs.userName || '',
  active: prefs.active || '',
  chatTab: {},
  chats: {},
  workflowRuns: {},
  unread: prefs.unread || {},
  markRead: (profile) => {
    get().set({ unread: { ...get().unread, [profile]: false }, newSince: { ...get().newSince, [profile]: undefined } })
    void chatReads.mark(profile)
  },
  newSince: prefs.newSince || {},
  reactions: {},
  deleted: {},
  asks: [],
  signins: [],
  answerAsk: (id, value) => {
    const ask = get().asks.find((a) => a.id === id)
    if (!ask || ask.status !== 'open') return
    hub.reply(ask.profile, secureReply(id, value ?? ''))
    set({ asks: get().asks.map((a) => (a.id === id ? { ...a, status: value ? 'sent' : 'skipped' } : a)) })
  },
  models: [],
  routines: {},
  skills: {},
  connectors: {},
  library: {},
  replyTo: {},
  drafts: prefs.drafts || {},
  panelOpen: prefs.panelOpen ?? (typeof window !== 'undefined' ? window.innerWidth >= 1280 : true),
  phoneDetail: 'home',
  panel: prefs.panel || 'activity',
  page: 'chat',
  collapsed: prefs.collapsed || {},
  searchOpen: false,
  newBotOpen: false,
  mobileView: 'list',
  homeHistory: false,
  muted: prefs.muted || {},

  set: (patch) => {
    const { active, page, mobileView, unread, newSince } = get()
    if ((patch.page && patch.page !== 'chat' && page === 'chat') || (patch.mobileView === 'list' && mobileView === 'chat')) {
      if (!unread[active]) patch = { ...patch, newSince: { ...newSince, [active]: undefined } }
    }
    set(patch)
    savePrefs(get())
  },

  notify: (profile, text, thread) => {
    const { bots, muted } = get()
    const bot = bots.find((b) => b.profile === profile)
    if (!bot || muted[profile]) return
    const body = text.trim() || 'Sent you a message'
    const id = ++toastId
    set({ notice: { id, profile, text: body.slice(0, 180), ...(thread ? { chat: thread.key, title: `${bot.name} · ${thread.title}` } : {}) } })
    setTimeout(() => get().notice?.id === id && set({ notice: undefined }), 5200)
    // A browser tab without Web Push still gets a system notification while hidden. The desktop app
    // and push-subscribed devices are notified by the hub instead.
    if (!isTauri() && !pushSubscribed && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        const n = new Notification(thread ? `${bot.name} · ${thread.title}` : bot.name, { body: body.slice(0, 180), tag: `groove-${thread?.key ?? profile}`, icon: bot.avatar ? hub.media(bot.avatar) : '/icon.svg' })
        n.onclick = () => {
          window.focus()
          openWhenListed(thread?.key ?? profile)
          n.close()
        }
      } catch {
        /* some mobile browsers only allow notifications from a service worker */
      }
    }
  },

  setMuted: async (profile, value) => {
    const muted = { ...get().muted, [profile]: value }
    get().set({ muted })
    try {
      await hub.rest('/api/notify/prefs', { muted })
    } catch (e) {
      get().say(`Notification setting not saved: ${(e as Error).message}`)
    }
  },

  say: (text) => {
    const id = ++toastId
    set({ toast: { id, text } })
    setTimeout(() => get().toast?.id === id && set({ toast: undefined }), 3200)
  },

  init: () => {
    hub.onConnection((state) => {
      set({ conn: state })
      if (state === 'open') syncReads()
      if (state === 'open' || state === 'demo') {
        // A (re)connected hub has fresh Hermes connections: every chat re-attaches before it can send.
        set({ chats: Object.fromEntries(Object.entries(get().chats).map(([k, c]) => [k, { ...c, loaded: false, status: c.status === 'opening' ? 'idle' : c.status }])) })
        void get().loadRoster().then(async () => {
          const active = get().active
          const profiles = get().bots.map((bot) => bot.profile)
          const ordered = active ? [active, ...profiles.filter((p) => p !== active)] : profiles
          const libraries = warmProfiles(ordered, loadLibrary)
          void warmProfiles(ordered, get().loadRoutines)
          const firstChat = active ? loadChat(active) : Promise.resolve()
          void warmProfiles(ordered, loadChat)
          await Promise.all([firstChat, libraries])
        }).finally(() => set({ startupReady: true }))
        void useThreads.getState().load()
        void get().loadModels()
        void get().loadHealth()
        void loadNotifyPrefs()
        void useApprovals.getState().load()
        sendPresence(true)
      }
    })
    hub.on(handleMessage)
    void hub.start()
    installPresence()
    const query = new URLSearchParams(location.search)
    const wanted = query.get('bot')
    if (wanted) {
      history.replaceState(history.state, '', location.pathname + location.hash)
      const thread = query.get('thread')
      openWhenListed(thread ? `${wanted}~${thread}` : wanted)
    }
    window.setInterval(() => {
      if (hub.isOpen && !hub.demo) {
        void get().loadHealth()
        void get().loadRoster()
        if (get().active) void get().loadRoutines(get().active)
      }
    }, 20000)
  },

  loadRoster: async () => {
    try {
      const data = await hub.rest<{ sections: string[]; bots: Bot[]; user?: { name?: string } }>('/api/roster')
      const prev = get()
      let active = data.bots.some((b) => b.profile === prev.active) ? prev.active : (data.bots.find((b) => b.featured) ?? data.bots[0])?.profile || ''
      // The app opens on Home: the main bot's chat with a fresh page and the greeting, like the iPhone (Owner,
      // 8 Dec 2026), not on the chat that was open last. Only the first roster of a visit; a link or a
      // notification that names a bot still opens that bot (openWhenListed runs after this).
      const home = !openedHome ? homeBot(data.bots) : undefined
      if (data.bots.length) openedHome = true
      if (home) active = home.profile
      set({ bots: data.bots, sections: data.sections, rosterError: undefined, active, userName: prev.userName || data.user?.name || '',
        ...(home && isPhoneLayout() ? { mobileView: 'chat' as const } : {}) })
    } catch (e) {
      set({ rosterError: (e as Error).message })
    }
  },

  loadHealth: async () => {
    try {
      set({ health: await hub.rest<Health>('/api/health') })
    } catch {
      /* surfaces in Settings */
    }
  },

  loadModels: async () => {
    try {
      set({ models: (await hub.rest<{ providers: ModelProvider[] }>('/api/models')).providers })
    } catch {
      /* picker shows what it has */
    }
  },

  openBot: async (profile) => {
    const { active, unread, newSince } = get()
    set({ active: profile, page: 'chat', relay: undefined, unread: { ...unread, [profile]: false }, mobileView: 'chat',
      ...(isPhoneLayout() ? { panelOpen: false, phoneDetail: 'home' } : {}),
      newSince: { ...newSince, [active]: active === profile || unread[active] ? newSince[active] : undefined } })
    savePrefs(get())
    void loadLibrary(profile).catch(() => {})
    await loadChat(profile)
  },

  send: async (profile, text, opts = {}, batch) => {
    const trimmed = text.trim()
    const files = opts.attachments ?? []
    if (!trimmed && !files.length) return
    if (!files.length && !isThreadKey(profile) && /^\/(new|reset)$/i.test(trimmed)) {
      set({ resetPending: profile })
      return
    }
    if (!files.length && get().resetPending === profile && /^\/(approve|cancel)$/i.test(trimmed)) {
      if (trimmed.toLowerCase() === '/approve') await get().confirmReset(profile)
      else set({ resetPending: undefined })
      return
    }
    let chat = get().chats[profile]
    if (!chat?.loaded) {
      await loadChat(profile)
      chat = get().chats[profile]
    }
    if (!chat?.sessionId) {
      patch(profile, (c) => ({ ...c, banner: { kind: 'offline', text: 'This bot is not connected yet. Check Settings → Computer.' } }))
      return
    }
    if (!files.length && /^\/(approve|deny)$/i.test(trimmed)) {
      try {
        const result = await hub.call(profileOf(profile), 'slash.exec', { session_id: chat.sessionId, command: trimmed.toLowerCase() })
        if (result?.output) get().say(result.output)
      } catch (e) {
        get().say(explain(e, profile))
      }
      return
    }
    if (!batch && !files.length && !get().replyTo[profile] && !trimmed.startsWith('/')) {
      const item: Item = { id: uid('u'), kind: 'user', text: trimmed, pending: true, ts: Date.now() / 1000 }
      patch(profile, (c) => ({ ...c, items: [...c.items, item] }))
      // While the bot is answering, the message joins that answer right away (steering).
      const steered = canSteer(chat) ? await steerTurn((m, p, t) => hub.call(profileOf(profile), m, p, t), get().chats[profile] ?? chat, trimmed) : null
      if (steered) {
        patch(profile, (c) => {
          const base = steered === 'redirected' ? endLiveBubble(c) : c
          return { ...base, items: base.items.map((i) => (i.id === item.id ? { ...i, pending: false, steered: true, steerSent: true } : i)) as Item[] }
        })
        return
      }
      queuedMessages.set(profile, [...(queuedMessages.get(profile) ?? []), { text: trimmed, opts, item }])
      scheduleSend(profile)
      return
    }
    const thread = isThreadKey(profile) ? threadOf(profile) : undefined
    if (thread && (thread.title === 'New thread' || thread.title === 'New task') && trimmed && chat.items.filter((i) => i.kind === 'user').length <= 1) {
      void useThreads.getState().update(profileOf(profile), thread.id, { title: trimmed, auto: true }).catch(() => {})
    }
    const reply = get().replyTo[profile]
    const item: Item = {
      id: uid('u'), kind: 'user', text: trimmed, pending: true, ts: Date.now() / 1000,
      reply: reply ? { name: reply.name, snippet: reply.snippet } : undefined,
      attachments: files.length ? files : undefined,
    }
    patch(profile, (c) => ({ ...c, items: batch ? c.items : [...c.items, item], status: 'sending', thinking: true, activity: 'Thinking', banner: undefined, sentAt: Date.now(), firstTokenMs: undefined }))
    get().set({ replyTo: { ...get().replyTo, [profile]: undefined }, drafts: { ...get().drafts, [profile]: '' } })
    try {
      const res = await hub.rest<{ tier: 'fast' | 'deep' | null; sessionId: string; model?: { provider: string; model: string }; thinking?: string; waitingFor?: string[] }>('/api/chat/send', {
        profile: profileOf(profile), sessionId: chat.sessionId, text: trimmed, tier: opts.tier, messages: batch && batch.length > 1 ? batch.map((message) => message.text) : undefined,
        attachments: files.map((f) => f.id), replyTo: reply ? { name: reply.name, snippet: reply.snippet } : undefined,
      })
      patch(profile, (c) => ({ ...c, tier: res.tier, sessionId: res.sessionId || c.sessionId, turnThinking: res.thinking,
        ...(res.waitingFor?.length ? { activity: `Waiting for the GPU (${res.waitingFor.join(', ')} is answering)` } : {}) }))
    } catch (e) {
      patch(profile, (c) => ({
        ...c, status: 'idle', thinking: false, activity: undefined,
        items: c.items.map((i) => (i.id === item.id || batch?.some((m) => m.item?.id === i.id) ? { ...i, pending: false } : i)) as Item[],
        banner: { kind: 'error', text: `Not sent: ${explain(e, profile)}` },
      }))
    }
  },

  confirmReset: async (profile) => {
    if (get().resetPending !== profile) return
    set({ resetPending: undefined })
    const chat = get().chats[profile]
    if (!chat?.sessionId || chat.status !== 'idle') {
      get().say('Wait until this chat is idle, then try /new again.')
      return
    }
    patch(profile, (c) => ({ ...c, status: 'opening' }))
    try {
      // The hub keeps the finished conversation in Hermes under an archived name and opens an empty
      // session titled "Bot Chat" (a plain reset loses that title, and with it bot-to-bot messaging).
      await hub.rest('/api/chat/new', { profile })
      get().set({ newSince: { ...get().newSince, [profile]: undefined }, unread: { ...get().unread, [profile]: false },
        replyTo: { ...get().replyTo, [profile]: undefined } })
      patch(profile, () => emptyChat(profile))
      await loadChat(profile)
    } catch (e) {
      patch(profile, (c) => ({ ...c, status: 'idle', banner: { kind: 'error', text: `Couldn't start a new chat: ${explain(e, profile)}` } }))
    }
  },

  stop: async (profile) => {
    const chat = get().chats[profile]
    if (!chat?.sessionId) return
    patch(profile, (c) => ({ ...c, status: 'stopping' }))
    try {
      await hub.call(profileOf(profile), 'session.interrupt', { session_id: chat.sessionId, execution_generation: chat.generation }, 30)
    } catch (e) {
      patch(profile, (c) => ({ ...c, status: c.status === 'stopping' ? 'streaming' : c.status, banner: { kind: 'error', text: `Stop failed: ${explain(e, profile)}` } }))
    }
  },

  answer: async (profile, itemId, choice) => {
    const chat = get().chats[profile]
    const item = chat?.items.find((i) => i.id === itemId)
    if (!chat?.sessionId || !item || item.kind !== 'approval') return
    const clarify = item.ask === 'clarify'
    const status = clarify ? 'answered' : choice === 'deny' ? 'denied' : 'allowed'
    patch(profile, (c) => ({ ...c, items: c.items.map((i) => (i.id === itemId ? { ...i, status, answer: choice } : i)) as Item[] }))
    try {
      await hub.call(profileOf(profile), clarify ? 'clarify.respond' : 'approval.respond', {
        session_id: chat.sessionId, prompt_id: item.promptId, execution_generation: item.generation ?? chat.generation,
        ...(clarify ? { answer: choice } : { choice }),
      })
    } catch (e) {
      patch(profile, (c) => ({ ...c, banner: { kind: 'error', text: `Answer not delivered: ${explain(e, profile)}` } }))
    }
  },

  react: async (profile, key, emoji, snippet) => {
    const map = { ...(get().reactions[profile] ?? {}) }
    const list = [...(map[key] ?? [])]
    const had = list.some((r) => r.emoji === emoji && r.actor === 'user')
    // One reaction of yours per message (like Grok): a new emoji replaces your old one; the same one removes it.
    map[key] = had ? list.filter((r) => !(r.emoji === emoji && r.actor === 'user'))
      : [...list.filter((r) => r.actor !== 'user'), { emoji, actor: 'user' }]
    set({ reactions: { ...get().reactions, [profile]: map } })
    try {
      await hub.rest('/api/reactions/toggle', { profile, key, emoji, snippet })
    } catch (e) {
      void get().loadReactions(profile)
      get().say(`Reaction not saved: ${(e as Error).message}`)
    }
  },

  deleteMessage: async (profile, key) => {
    const before = get().deleted[profile] ?? {}
    set({ deleted: { ...get().deleted, [profile]: { ...before, [key]: true } } })
    try {
      await hub.rest('/api/messages/delete', { profile, key })
    } catch (e) {
      set({ deleted: { ...get().deleted, [profile]: before } })
      get().say(`Not deleted: ${(e as Error).message}`)
    }
  },

  setReply: (profile, reply) => set({ replyTo: { ...get().replyTo, [profile]: reply } }),

  loadReactions: async (profile) => {
    try {
      const data = await hub.rest<{ reactions: Record<string, Reaction[]>; deleted?: string[] }>(`/api/reactions?profile=${encodeURIComponent(profile)}`)
      set({ reactions: { ...get().reactions, [profile]: data.reactions },
        deleted: { ...get().deleted, [profile]: Object.fromEntries((data.deleted ?? []).map((k) => [k, true as const])) } })
    } catch {
      /* none */
    }
  },

  loadRoutines: async (profile) => {
    try {
      const data = await hub.rest<{ routines: Routine[] }>(`/api/routines?profile=${encodeURIComponent(profile)}`)
      const previous = get().routines[profile]
      set({ routines: { ...get().routines, [profile]: data.routines } })
      if (previous && data.routines.some((r) => r.lastRun && r.lastRun !== previous.find((old) => old.id === r.id)?.lastRun)) {
        const current = get().chats[profile]
        if (current?.status === 'idle') await loadChat(profile, true)
      }
    } catch {
      /* keep last */
    }
  },

  toggleRoutine: async (profile, id, enabled) => {
    const data = await hub.rest<{ routines: Routine[] }>('/api/routines/toggle', { profile, id, enabled })
    set({ routines: { ...get().routines, [profile]: data.routines } })
  },

  loadSkills: async (profile) => {
    try {
      const data = await hub.rest<{ skills: Skill[] }>(`/api/skills?profile=${encodeURIComponent(profile)}`)
      set({ skills: { ...get().skills, [profile]: data.skills } })
    } catch {
      /* none */
    }
  },

  loadConnectors: async (profile) => {
    try {
      const data = await hub.rest<ConnectorsData>(`/api/connectors?profile=${encodeURIComponent(profile)}`)
      set({ connectors: { ...get().connectors, [profile]: data } })
    } catch {
      /* none */
    }
  },

  loadLibrary: (profile, refresh) => loadLibrary(profile, refresh),

  updateBot: async (profile, meta, description) => {
    set({ bots: get().bots.map((b) => (b.profile === profile ? { ...b, ...meta, ...(description !== undefined ? { description } : {}) } : b)) })
    await hub.rest('/api/bots', { profile, meta, ...(description !== undefined ? { description } : {}) })
  },

  setModels: async (profile, models) => {
    const before = get().bots
    const primary = (models.mode === 'deep' ? models.deep : models.fast) ?? models.fast
    set({ bots: before.map((b) => (b.profile === profile ? { ...b, models, model: { ...b.model, ...(primary ?? {}) } } : b)) })
    try {
      await hub.rest('/api/bots/models', { profile, models })
    } catch (e) {
      set({ bots: before })
      throw e
    }
  },

  setThinking: async (profile, level, tier) => {
    const saved = await hub.rest<{ note: string; level: import('../types').ThinkingLevel }>('/api/bots/thinking', { profile, level, tier })
    set((state) => ({ bots: state.bots.map((b) => b.profile !== profile ? b : tier
      ? { ...b, tierThinking: { ...b.tierThinking, [tier]: saved.level } }
      : { ...b, thinking: saved.level }) }))
    return saved.note
  },

  createBot: async (input) => {
    const res = await hub.rest<{ profile: string; warning?: string }>('/api/bots/new', input)
    await get().loadRoster()
    if (res.warning) get().say(res.warning)
    return res.profile
  },

  setSections: async (sections) => {
    set({ sections })
    await hub.rest('/api/sections', { sections })
  },
}))

function scheduleSend(profile: string) {
  window.clearTimeout(sendTimers.get(profile))
  if (!queuedMessages.get(profile)?.length) return
  sendTimers.set(profile, window.setTimeout(async () => {
    sendTimers.delete(profile)
    const state = useGroove.getState()
    if (!hub.isOpen || sending.has(profile) || state.chats[profile]?.status !== 'idle') return
    const batch = queuedMessages.get(profile)
    if (!batch?.length) return
    queuedMessages.delete(profile)
    sending.add(profile)
    try {
      await state.send(profile, batch.map((message) => message.text).join('\n\n'), batch.at(-1)?.opts, batch)
    } finally {
      sending.delete(profile)
      if (useGroove.getState().chats[profile]?.status === 'idle') scheduleSend(profile)
    }
  }, 1000))
}

const loadLibrary = createLibraryLoader(
  async (profile) => (await hub.rest<{ items: LibraryItem[] }>('/api/library?profile=' + encodeURIComponent(profile))).items,
  (profile, items) => useGroove.setState((state) => ({ library: { ...state.library, [profile]: items } })),
)

const chatLoads = new Map<string, Promise<void>>()
export function loadChat(profile: string, refresh = false): Promise<void> {
  const active = chatLoads.get(profile)
  if (active) return active
  const loading = fetchChat(profile, refresh).finally(() => chatLoads.delete(profile))
  chatLoads.set(profile, loading)
  return loading
}

async function fetchChat(key: string, refresh = false): Promise<void> {
  // `key` is the profile for the bot's chat, or a thread's key (lib/threads.ts); Hermes is asked by profile.
  const profile = profileOf(key)
  const thread = isThreadKey(key) ? threadOf(key) : undefined
  if (isThreadKey(key) && !thread) {
    await useThreads.getState().load()
    if (!threadOf(key)) return
  }
  return fetchSession(key, profile, thread ? thread.sessionId : threadOf(key)?.sessionId, refresh)
}

async function fetchSession(key: string, profile: string, threadSession: string | undefined, refresh: boolean): Promise<void> {
  const existing = useGroove.getState().chats[key]
  const own = !threadSession
  if (!refresh && existing?.loaded) { if (own) readVisible(profile); return }
  if (existing?.status === 'opening') return
  // A quiet refresh keeps the transcript on screen; only a first load shows the spinner.
  if (!existing?.items.length) patch(key, (c) => ({ ...c, status: 'opening' }))
  try {
    let stored: string | undefined = threadSession
    if (!stored) stored = (await hub.call(profile, 'session.list', { title: 'Bot Chat', include_hidden: true }, 30))?.sessions?.[0]?.id
    if (!stored) stored = (await hub.call(profile, 'session.create', { title: 'Bot Chat', hidden: true, follow_profile_config: true }, 60))?.stored_session_id
    // Only the newest turns come from the PC; older pages load as the reader scrolls up (lib/historyPages).
    const snap = await resumeTail((m, p, t) => hub.call(profile, m, p, t), stored!, existing?.loaded ? existing.rawRows : undefined)
    const history = itemsFromHistory(snap?.messages ?? [])
    const first = history.find((item) => item.ts !== undefined)?.ts
    // A thread asks for its own step lines; the bot's chat gets every one but its threads' (hub interim_view).
    const only = own ? '' : `&session=${encodeURIComponent(stored!)}`
    const steps = first === undefined ? [] : await hub.rest<{ interim?: { ts: number; text: string }[] }>(`/api/interim?profile=${encodeURIComponent(profile)}&since=${first - 5}${only}`)
      .then((d) => d.interim ?? []).catch(() => [])
    const items = mergeInterim(history, steps)
    const latest = latestReply(history)
    const previous = own ? chatReads.snapshot(profile, latest) : undefined
    if (own && previous !== undefined && latest > previous && !isChatVisible(useGroove.getState(), profile) &&
        chatReads.received(profile, latest)) {
      const state = useGroove.getState()
      state.set({ unread: { ...state.unread, [profile]: true }, newSince: { ...state.newSince, [profile]: state.newSince[profile] ?? previous } })
    }
    const inflight = snap?.inflight
    if (inflight?.streaming && inflight.assistant) items.push({ id: uid('a'), kind: 'assistant', text: inflight.assistant, streaming: true })
    patch(key, (c) => {
      const merged = reconcile(c.items, items)
      return restorePrompts({
        ...c, storedId: stored, sessionId: snap?.session_id ?? stored, generation: snap?.execution_generation, loaded: true, ...pagingOf(snap),
        status: snap?.running ? (c.status === 'streaming' || c.status === 'thinking' ? c.status : 'thinking') : 'idle',
        thinking: Boolean(snap?.running), activity: snap?.running ? c.activity ?? 'Working' : undefined, items: merged,
        liveId: inflight?.streaming ? merged.find((item) => item.kind === 'assistant' && item.streaming)?.id : undefined, banner: undefined,
      }, snap?.prompts)
    })
    if (own) readVisible(profile)
    scheduleSend(key)
  } catch (e) {
    patch(key, (c) => ({ ...c, status: 'idle', banner: { kind: 'offline', text: explain(e, profile) } }))
  }
  if (own) void useGroove.getState().loadReactions(profile)
}

function patch(profile: string, fn: (c: ChatState) => ChatState) {
  const s = useGroove.getState()
  useGroove.setState({ chats: { ...s.chats, [profile]: fn(s.chats[profile] ?? emptyChat(profile)) } })
}

function explain(e: unknown, key: string): string {
  const profile = profileOf(key)
  if (e instanceof HubError) {
    const m = e.rpc.message
    if (m === 'hub_offline' || m === 'hub_disconnected') return 'The Ghost Bot hub on this PC is not reachable.'
    if (m === 'timeout') return 'Hermes did not answer in time.'
    if (/Gateway (inaccessible|unavailable|could not start)|profile_parked|service_identity/i.test(m))
      return `Hermes is not serving ${profile} right now. Start the Hermes gateway (${m}).`
    return humanError(m)
  }
  return humanError((e as Error)?.message ?? String(e))
}

const chatReads = new ChatReads(
  (profile, through) => hub.rest('/api/chat/reads', { profile, through }),
  (profile) => {
    const s = useGroove.getState()
    if (s.unread[profile]) s.set({ unread: { ...s.unread, [profile]: false }, newSince: { ...s.newSince, [profile]: undefined } })
  },
)

function syncReads() {
  if (hub.demo) return
  void hub.rest<{ reads: Record<string, number> }>('/api/chat/reads').then((data) => {
    for (const [profile, through] of Object.entries(data.reads)) chatReads.receipt(profile, through)
  }).catch(() => {})
}

function readVisible(profile: string) {
  const chat = useGroove.getState().chats[profile]
  if (!chat?.loaded || !isChatVisible(useGroove.getState(), profile) || hub.demo) return
  void chatReads.mark(profile)
}

const WORKFLOW_KEEP_S = 15 * 60

export interface LiveWorkflowRun {
  id: string; name: string; lead?: string; only?: string; state: string; started: number; finished?: number
  steps: Record<string, { state: string; bot?: string; started?: number; finished?: number }>
}

function handleMessage(msg: HubMessage) {
  if (msg.type === 'chat-read') {
    chatReads.receipt(msg.profile, msg.through)
    return
  }
  const s = useGroove.getState()
  if (msg.type === 'workflow.run') {
    const run = msg.run as LiveWorkflowRun
    if (!run?.id || run.only) return
    const now = Date.now() / 1000
    // Finished runs stay until the lead's report is in its chat (the chat drops them then), at most 15 minutes.
    const kept = Object.fromEntries(Object.entries(s.workflowRuns).filter(([, r]) => !r.finished || now - r.finished < WORKFLOW_KEEP_S))
    useGroove.setState({ workflowRuns: { ...kept, [run.id]: run } })
    return
  }
  if (msg.type === 'preview') {
    // The newest message in a bot's chat, sent by the hub as it happens, for the chat list row.
    const st = useGroove.getState()
    if (st.bots.some((b) => b.profile === msg.profile && (b.lastActive ?? 0) <= msg.lastActive)) {
      useGroove.setState({ bots: st.bots.map((b) => (b.profile === msg.profile ? { ...b, preview: msg.preview, lastActive: msg.lastActive } : b)) })
    }
    return
  }
  if (msg.type === 'roster') {
    void s.loadRoster()
    return
  }
  if (msg.type === 'threads') {
    void useThreads.getState().load()
    return
  }
  if (msg.type === 'link') {
    if (msg.state === 'connected' && s.chats[msg.profile]?.banner?.kind === 'offline') {
      patch(msg.profile, (c) => ({ ...c, loaded: false, banner: undefined }))
      void (s.active === msg.profile ? s.openBot(msg.profile) : loadChat(msg.profile))
    }
    void s.loadHealth()
    return
  }
  if (msg.type === 'notify') {
    if (msg.thread) {
      // A thread's answer (KHA-77): a banner unless that thread is on screen. The bot's own chat stays read.
      const key = `${msg.profile}~${msg.thread}`
      const thread = threadOf(key)
      if (!(isChatVisible(s, msg.profile) && s.chatTab[msg.profile] === key)) s.notify(msg.profile, msg.body, { key, title: thread?.title ?? 'Thread' })
      return
    }
    if (!isChatVisible(s, msg.profile) && msg.profile !== boxShowing && (msg.ts == null || chatReads.received(msg.profile, msg.ts))) {
      s.set({ unread: { ...s.unread, [msg.profile]: true } })
      s.notify(msg.profile, msg.body)
    }
    scheduleRefresh(msg.profile, 100)
    return
  }
  if (msg.type === 'notify-prefs') {
    void loadNotifyPrefs()
    return
  }
  if (msg.type === 'open-bot') {
    void s.openBot(msg.profile)
    return
  }
  if (msg.type === 'deleted') {
    const key = msg.key
    if (key) useGroove.setState({ deleted: { ...s.deleted, [msg.profile]: { ...(s.deleted[msg.profile] ?? {}), [key]: true } } })
    return
  }
  if (msg.type === 'reaction') {
    // Applied as sent, from any device or bot (before, a reaction made on the phone only showed here after a reload).
    const map = { ...(s.reactions[msg.profile] ?? {}) }
    const list = (map[msg.key] ?? []).filter((r) => !(r.emoji === msg.emoji && r.actor === msg.actor))
    map[msg.key] = msg.on ? [...list, { emoji: msg.emoji, actor: msg.actor }] : list
    useGroove.setState({ reactions: { ...s.reactions, [msg.profile]: map } })
    return
  }
  if (useApprovals.getState().receive(msg)) return
  if (msg.type === 'request') {
    // The hub answers approvals itself (Approve / Deny cards, approvals.py). An older hub still forwards them: leave
    // those open rather than decline, which would make Hermes cancel the bot's action.
    if (msg.frame.method === 'approval') return
    // A code, a login to save or a password for the vault: shown as a secure card in that bot's chat.
    const ask = secureAsk(msg.profile, msg.frame)
    if (!ask) {
      hub.reply(msg.profile, { jsonrpc: '2.0', id: msg.frame.id, error: { code: -32601, message: 'not supported by Ghost Bot yet' } })
      return
    }
    const st = useGroove.getState()
    if (st.asks.some((a) => a.id === ask.id)) return
    useGroove.setState({ asks: [...st.asks.filter((a) => a.status === 'open' || Date.now() - a.at < 600_000), ask] })
    if (!isChatVisible(st, msg.profile)) {
      useGroove.setState({ unread: { ...st.unread, [msg.profile]: true } })
      st.notify(msg.profile, ask.title)
    }
    return
  }
  if (msg.type === 'signin') {
    const st = useGroove.getState()
    useGroove.setState({ signins: upsertSignIn(st.signins, { ...msg, at: msg.at * 1000 }) })
    return
  }
  if (msg.type === 'request-done') {
    const st = useGroove.getState()
    useGroove.setState({ asks: st.asks.map((a) => (a.id === msg.id && a.status === 'open' ? { ...a, status: 'sent' } : a)) })
    return
  }
  if (msg.type === 'event' && msg.event?.type === 'request.cancel') {
    const id = String((msg.event.payload as { id?: unknown } | undefined)?.id ?? '')
    const st = useGroove.getState()
    useGroove.setState({ asks: st.asks.map((a) => (a.id === id && a.status === 'open' ? { ...a, status: 'withdrawn' } : a)) })
    return
  }
  if (msg.type !== 'event') return
  const ev = msg.event
  const profile = msg.profile
  // An event from one of the bot's task threads goes to that thread's chat (lib/threads.ts).
  const threadKey = ev.session_id ? Object.keys(s.chats).find((k) => isThreadKey(k) && profileOf(k) === profile && s.chats[k]?.sessionId === ev.session_id) : undefined
  if (threadKey) {
    applyThreadEvent(threadKey, ev)
    return
  }
  const chat = s.chats[profile]
  const mine = chat?.sessionId && ev.session_id === chat.sessionId
  const visible = isChatVisible(s, profile)
  if (mine && ev.type === 'message.start' && !visible && !s.unread[profile]) {
    const last = chat.items.slice().reverse().find((item) => item.kind === 'user' || item.kind === 'assistant' || item.kind === 'incoming')
    s.set({ newSince: { ...s.newSince, [profile]: last?.ts ?? 0 } })
  }
  if (ev.type === 'message.complete' && ev.session_id) {
    scheduleRefresh(profile, 150)
    if (!mine) void s.loadRoster()
  }
  if (!mine) return
  const before = chat!
  const after = applyEvent(before, ev)
  useGroove.setState({ chats: { ...useGroove.getState().chats, [profile]: after } })
  if (ev.type === 'message.complete') {
    void s.loadRoutines(profile)
    scheduleSend(profile)
    checkSteers(profile)
    const text = previewOf(after)
    if (text) useGroove.setState({ bots: useGroove.getState().bots.map((b) => (b.profile === profile ? { ...b, preview: text.slice(0, 120), lastActive: Date.now() / 1000 } : b)) })
    // A turn this device started is already complete from its live events, so the transcript stays as it is.
    patch(profile, (c) => ({ ...c, foreignTurn: false }))
  }
}

function applyThreadEvent(key: string, ev: HermesEvent) {
  const chats = useGroove.getState().chats
  useGroove.setState({ chats: { ...chats, [key]: applyEvent(chats[key]!, ev) } })
  if (ev.type === 'message.complete') {
    scheduleRefresh(key, 150)
    scheduleSend(key)
    checkSteers(key)
    patch(key, (c) => ({ ...c, foreignTurn: false }))
  }
}

/** The page of the chat before what is loaded, put on top. `all` loads everything left (search, reply jumps). */
export async function loadOlderHistory(profile: string, all = false): Promise<void> {
  const chat = useGroove.getState().chats[profile]
  if (!chat?.loaded || !chat.older || chat.loadingOlder) return
  patch(profile, (c) => ({ ...c, loadingOlder: true }))
  try {
    const steps = (since: number) => isThreadKey(profile) ? Promise.resolve([]) : hub.rest<{ interim?: { ts: number; text: string }[] }>(`/api/interim?profile=${encodeURIComponent(profile)}&since=${since}`).then((d) => d.interim ?? [])
    const got = await withOlderPage((m, p, t) => hub.call(profileOf(profile), m, p, t), steps, chat, all ? 1_000_000 : undefined)
    patch(profile, (c) => (got ? applyOlderPage(c, got) : { ...c, loadingOlder: false }))
  } catch {
    patch(profile, (c) => ({ ...c, loadingOlder: false }))
  }
}

/** A message added to an answer must reach the bot. A few seconds after the answer ends (time for Hermes to
 *  start a turn of its own with it), reload the transcript; anything still missing is sent as a normal message. */
const steerChecks = new Map<string, number>()
function checkSteers(profile: string) {
  window.clearTimeout(steerChecks.get(profile))
  if (!lostSteers(useGroove.getState().chats[profile]).length) return
  steerChecks.set(profile, window.setTimeout(async () => {
    steerChecks.delete(profile)
    if (!lostSteers(useGroove.getState().chats[profile]).length) return
    await loadChat(profile, true)
    patch(profile, (c) => withoutDeliveredSteers(c))
    const lost = lostSteers(useGroove.getState().chats[profile])
    if (!lost.length) return
    const ids = new Set(lost.map((i) => i.id))
    patch(profile, (c) => ({ ...c, items: c.items.map((i) => (ids.has(i.id) && i.kind === 'user' ? { ...i, steerSent: false, steered: false, pending: true } : i)) as Item[] }))
    queuedMessages.set(profile, [...(queuedMessages.get(profile) ?? []), ...lost.map((item) => ({ text: item.text, opts: {}, item }))])
    scheduleSend(profile)
  }, 4000))
}

const refreshTimers = new Map<string, number>()
function scheduleRefresh(profile: string, delay: number) {
  window.clearTimeout(refreshTimers.get(profile))
  refreshTimers.set(profile, window.setTimeout(() => {
    refreshTimers.delete(profile)
    const chat = useGroove.getState().chats[profile]
    if (chat?.loaded && chat.status === 'idle') void loadChat(profile, true)
    else if (chat?.loaded) scheduleRefresh(profile, 1500)
  }, delay))
}

/** Opens a bot's chat once the bot list has it. A thread's chat key ("profile~id") opens that thread (KHA-77). */
export function openWhenListed(key: string, tries = 40) {
  const profile = profileOf(key)
  const s = useGroove.getState()
  if (s.bots.some((b) => b.profile === profile)) {
    if (key !== profile) s.set({ chatTab: { ...s.chatTab, [profile]: key } })
    void s.openBot(profile)
  } else if (tries > 0) setTimeout(() => openWhenListed(key, tries - 1), 300)
}

let pushSubscribed = false
export async function loadNotifyPrefs() {
  if (hub.demo) return
  try {
    const data = await hub.rest<{ muted: Record<string, boolean>; devices: { endpoint: string }[] }>('/api/notify')
    useGroove.setState({ muted: data.muted })
    if ('serviceWorker' in navigator && window.isSecureContext) {
      const reg = await navigator.serviceWorker.getRegistration()
      const sub = await reg?.pushManager?.getSubscription()
      pushSubscribed = Boolean(sub && data.devices.some((d) => d.endpoint === sub.endpoint))
    }
  } catch {
    /* an older hub has no notification settings */
  }
}

/** The bot whose answer the Ask box is showing (lib/boxAnswer.ts), or ''. That answer is on screen like an open
 * chat, so neither the hub nor this window alerts about it a second time. */
let boxShowing = ''
export function setBoxShowing(profile: string) {
  if (boxShowing === profile) return
  boxShowing = profile
  sendPresence(true)
}

/** Tell the hub what this device shows, so it can skip notifications for a chat already on screen. */
let pushEndpoint: string | undefined
let presenceKey = ''
function sendPresence(force = false) {
  const s = useGroove.getState()
  const phone = isPhoneLayout()
  const device = isTauri() ? (/iPhone|iPad|iPod/.test(navigator.userAgent) ? 'phone' : 'desktop') : phone ? 'phone' : 'web'
  const view = s.page === 'chat' && !s.relay && (s.mobileView === 'chat' || !phone) ? 'chat' : 'other'
  const info = { device, visible: !document.hidden, focused: document.hasFocus(), profile: s.active, view, box: boxShowing, pushEndpoint }
  const key = JSON.stringify(info)
  if (!force && key === presenceKey) return
  presenceKey = key
  hub.send({ type: 'presence', ...info })
}
function installPresence() {
  const update = () => sendPresence()
  const wake = () => {
    sendPresence()
    const s = useGroove.getState()
    if (!document.hidden && s.active && hub.isOpen) scheduleRefresh(s.active, 50)
  }
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('focus', wake)
  window.addEventListener('blur', update)
  window.addEventListener('pageshow', wake)
  const refreshSubscription = () => {
    void currentSubscription().then((sub) => {
      pushEndpoint = sub?.endpoint
      sendPresence(true)
    }).catch(() => {})
  }
  window.addEventListener('focus', () => readVisible(useGroove.getState().active))
  document.addEventListener('visibilitychange', () => readVisible(useGroove.getState().active))
  window.addEventListener('groove:push-changed', refreshSubscription)
  refreshSubscription()
  useGroove.subscribe((state, prev) => {
    if (state.active !== prev.active || state.page !== prev.page || state.mobileView !== prev.mobileView || state.relay !== prev.relay) update()
  })
  window.setInterval(() => sendPresence(true), 30000)
}

function isChatVisible(state: State, profile: string) {
  return state.active === profile && state.page === 'chat' && !state.relay && !document.hidden &&
    (state.mobileView === 'chat' || !window.matchMedia('(max-width: 720px)').matches)
}

export { messageKey, plain }
