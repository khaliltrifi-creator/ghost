import { ChatReads, latestReply } from '@shared/lib/chatReads'
/**
 * App state for the iPhone app. The chat rules themselves (history parsing, live event reducer,
 * reconcile, split bubbles, error wording) are imported from the web/PC app's lib/chat.ts, so a
 * fix there fixes both apps. This file only wires them to the phone's hub client.
 */
import { create } from 'zustand'
import { AppState } from 'react-native'
import { applyOlderPage, pagingOf, resumeTail, withOlderPage } from '@shared/lib/historyPages'
import { applyEvent, canSteer, endLiveBubble, humanError, itemsFromHistory, lostSteers, withoutDeliveredSteers, mergeInterim, previewOf, reconcile, restorePrompts, steerTurn, uid } from '@shared/lib/chat'
import { createLibraryLoader } from '@shared/lib/library'
import { warmProfiles } from '@shared/lib/startup'
import { homeBot } from '@shared/lib/home'
import { Image } from 'expo-image'
import type { Attachment, Bot, ChatState, Item, LibraryItem, ModelPolicy, ModelProvider, ModelTier, Reaction, ReplyRef } from '@shared/types'
import { hub, HubError, type ConnState, type HubMessage } from './hub'
import { secureAsk, secureReply, type SecureAsk, type SignInCard, upsertSignIn } from '@shared/lib/secure'
import { useApprovals } from './approvals'
import { isThreadKey, isUnnamed, profileOf, threadOf, useThreads } from './threads'

type QueuedMessage = { text: string; item: Item; attachments?: Attachment[]; reply?: ReplyRef }
const queued = new Map<string, QueuedMessage[]>()
const sendTimers = new Map<string, ReturnType<typeof setTimeout>>()
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
const sending = new Set<string>()

interface State {
  conn: ConnState
  bots: Bot[]
  sections: string[]
  library: Record<string, LibraryItem[]>
  loadLibrary: (profile: string, refresh?: boolean) => Promise<LibraryItem[]>
  rosterError?: string
  startupReady: boolean
  userName: string
  /** The chat on screen, or '' on the roster. */
  open: string
  chats: Record<string, ChatState>
  unread: Record<string, boolean>
  /** Emoji on messages, per chat and message key (stored on the PC, same as the PC app). */
  reactions: Record<string, Record<string, Reaction[]>>
  /** Messages deleted from a chat (by message key), hidden on every device. */
  deleted: Record<string, Record<string, true>>
  /** Secure asks from Hermes waiting for an answer (codes, logins), newest last. Never kept on disk. */
  asks: SecureAsk[]
  /** Sign-in cards bots started (botctl signin), from the last hour. */
  signins: SignInCard[]
  answerAsk: (id: string, value: string | null) => void
  deleteMessage: (profile: string, key: string) => Promise<void>
  /** Files and text from the share sheet, waiting in a bot's composer until it opens. */
  /** Something for a bot's composer: files already on the PC, files still on the phone (`picks`, uploaded by the
   *  composer) and text added after what is already typed. */
  /** A voice recording is running: the main screen doesn't page sideways meanwhile (KHA-52). */
  recording: boolean
  shared: Record<string, { files: Attachment[]; picks?: { uri: string; name: string; mime: string }[]; text: string } | undefined>
  shareTo: (profile: string, files: Attachment[], text: string, picks?: { uri: string; name: string; mime: string }[]) => void
  react: (profile: string, key: string, emoji: string, snippet: string) => Promise<void>
  loadReactions: (profile: string) => Promise<void>
  /** The message the next one answers (from Reply or a swipe), shown above the composer. */
  replyTo: Record<string, (ReplyRef & { key: string }) | undefined>
  setReply: (profile: string, reply?: ReplyRef & { key: string }) => void
  markUnread: (profile: string) => void
  markRead: (profile: string) => void
  init: () => void
  loadRoster: () => Promise<void>
  openChat: (profile: string) => void
  closeChat: (profile: string) => void
  send: (profile: string, text: string, attachments?: Attachment[]) => void
  stop: (profile: string) => Promise<void>
  answer: (profile: string, itemId: string, choice: string) => Promise<void>
  createBot: (input: { name: string; color: string; shape: string; role?: string; description?: string; section?: string | null; model?: { provider: string; model: string } }) => Promise<string>
  pair: (link: string) => Promise<void>
  forget: () => Promise<void>
  setUserName: (name: string) => Promise<void>
  /** /new: archive the finished conversation on the PC and open an empty one. */
  newChat: (profile: string) => Promise<void>
  /** Name, look and (when given) the bot's job, which the PC writes into its SOUL.md. */
  updateBot: (profile: string, meta: Partial<Pick<Bot, 'name' | 'role' | 'color' | 'shape' | 'featured' | 'hidden' | 'chatAccent'>>, description?: string) => Promise<void>
  /** Every model the PC can run (Ollama, cloud providers…), refreshed when a model sheet opens. */
  models: ModelProvider[]
  loadModels: () => Promise<void>
  /** Which model a bot uses. The PC saves it in the bot's own config straight away. */
  setModels: (profile: string, models: ModelPolicy) => Promise<void>
  setThinking: (profile: string, level: string, tier?: ModelTier) => Promise<string>
}

export const emptyChat = (profile: string): ChatState => ({ profile, loaded: false, status: 'idle', items: [], thinking: false, deliveries: {} })

let started = false

export const useGroove = create<State>()((set, get) => ({
  conn: 'connecting',
  startupReady: false,
  library: {},
  loadLibrary: (profile, refresh) => loadLibrary(profile, refresh),
  bots: [],
  sections: [],
  userName: '',
  open: '',
  chats: {},
  unread: {},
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
  shared: {},
  recording: false,
  replyTo: {},
  models: [],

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
      patch(profile, (c) => ({ ...c, banner: { kind: 'error', text: `Reaction not saved: ${explain(e, profile)}` } }))
    }
  },

  loadReactions: async (profile) => {
    try {
      const data = await hub.rest<{ reactions: Record<string, Reaction[]>; deleted?: string[] }>(`/api/reactions?profile=${encodeURIComponent(profile)}`)
      set({ reactions: { ...get().reactions, [profile]: data.reactions ?? {} },
        deleted: { ...get().deleted, [profile]: Object.fromEntries((data.deleted ?? []).map((k) => [k, true as const])) } })
    } catch {
      /* an older hub: no reactions */
    }
  },

  shareTo: (profile, files, text, picks) => set({ shared: { ...get().shared, [profile]: { files, text, picks } } }),

  deleteMessage: async (profile, key) => {
    const before = get().deleted[profile] ?? {}
    set({ deleted: { ...get().deleted, [profile]: { ...before, [key]: true } } })
    try {
      await hub.rest('/api/messages/delete', { profile, key })
    } catch (e) {
      set({ deleted: { ...get().deleted, [profile]: before } })
      patch(profile, (c) => ({ ...c, banner: { kind: 'error', text: `Not deleted: ${explain(e, profile)}` } }))
    }
  },

  setReply: (profile, reply) => set({ replyTo: { ...get().replyTo, [profile]: reply } }),

  markUnread: (profile) => set({ unread: { ...get().unread, [profile]: true } }),
  markRead: (profile) => {
    set({ unread: { ...get().unread, [profile]: false } })
    void chatReads.mark(profile)
  },

  init: () => {
    if (started) return
    started = true
    // Tell the PC when this app is on screen, so it doesn't also send an ntfy alert for what you're reading.
    const presence = () => hub.send({ type: 'presence', device: 'phone-native', visible: AppState.currentState === 'active', focused: AppState.currentState === 'active', profile: get().open, view: get().open ? 'chat' : 'other' })
    AppState.addEventListener('change', (state) => {
      presence()
      if (state === 'active') readVisible(get().open)
    })
    // iOS can suspend the app before a last "not visible" goes out, so the PC only trusts a fresh one.
    setInterval(() => { if (AppState.currentState === 'active') presence() }, 20_000)
    useGroove.subscribe((s, prev) => { if (s.open !== prev.open) presence() })
    hub.onConnection((state) => {
      if (state === 'open') presence()
      set({ conn: state })
      if (state === 'open') syncReads()
      if (state === 'open') void useApprovals.getState().load()
      if (state === 'open' || state === 'demo') void useThreads.getState().load()
      if (state === 'open' || state === 'demo') {
        // A (re)connected hub has fresh Hermes connections: every chat re-attaches before it can send.
        set({ chats: Object.fromEntries(Object.entries(get().chats).map(([k, c]) => [k, { ...c, loaded: false, status: c.status === 'opening' ? 'idle' : c.status }])) })
        void get().loadRoster().then(async () => {
          const bots = get().bots
          // What the first screen shows is ready before the loading logo goes (Owner, 8 Dec 2026: the main bot's
          // picture and its chat were still loading after the logo): Home's chat (or the chat a link opened) and
          // every bot's picture. The other chats and the Libraries follow in the background.
          const first = [...new Set([get().open, homeBot(bots)?.profile].filter((p): p is string => !!p))]
          const ordered = [...first, ...bots.map((bot) => bot.profile).filter((p) => !first.includes(p))]
          const chats = warmProfiles(ordered, loadChat)
          void chats.then(() => warmProfiles(ordered, loadLibrary))
          await Promise.all([...first.map((p) => loadChat(p)), prefetchAvatars(bots)])
        }).finally(() => set({ startupReady: true }))
        void get().loadModels().catch(() => {})
      }
    })
    hub.on(handleMessage)
    void hub.start()
    setInterval(() => {
      if (hub.isOpen && !hub.demo && AppState.currentState === 'active') void get().loadRoster()
    }, 20000)
  },

  loadRoster: async () => {
    try {
      const data = await hub.rest<{ sections: string[]; bots: Bot[]; user?: { name?: string } }>('/api/roster')
      set({ bots: data.bots, sections: data.sections, rosterError: undefined, userName: get().userName || data.user?.name || '' })
    } catch (e) {
      set({ rosterError: (e as Error).message })
    }
  },

  openChat: (profile) => {
    // `profile` is a chat key: a thread's ("dana~id") opens that thread; unread marks and the Library are the bot's.
    set({ open: profile, ...(isThreadKey(profile) ? {} : { unread: { ...get().unread, [profile]: false } }) })
    void loadLibrary(profileOf(profile)).catch(() => {})
    void loadChat(profile)
  },

  closeChat: (profile) => {
    if (get().open === profile) set({ open: '' })
  },

  send: (profile, text, attachments = []) => {
    const trimmed = text.trim()
    if (!trimmed && !attachments.length) return
    // Messages typed while the bot is busy, or in quick succession, go out together as one turn,
    // each kept as its own bubble (same rule as the PC app).
    // While the bot is answering, a plain text message joins that answer right away (steering).
    const replyTo = get().replyTo[profile]
    const reply = replyTo ? { name: replyTo.name, snippet: replyTo.snippet } : undefined
    const item: Item = { id: uid('u'), kind: 'user', text: trimmed, pending: true, ts: Date.now() / 1000, attachments: attachments.length ? attachments : undefined, reply }
    patch(profile, (c) => ({ ...c, items: [...c.items, item] }))
    if (replyTo) set({ replyTo: { ...get().replyTo, [profile]: undefined } })
    const chat = get().chats[profile]
    // A thread's first message names it until the hub's short title comes (KHA-75, KHA-78), as on the Mac.
    const thread = isThreadKey(profile) ? threadOf(profile) : undefined
    if (thread && isUnnamed(thread.title) && trimmed && (chat?.items ?? []).filter((i) => i.kind === 'user').length === 0) {
      void useThreads.getState().update(profileOf(profile), thread.id, { title: trimmed, auto: true }).catch(() => {})
    }
    const queue = () => {
      queued.set(profile, [...(queued.get(profile) ?? []), { text: trimmed, item, attachments, reply }])
      scheduleSend(profile)
    }
    if (attachments.length || reply || trimmed.startsWith('/') || !canSteer(chat)) return queue()
    void steerTurn((m, p, t) => hub.call(profileOf(profile), m, p, t), chat!, trimmed).then((steered) => {
      if (!steered) return queue()
      patch(profile, (c) => {
        const base = steered === 'redirected' ? endLiveBubble(c) : c
        return { ...base, items: base.items.map((i) => (i.id === item.id ? { ...i, pending: false, steered: true, steerSent: true } : i)) as Item[] }
      })
    })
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

  createBot: async (input) => {
    const res = await hub.rest<{ profile: string; warning?: string }>('/api/bots/new', { role: '', description: '', section: null, ...input })
    await get().loadRoster()
    return res.profile
  },

  pair: async (link) => {
    await hub.pair(link)
    chatReads.reset()
    set({ chats: {}, bots: [], unread: {} })
  },

  forget: async () => {
    await hub.forget()
    chatReads.reset()
    set({ chats: {}, unread: {} })
  },

  newChat: async (profile) => {
    const chat = get().chats[profile]
    if (chat && chat.status !== 'idle') throw new Error('Wait until this chat is idle, then try again.')
    patch(profile, (c) => ({ ...c, status: 'opening' }))
    try {
      await hub.rest('/api/chat/new', { profile })
      patch(profile, () => emptyChat(profile))
      set({ unread: { ...get().unread, [profile]: false } })
      await loadChat(profile)
    } catch (e) {
      patch(profile, (c) => ({ ...c, status: 'idle', banner: { kind: 'error', text: `Couldn't start a new chat: ${explain(e, profile)}` } }))
    }
  },

  updateBot: async (profile, meta, description) => {
    const before = get().bots
    set({ bots: before.map((b) => (b.profile === profile ? { ...b, ...meta, ...(description !== undefined ? { description } : {}) } : b)) })
    try {
      await hub.rest('/api/bots', { profile, meta, ...(description !== undefined ? { description } : {}) })
    } catch (e) {
      set({ bots: before })
      throw e
    }
  },

  loadModels: async () => {
    const res = await hub.rest<{ providers: ModelProvider[] }>('/api/models')
    set({ models: res.providers ?? [] })
  },

  setThinking: async (profile, level, tier) => {
    const saved = await hub.rest<{ note: string; level: import('@shared/types').ThinkingLevel }>('/api/bots/thinking', { profile, level, tier })
    set((state) => ({ bots: state.bots.map((b) => b.profile !== profile ? b : tier
      ? { ...b, tierThinking: { ...b.tierThinking, [tier]: saved.level } }
      : { ...b, thinking: saved.level }) }))
    return saved.note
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

  setUserName: async (name) => {
    const clean = name.trim().slice(0, 60)
    if (!clean) return
    set({ userName: clean })
    await hub.rest('/api/user', { name: clean })
  },
}))

function patch(profile: string, fn: (c: ChatState) => ChatState) {
  const s = useGroove.getState()
  useGroove.setState({ chats: { ...s.chats, [profile]: fn(s.chats[profile] ?? emptyChat(profile)) } })
}

function explain(e: unknown, key: string): string {
  const profile = profileOf(key)
  if (e instanceof HubError) {
    const m = e.rpc.message
    if (m === 'hub_offline' || m === 'hub_disconnected') return 'The Ghost Bot hub on your PC is not reachable.'
    if (m === 'timeout') return 'Hermes did not answer in time.'
    if (/Gateway (inaccessible|unavailable|could not start)|profile_parked|service_identity/i.test(m))
      return `Hermes is not serving ${profile} right now. Start the Hermes gateway (${m}).`
    return humanError(m)
  }
  return humanError((e as Error)?.message ?? String(e))
}

const loadLibrary = createLibraryLoader(
  async (profile) => (await hub.rest<{ items: LibraryItem[] }>('/api/library?profile=' + encodeURIComponent(profile))).items,
  (profile, items) => useGroove.setState((state) => ({ library: { ...state.library, [profile]: items } })),
)

/** Bots' pictures into the image cache, so they are drawn at once instead of popping in after the loader. */
function prefetchAvatars(bots: Bot[]): Promise<unknown> {
  const urls = bots.filter((bot) => bot.avatar && !bot.hidden).map((bot) => hub.media(bot.avatar!))
  return urls.length ? Image.prefetch(urls, 'memory-disk').catch(() => false) : Promise.resolve()
}

const chatLoads = new Map<string, Promise<void>>()
function loadChat(profile: string, refresh = false): Promise<void> {
  const active = chatLoads.get(profile)
  if (active) return active
  const loading = fetchChat(profile, refresh).finally(() => chatLoads.delete(profile))
  chatLoads.set(profile, loading)
  return loading
}

async function fetchChat(key: string, refresh = false): Promise<void> {
  // `key` is the profile for the bot's chat, or a thread's key (lib/threads.ts); Hermes is asked by profile.
  if (!isThreadKey(key)) return fetchSession(key, undefined, refresh)
  if (!threadOf(key)) await useThreads.getState().load()
  const thread = threadOf(key)
  if (!thread) return
  return fetchSession(key, thread.sessionId, refresh)
}

async function fetchSession(profile: string, threadSession: string | undefined, refresh: boolean): Promise<void> {
  // `profile` here is the chat key; `bot` is who Hermes is asked through.
  const bot = profileOf(profile)
  const own = !threadSession
  const existing = useGroove.getState().chats[profile]
  if (!refresh && existing?.loaded) { if (own) readVisible(profile); return }
  if (existing?.status === 'opening') return
  if (!existing?.items.length) patch(profile, (c) => ({ ...c, status: 'opening' }))
  try {
    let stored: string | undefined = threadSession
    if (!stored) stored = (await hub.call(bot, 'session.list', { title: 'Bot Chat', include_hidden: true }, 30))?.sessions?.[0]?.id
    if (!stored) stored = (await hub.call(bot, 'session.create', { title: 'Bot Chat', hidden: true, follow_profile_config: true }, 60))?.stored_session_id
    // Only the newest turns come from the PC; older pages load as the reader scrolls up (lib/historyPages).
    const snap = await resumeTail((m, p, t) => hub.call(bot, m, p, t), stored!, existing?.loaded ? existing.rawRows : undefined)
    const history = itemsFromHistory(snap?.messages ?? [])
    const first = history.find((item) => item.ts !== undefined)?.ts
    // A thread asks for its own step lines; the bot's chat gets every one but its threads' (hub interim_view).
    const only = own ? '' : `&session=${encodeURIComponent(stored!)}`
    const steps = first === undefined ? [] : await hub.rest<{ interim?: { ts: number; text: string }[] }>(`/api/interim?profile=${encodeURIComponent(bot)}&since=${first - 5}${only}`)
      .then((d) => d.interim ?? []).catch(() => [])
    const items = mergeInterim(history, steps)
    const latest = latestReply(history)
    const previous = own ? chatReads.snapshot(profile, latest) : undefined
    if (own && previous !== undefined && latest > previous && (useGroove.getState().open !== profile || AppState.currentState !== 'active') &&
        chatReads.received(profile, latest)) {
      const state = useGroove.getState()
      useGroove.setState({ unread: { ...state.unread, [profile]: true } })
    }
    const inflight = snap?.inflight
    if (inflight?.streaming && inflight.assistant) items.push({ id: uid('a'), kind: 'assistant', text: inflight.assistant, streaming: true })
    patch(profile, (c) => {
      const merged = reconcile(c.items, items)
      return restorePrompts({
        ...c, storedId: stored, sessionId: snap?.session_id ?? stored, generation: snap?.execution_generation, loaded: true, ...pagingOf(snap),
        status: snap?.running ? (c.status === 'streaming' || c.status === 'thinking' ? c.status : 'thinking') : 'idle',
        thinking: Boolean(snap?.running), activity: snap?.running ? c.activity ?? 'Working' : undefined, items: merged,
        liveId: inflight?.streaming ? merged.find((item) => item.kind === 'assistant' && item.streaming)?.id : undefined, banner: undefined,
      }, snap?.prompts)
    })
    if (own) readVisible(profile)
    scheduleSend(profile)
    if (own) void useGroove.getState().loadReactions(profile)
  } catch (e) {
    patch(profile, (c) => ({ ...c, status: 'idle', banner: { kind: 'offline', text: explain(e, profile) } }))
  }
}

/** The page of the chat before what is loaded, put on top. `all` loads everything left (Find in Chat). */
export async function loadOlderHistory(profile: string, all = false): Promise<void> {
  const chat = useGroove.getState().chats[profile]
  if (!chat?.loaded || !chat.older || chat.loadingOlder) return
  patch(profile, (c) => ({ ...c, loadingOlder: true }))
  try {
    const bot = profileOf(profile)
    const only = isThreadKey(profile) && chat.storedId ? `&session=${encodeURIComponent(chat.storedId)}` : ''
    const steps = (since: number) => hub.rest<{ interim?: { ts: number; text: string }[] }>(`/api/interim?profile=${encodeURIComponent(bot)}&since=${since}${only}`).then((d) => d.interim ?? [])
    const got = await withOlderPage((m, p, t) => hub.call(bot, m, p, t), steps, chat, all ? 1_000_000 : undefined)
    patch(profile, (c) => (got ? applyOlderPage(c, got) : { ...c, loadingOlder: false }))
  } catch {
    patch(profile, (c) => ({ ...c, loadingOlder: false }))
  }
}

/** A message added to an answer must reach the bot. A few seconds after the answer ends (time for Hermes to
 *  start a turn of its own with it), reload the transcript; anything still missing is sent as a normal message. */
const steerChecks = new Map<string, ReturnType<typeof setTimeout>>()
function checkSteers(profile: string) {
  clearTimeout(steerChecks.get(profile))
  if (!lostSteers(useGroove.getState().chats[profile]).length) return
  steerChecks.set(profile, setTimeout(async () => {
    steerChecks.delete(profile)
    if (!lostSteers(useGroove.getState().chats[profile]).length) return
    await loadChat(profile, true)
    patch(profile, (c) => withoutDeliveredSteers(c))
    const lost = lostSteers(useGroove.getState().chats[profile])
    if (!lost.length) return
    const ids = new Set(lost.map((i) => i.id))
    patch(profile, (c) => ({ ...c, items: c.items.map((i) => (ids.has(i.id) && i.kind === 'user' ? { ...i, steerSent: false, steered: false, pending: true } : i)) as Item[] }))
    queued.set(profile, [...(queued.get(profile) ?? []), ...lost.map((item) => ({ text: item.text, item }))])
    scheduleSend(profile)
  }, 4000))
}

function scheduleSend(profile: string) {
  clearTimeout(sendTimers.get(profile))
  if (!queued.get(profile)?.length) return
  sendTimers.set(profile, setTimeout(async () => {
    sendTimers.delete(profile)
    const chat = useGroove.getState().chats[profile]
    if (!hub.isOpen || sending.has(profile) || chat?.status !== 'idle') return
    const batch = queued.get(profile)
    if (!batch?.length) return
    queued.delete(profile)
    sending.add(profile)
    try {
      await sendBatch(profile, batch)
    } finally {
      sending.delete(profile)
      if (useGroove.getState().chats[profile]?.status === 'idle') scheduleSend(profile)
    }
  }, 1000))
}

async function sendBatch(profile: string, batch: QueuedMessage[]) {
  let chat = useGroove.getState().chats[profile]
  if (!chat?.loaded) {
    await loadChat(profile)
    chat = useGroove.getState().chats[profile]
  }
  const ids = new Set(batch.map((m) => m.item.id))
  if (!chat?.sessionId) {
    patch(profile, (c) => ({ ...c, items: c.items.map((i) => (ids.has(i.id) ? { ...i, pending: false } : i)) as Item[],
      banner: { kind: 'offline', text: 'This bot is not connected yet. Check Settings on your PC.' } }))
    return
  }
  const text = batch.map((m) => m.text).filter(Boolean).join('\n\n')
  const files = batch.flatMap((m) => m.attachments ?? []).map((a) => a.id)
  patch(profile, (c) => ({ ...c, status: 'sending', thinking: true, activity: 'Thinking', banner: undefined, sentAt: Date.now(), firstTokenMs: undefined }))
  try {
    const res = await hub.rest<{ tier: 'fast' | 'deep' | null; sessionId: string; thinking?: string; waitingFor?: string[] }>('/api/chat/send', {
      profile: profileOf(profile), sessionId: chat.sessionId, text, messages: batch.length > 1 ? batch.map((m) => m.text).filter(Boolean) : undefined, attachments: files,
      replyTo: batch.find((m) => m.reply)?.reply,
    })
    patch(profile, (c) => ({ ...c, tier: res.tier, sessionId: res.sessionId || c.sessionId, turnThinking: res.thinking,
      ...(res.waitingFor?.length ? { activity: `Waiting for the GPU (${res.waitingFor.join(', ')} is answering)` } : {}) }))
  } catch (e) {
    patch(profile, (c) => ({
      ...c, status: 'idle', thinking: false, activity: undefined,
      items: c.items.map((i) => (ids.has(i.id) ? { ...i, pending: false } : i)) as Item[],
      banner: { kind: 'error', text: `Not sent: ${explain(e, profile)}` },
    }))
  }
}

function scheduleRefresh(profile: string, delay: number) {
  clearTimeout(refreshTimers.get(profile))
  refreshTimers.set(profile, setTimeout(() => {
    refreshTimers.delete(profile)
    const chat = useGroove.getState().chats[profile]
    if (!chat || chat.status === 'idle') void loadChat(profile, true)
    else scheduleRefresh(profile, 1500)
  }, delay))
}

const chatReads = new ChatReads(
  (profile, through) => hub.rest('/api/chat/reads', { profile, through }),
  (profile) => {
    const s = useGroove.getState()
    if (s.unread[profile]) useGroove.setState({ unread: { ...s.unread, [profile]: false } })
  },
)

function syncReads() {
  if (hub.demo) return
  void hub.rest<{ reads: Record<string, number> }>('/api/chat/reads').then((data) => {
    for (const [profile, through] of Object.entries(data.reads)) chatReads.receipt(profile, through)
  }).catch(() => {})
}

function readVisible(profile: string) {
  if (isThreadKey(profile)) return
  const chat = useGroove.getState().chats[profile]
  if (!chat?.loaded || (useGroove.getState().open !== profile || AppState.currentState !== 'active') || hub.demo) return
  void chatReads.mark(profile)
}

function handleMessage(msg: HubMessage) {
  if (msg.type === 'chat-read') {
    chatReads.receipt(msg.profile, msg.through)
    return
  }
  const s = useGroove.getState()
  if (msg.type === 'reaction') {
    // A reaction made on the PC or by a bot shows here right away (before, only after reopening the app).
    const map = { ...(s.reactions[msg.profile] ?? {}) }
    const list = (map[msg.key] ?? []).filter((r) => !(r.emoji === msg.emoji && r.actor === msg.actor))
    map[msg.key] = msg.on ? [...list, { emoji: msg.emoji, actor: msg.actor }] : list
    useGroove.setState({ reactions: { ...s.reactions, [msg.profile]: map } })
    return
  }
  if (msg.type === 'deleted') {
    const s = useGroove.getState()
    if (msg.key) useGroove.setState({ deleted: { ...s.deleted, [msg.profile]: { ...(s.deleted[msg.profile] ?? {}), [msg.key]: true } } })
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
  if (msg.type === 'threads') {
    void useThreads.getState().load()
    return
  }
  if (msg.type === 'roster' || msg.type === 'bot-edits') {
    void s.loadRoster()
    return
  }
  if (msg.type === 'link') {
    if (msg.state === 'connected' && s.chats[msg.profile]?.banner?.kind === 'offline') {
      patch(msg.profile, (c) => ({ ...c, loaded: false, banner: undefined }))
      void loadChat(msg.profile)
    }
    return
  }
  if (msg.type === 'notify') {
    if (msg.thread) {
      // A thread's answer (KHA-77): refresh that thread; the bot's own chat stays read.
      scheduleRefresh(`${msg.profile}~${msg.thread}`, 100)
      return
    }
    if ((s.open !== msg.profile || AppState.currentState !== 'active') && (msg.ts == null || chatReads.received(msg.profile, msg.ts))) useGroove.setState({ unread: { ...s.unread, [msg.profile]: true } })
    scheduleRefresh(msg.profile, 100)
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
    if (st.open !== msg.profile) useGroove.setState({ unread: { ...st.unread, [msg.profile]: true } })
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
  // An event from one of the bot's threads goes to that thread's chat (lib/threads.ts).
  const threadChat = ev.session_id ? Object.keys(s.chats).find((k) => isThreadKey(k) && profileOf(k) === profile && s.chats[k]?.sessionId === ev.session_id) : undefined
  if (threadChat) {
    applyThreadEvent(threadChat, ev)
    return
  }
  const chat = s.chats[profile]
  const mine = Boolean(chat?.sessionId && ev.session_id === chat.sessionId)
  if (ev.type === 'message.complete' && ev.session_id) {
    scheduleRefresh(profile, 150)
    if (!mine) void s.loadRoster()
  }
  if (!mine || !chat) return
  const after = applyEvent(chat, ev)
  useGroove.setState({ chats: { ...useGroove.getState().chats, [profile]: after } })
  if (ev.type === 'message.complete') {
    scheduleSend(profile)
    checkSteers(profile)
    const text = previewOf(after)
    if (text) useGroove.setState({ bots: useGroove.getState().bots.map((b) => (b.profile === profile ? { ...b, preview: text.slice(0, 120), lastActive: Date.now() / 1000 } : b)) })
    patch(profile, (c) => ({ ...c, foreignTurn: false }))
  }
}

/** A live event for a thread: applied to its chat; a thread's answer is not the bot's preview in the list (KHA-77). */
function applyThreadEvent(key: string, ev: Extract<HubMessage, { type: 'event' }>['event']) {
  const chats = useGroove.getState().chats
  useGroove.setState({ chats: { ...chats, [key]: applyEvent(chats[key]!, ev) } })
  if (ev.type === 'message.complete') {
    scheduleRefresh(key, 150)
    scheduleSend(key)
    checkSteers(key)
    patch(key, (c) => ({ ...c, foreignTurn: false }))
  }
}

export { loadChat }
