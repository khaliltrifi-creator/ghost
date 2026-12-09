/**
 * Client for the Ghost Hub (hub/groove_hub). One WebSocket relays Hermes' canonical JSON-RPC and
 * events per bot; REST covers what the hub itself decides or stores.
 *
 * Where the hub address and token come from, in order:
 *   1. a pairing link (`#pair=<token>`)
 *   2. a direct loopback hub page or desktop shell
 *   3. a saved browser pairing
 *   4. `vite dev`
 * An unpaired hub page asks for a pairing code. Standalone previews can run a demo.
 */
import { DemoBackend } from './demo'
import type { SignInCard } from './secure'

declare global {
  interface Window {
    __GROOVE_TOKEN__?: string
    __TAURI_INTERNALS__?: unknown
  }
  const __DEV_HUB__: { url: string; token: string } | null
  const __APP_VERSION__: string
  /** The commit this build was made from ('' in `vite dev`). */
  const __APP_BUILD__: string
}

export interface HermesEvent {
  type: string
  session_id?: string
  admission_id?: string
  execution_generation?: number
  payload?: Record<string, any>
}

export type HubMessage =
  | { type: 'hello'; hub: string; heartbeat?: boolean; platform?: string; links: { profile: string; state: string; detail: string }[] }
  | { type: 'pong' }
  | { type: 'link'; profile: string; state: 'connecting' | 'connected' | 'error'; detail: string }
  | { type: 'event'; profile: string; event: HermesEvent }
  | { type: 'request'; profile: string; frame: { id: string; method: string; params: Record<string, unknown> } }
  | { type: 'request-done'; profile: string; id: string }
  | { type: 'approval'; approval: unknown }
  | { type: 'approval-done'; id: string; profile: string; status: 'approved' | 'denied' | 'withdrawn' }
  | { type: 'preview'; profile: string; preview: string; lastActive: number }
  | ({ type: 'signin' } & SignInCard)
  | { type: 'roster' }
  | { type: 'threads' }
  | { type: 'bot-edits' }
  | { type: 'code-update' | 'phone-update' }
  | { type: 'reaction'; profile: string; key: string; emoji: string; actor: string; on: boolean }
  | { type: 'deleted'; profile: string; key: string }
  | { type: 'notify'; profile: string; title: string; body: string; kind: string; ts?: number | null; thread?: string }
  | { type: 'chat-read'; profile: string; through: number }
  | { type: 'notify-prefs' }
  | { type: 'open-bot'; profile: string }
  | { type: 'workflow.run'; run: unknown }
  | { type: 'workflows.changed'; id: string }
  | { type: 'result'; id: number; result?: unknown; error?: RpcError }

export interface RpcError {
  message: string
  kind?: string
  code?: number | string | null
  data?: unknown
}

export class HubError extends Error {
  constructor(public readonly rpc: RpcError) {
    super(rpc.message)
  }
}

export type ConnState = 'connecting' | 'open' | 'closed' | 'unpaired' | 'unauthorized' | 'demo'
type Listener = (msg: HubMessage) => void
type ConnListener = (state: ConnState) => void

const TOKEN_KEY = 'groove.hubToken'
const URL_KEY = 'groove.hubUrl'

export const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
/** A Mac computer (not an iPad, which also says "Macintosh" but has touch). */
export const isMacDesktop = () =>
  typeof navigator !== 'undefined' && /Macintosh|Mac OS X/.test(navigator.userAgent) && navigator.maxTouchPoints < 2

/** A Windows computer (the desktop app or a browser on one). */
export const isWindowsDesktop = () => typeof navigator !== 'undefined' && /Windows/.test(navigator.userAgent)

const PLATFORM_KEY = 'groove.hubPlatform'

/** The computer the hub runs on ('darwin', 'win32', ...), from its hello; the last one seen until then. */
export function hubPlatform(): string {
  try {
    const saved = localStorage.getItem(PLATFORM_KEY)
    if (saved) return saved
  } catch { /* storage off */ }
  return isTauri() && isMacDesktop() ? 'darwin' : ''
}

/** True when the hub (the computer the bots live on) is a Mac. */
export const hubIsMac = () => hubPlatform() === 'darwin'

/** How to name the hub's computer in the UI: "Mac" or "PC". */
export const computerWord = () => (hubIsMac() ? 'Mac' : 'PC')

/** The paste shortcut on the computer the person is using now. */
export const pasteKeys = () => (isMacDesktop() ? '⌘V' : 'Ctrl+V')

const isHubPage = () => document.querySelector('meta[name="groove-hub"]') !== null
export const isHostedHubPage = () => document.querySelector('meta[name="ghost-hosted"]') !== null

function checkHostedSession() {
  if (!isHostedHubPage()) return
  void fetch('/auth/status', { cache: 'no-store' }).then((response) => {
    if (response.status === 401) location.replace('/auth/login')
  }).catch(() => {})
}

function rememberPairing(base: string, token: string): boolean {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = window[name]
      if (base) storage.setItem(URL_KEY, base)
      else storage.removeItem(URL_KEY)
      storage.setItem(TOKEN_KEY, token)
      return true
    } catch {
      // Try tab storage if persistent browser storage is unavailable.
    }
  }
  return false
}

async function checkPairing(token: string, base = ''): Promise<boolean> {
  const response = await fetch(`${base}/api/pair`, {
    headers: { 'x-groove-token': token },
    cache: 'no-store',
    redirect: 'error',
  })
  if (response.status === 401) return false
  if (!response.ok) throw new Error('The Ghost Hub could not check the pairing code. Try again.')
  return true
}

async function resolveHub(): Promise<{ base: string; token: string } | null> {
  const params = new URLSearchParams(location.search)
  if (params.has('demo')) return null
  // The hosted gateway uses a website sign-in cookie. The actual hub key stays on the PC.
  if (isHostedHubPage()) return { base: '', token: 'hosted' }
  const hash = new URLSearchParams(location.hash.slice(1))
  const paired = hash.get('pair')
  if (paired) {
    const hubUrl = isHubPage() ? '' : hash.get('hub') ?? ''
    return { base: hubUrl, token: paired }
  }
  if (window.__GROOVE_TOKEN__) return { base: '', token: window.__GROOVE_TOKEN__ }
  if (isTauri()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const info = await invoke<{ url: string; token: string }>('hub_info')
      if (info?.token) return { base: info.url, token: info.token }
    } catch {
      /* fall through to a stored pairing */
    }
  }
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = window[name]
      const token = storage.getItem(TOKEN_KEY)
      if (token) return { base: isHubPage() ? '' : storage.getItem(URL_KEY) ?? '', token }
    } catch {
      // Storage can be blocked.
    }
  }
  if (typeof __DEV_HUB__ !== 'undefined' && __DEV_HUB__) return { base: __DEV_HUB__.url, token: __DEV_HUB__.token }
  return null
}

type Transcript = { text: string; language?: string; took?: number }

async function postTranscription(base: string, token: string, audio: Blob, lang: string): Promise<Transcript> {
  const res = await fetch(`${base}/api/stt?lang=${encodeURIComponent(lang)}`, {
    method: 'POST',
    headers: { 'X-Groove-Token': token, 'Content-Type': audio.type || 'application/octet-stream' },
    body: audio,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new HubError({ message: data?.error ?? `HTTP ${res.status}`, code: res.status })
  return data
}

/** Turn a recording into text without a hub connection (the Mac's Ask box has none): find the hub, ask its Whisper. */
export async function transcribeAudio(audio: Blob, lang = 'auto'): Promise<Transcript> {
  const target = await resolveHub()
  if (!target) throw new Error('Ghost Bot is not connected to a hub, so it cannot turn speech into text.')
  return postTranscription(target.base.replace(/\/$/, ''), target.token, audio, lang)
}

export class HubClient {
  private ws: WebSocket | null = null
  private seq = 0
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: number }>()
  private listeners = new Set<Listener>()
  private connListeners = new Set<ConnListener>()
  private backoff = 500
  private retry = 0
  private probeOnWake?: () => void
  private watchingWake = false
  private closed = false
  private base = ''
  private token = ''
  demo: DemoBackend | null = null
  state: ConnState = 'connecting'

  async start(): Promise<void> {
    if (!this.watchingWake) {
      this.watchingWake = true
      const wake = () => {
        if (document.hidden || this.closed || !this.token) return
        if (this.state === 'closed') this.connect()
        else this.probeOnWake?.()
      }
      document.addEventListener('visibilitychange', wake)
      window.addEventListener('pageshow', wake)
      window.addEventListener('online', wake)
    }
    const target = await resolveHub()
    if (!target) {
      // A hub page or a native shell (iOS, Android) with no pairing asks for one; a plain preview shows demo data.
      if ((isHubPage() || isTauri()) && !new URLSearchParams(location.search).has('demo')) this.emitConn('unpaired')
      else this.useDemo()
      return
    }
    this.base = target.base.replace(/\/$/, '')
    this.token = target.token
    if (isHubPage() && this.token !== window.__GROOVE_TOKEN__) {
      try {
        if (!await checkPairing(this.token)) {
          this.emitConn('unauthorized')
          return
        }
      } catch {
        // The socket handles temporary connection failures and reconnects.
      }
    }
    if (new URLSearchParams(location.hash.slice(1)).has('pair') && rememberPairing(this.base, this.token)) {
      history.replaceState(null, '', location.pathname + location.search)
    }
    this.connect()
  }

  async pair(value: string): Promise<void> {
    const input = value.trim()
    let token = input
    let base = ''
    if (/^https?:\/\//i.test(input)) {
      const url = new URL(input)
      // In the browser the page is the hub, so a link for another hub is a mistake. A native app has no
      // hub of its own: the link from the PC tells it where the hub is.
      if (isHubPage()) {
        if (url.origin !== location.origin) throw new Error('This link is for a different hub. Open the link directly.')
      } else {
        base = url.origin
      }
      token = new URLSearchParams(url.hash.slice(1)).get('pair') ?? ''
    } else if (!isHubPage()) {
      throw new Error('Paste the full pairing link from your PC (it starts with http).')
    }
    let valid = false
    try {
      valid = /^[\w-]+$/.test(token) && await checkPairing(token, base)
    } catch (failure) {
      if (base) throw new Error(`Could not reach the Ghost Hub at ${base}. Check that this device is on the same network as your PC.`)
      throw failure
    }
    if (!valid) throw new Error('This pairing code is invalid. Copy a fresh link from your PC.')
    if (rememberPairing(base, token) && isHubPage()) history.replaceState(null, '', location.pathname + location.search)
    this.base = base
    this.token = token
    this.connect()
  }

  useDemo(): void {
    this.closed = true
    window.clearTimeout(this.retry)
    const socket = this.ws
    this.ws = null
    socket?.close()
    this.demo = new DemoBackend((msg) => {
      for (const l of this.listeners) l(msg)
    })
    this.emitConn('demo')
  }

  private connect(): void {
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return
    window.clearTimeout(this.retry)
    this.closed = false
    const origin = this.base || location.origin
    const wsUrl = origin.replace(/^http/, 'ws') + `/api/ws?token=${encodeURIComponent(this.token)}`
    let ws: WebSocket
    try {
      ws = new WebSocket(wsUrl)
    } catch {
      this.emitConn('closed')
      return
    }
    this.ws = ws
    if (this.state !== 'closed') this.emitConn('connecting')
    let heartbeat = false
    let response = 0
    let interval = 0
    const failed = () => disconnect(0, true)
    const opening = window.setTimeout(failed, 9000)
    // A busy hub (a long tool call, a notes refresh) can take a few seconds to answer a ping. One slow answer used to
    // drop a healthy socket and flash "Reconnecting to your PC" every now and then (Owner, 4 Dec 2026). Now a socket is
    // given up only after two pings in a row go unanswered for 10 s each.
    let missed = 0
    const probe = () => {
      if (!heartbeat || document.hidden || this.ws !== ws || ws.readyState !== WebSocket.OPEN) return
      window.clearTimeout(response)
      try {
        ws.send('{"type":"ping"}')
        response = window.setTimeout(() => {
          missed += 1
          if (missed >= 2) failed()
          else probe()
        }, 10000)
      } catch {
        failed()
      }
    }
    this.probeOnWake = probe
    ws.onopen = () => {
      if (this.ws !== ws) return
      window.clearTimeout(opening)
      this.backoff = 500
      interval = window.setInterval(probe, 20000)
      this.emitConn('open')
    }
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return
      let msg: HubMessage
      try {
        msg = JSON.parse(ev.data)
      } catch {
        return
      }
      window.clearTimeout(response)
      missed = 0
      if (msg.type === 'hello') {
        heartbeat = msg.heartbeat === true
        if (msg.platform) try { localStorage.setItem(PLATFORM_KEY, msg.platform) } catch { /* storage off */ }
      }
      if (msg.type === 'pong') return
      if (msg.type === 'result') {
        const p = this.pending.get(msg.id)
        if (p) {
          this.pending.delete(msg.id)
          clearTimeout(p.timer)
          if (msg.error) p.reject(new HubError(msg.error))
          else p.resolve(msg.result)
        }
        return
      }
      for (const l of this.listeners) l(msg)
    }
    const disconnect = (code: number, closeSocket = false) => {
      window.clearTimeout(opening)
      window.clearTimeout(response)
      window.clearInterval(interval)
      if (this.ws !== ws) return
      this.ws = null
      this.probeOnWake = undefined
      if (closeSocket) ws.close()
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer)
        p.reject(new HubError({ message: 'hub_disconnected', kind: 'Disconnected' }))
        this.pending.delete(id)
      }
      if (code === 4401) {
        this.emitConn('unauthorized')
        return
      }
      this.emitConn('closed')
      checkHostedSession()
      if (!this.closed) {
        this.retry = window.setTimeout(() => this.connect(), this.backoff)
        this.backoff = Math.min(this.backoff * 2, 8000)
      }
    }
    ws.onclose = (ev) => disconnect(ev.code)
  }

  get isOpen(): boolean {
    return this.demo !== null || this.ws?.readyState === WebSocket.OPEN
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onConnection(listener: ConnListener): () => void {
    this.connListeners.add(listener)
    listener(this.state)
    return () => this.connListeners.delete(listener)
  }

  private emitConn(state: ConnState) {
    this.state = state
    for (const l of this.connListeners) l(state)
  }

  /** Call a Hermes gateway method on one bot's attached connection. */
  call<T = any>(profile: string, method: string, params: Record<string, unknown> = {}, timeoutS = 60): Promise<T> {
    if (this.demo) return this.demo.call(profile, method, params) as Promise<T>
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new HubError({ message: 'hub_offline', kind: 'Offline' }))
        return
      }
      const id = ++this.seq
      const timer = window.setTimeout(() => {
        this.pending.delete(id)
        reject(new HubError({ message: 'timeout', kind: 'Timeout' }))
      }, (timeoutS + 5) * 1000)
      this.pending.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify({ id, profile, method, params, timeout: timeoutS }))
    })
  }

  /** A fire-and-forget hub message (presence). Dropped while offline; the next connect resends. */
  send(message: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message))
  }

  reply(profile: string, frame: Record<string, unknown>): void {
    this.ws?.send(JSON.stringify({ type: 'reply', profile, frame }))
  }

  async rest<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
    if (this.demo) return this.demo.rest(path, body) as Promise<T>
    const res = await fetch(`${this.base}${path}`, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { 'X-Groove-Token': this.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (res.status === 401) checkHostedSession()
    if (!res.ok) throw new HubError({ message: data?.error ?? `HTTP ${res.status}`, code: res.status })
    return data as T
  }

  async upload(profile: string, file: File | Blob, name: string): Promise<{ id: string; name: string; mime: string; size: number; url: string }> {
    if (this.demo) return this.demo.upload(file, name)
    const res = await fetch(`${this.base}/api/upload?profile=${encodeURIComponent(profile)}&name=${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: { 'X-Groove-Token': this.token, 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new HubError({ message: data?.error ?? `HTTP ${res.status}`, code: res.status })
    return data
  }

  /** Send a recording to the hub's local Whisper and get the text back. */
  async transcribe(audio: Blob, lang = 'auto'): Promise<Transcript> {
    if (this.demo) return { text: 'This is what dictation will type once a hub is connected.' }
    return postTranscription(this.base, this.token, audio, lang)
  }

  /** A token-carrying WebSocket address on the hub (the browser take-over uses its own socket). */
  socket(path: string): string {
    const sep = path.includes('?') ? '&' : '?'
    return `${(this.base || location.origin).replace(/^http/, 'ws')}${path}${sep}token=${encodeURIComponent(this.token)}`
  }

  /** Absolute, token-carrying URL for hub-served media (uploads, avatars, local files). */
  media(path: string): string {
    if (!path) return path
    if (/^(blob:|data:|https?:)/.test(path)) return path
    if (this.demo) return path
    const sep = path.includes('?') ? '&' : '?'
    return `${this.base}${path}${sep}token=${encodeURIComponent(this.token)}`
  }

  localFile(path: string): string {
    return this.media(`/api/file?path=${encodeURIComponent(path)}`)
  }
}

export const hub = new HubClient()
