export type Shape =
  | 'disc' | 'pick' | 'crown' | 'leaf' | 'hood' | 'shield' | 'spark' | 'gem' | 'cloud' | 'flame' | 'drop' | 'bolt'

export interface ModelRef {
  provider: string
  model: string
}

export type RouteMode = 'single' | 'auto' | 'fast' | 'deep'
export type ModelTier = 'fast' | 'deep'
export type ThinkingLevel = 'auto' | 'off' | 'low' | 'medium' | 'high'

export interface ModelPolicy {
  mode: RouteMode
  fast?: ModelRef
  deep?: ModelRef
}

export interface Bot {
  profile: string
  name: string
  role: string
  section: string | null
  featured: boolean
  hidden: boolean
  /** Picked in Settings > General > Opens first: the bot the apps open when they start (and the iPhone's Home). */
  home?: boolean
  color: string
  shape: Shape | string
  order: number
  avatar: string | null
  /** The photo's main color (#rrggbb), found by the hub; null for shape avatars or a photo with no clear color. */
  avatarColor?: string | null
  /** The chat's accent Owner picked (#rrggbb); null or missing = Auto, which follows the avatar's color. */
  chatAccent?: string | null
  description: string
  model: ModelRef & { baseUrl?: string }
  models: ModelPolicy
  /** How hard the bot thinks: off | low | medium | high, or '' for the model's own default. */
  thinking?: string
  tierThinking?: Partial<Record<ModelTier, ThinkingLevel>>
  preview: string | null
  lastActive: number | null
}

export interface ModelProvider {
  slug: string
  name: string
  authenticated: boolean
  kind: 'local' | 'cloud'
  models: string[]
  /** Which models see pictures, from the models.dev catalog (cloud sources; unknown models are left out). */
  vision?: Record<string, boolean>
  prices?: Record<string, { input: number; output: number }>
}

export interface Attachment {
  id: string
  name: string
  mime: string
  size: number
  url: string
}

export interface ReplyRef {
  name: string
  snippet: string
}

export interface BaseItem {
  id: string
  ts?: number
}

export interface UserItem extends BaseItem {
  kind: 'user'
  text: string
  pending?: boolean
  /** Sent while the bot was still answering and added to that answer as it ran (Hermes session.redirect /
   *  steer). Shown as "Added to the answer in progress" only until that answer ends. */
  steered?: boolean
  /** This device handed it to a running answer and has not yet seen it in the PC's transcript. If the answer
   *  ends without it (Hermes kept it for later and dropped it), the app sends it again as a normal message. */
  steerSent?: boolean
  reply?: ReplyRef
  attachments?: Attachment[]
  images?: string[]
}

export interface AssistantItem extends BaseItem {
  kind: 'assistant'
  text: string
  image?: string
  streaming?: boolean
  interim?: boolean
  stopped?: boolean
  tier?: 'fast' | 'deep' | null
  /** The real model id and thinking level that produced this message (from Hermes' usage event and the hub,
   *  not the app's saved settings). Shown only in the message's hold/info view. */
  model?: string
  thinking?: string
}

/** A message from another bot (relay delivery), shown with that bot's avatar. */
export interface IncomingItem extends BaseItem {
  kind: 'incoming'
  from: string
  text: string
  /** request: a teammate asked this bot something; answer: a teammate answered this bot's message. */
  relay?: 'request' | 'answer'
  deliveryId?: string
  relayPrivate?: boolean
  /** A teammate's answer that arrived live: the asking bot hasn't written about it yet (cleared by the next reload). */
  waiting?: boolean
}

export interface RelayDelivery {
  id: string
  target: string
  private: boolean
}

export interface MetaItem extends BaseItem {
  kind: 'meta'
  variant: 'time' | 'messaged' | 'message-from' | 'notice' | 'routine' | 'route' | 'relay-thread'
  text?: string
  /** notice: the workflow run whose report this is (the chat stops drawing that run live once it is here). */
  workflowRun?: string
  bots?: string[]
  routines?: string[]
  /** relay-thread: how many messages passed between the two bots in this stretch of the chat. */
  count?: number
  /** message-from: 'answer' when it answers this bot's own message, 'request' when the other bot started it. */
  relay?: 'request' | 'answer'
}

export interface ToolItem extends BaseItem {
  kind: 'tool'
  callId: string
  name: string
  args?: Record<string, any>
  status: 'running' | 'done' | 'error'
  result?: string
  /** Hermes' own one-line description of the step ("Read Amazon's account greeting…"). */
  label?: string
}

export type ComputerStatus = 'working' | 'control' | 'done' | 'error'

export interface ComputerItem extends BaseItem {
  kind: 'computer'
  callId: string
  name: string
  status: ComputerStatus
  description: string
}

export interface ApprovalItem extends BaseItem {
  kind: 'approval'
  ask: 'approval' | 'clarify'
  promptId: string
  generation?: number
  title: string
  detail: string
  choices: string[]
  multi?: boolean
  answer?: string
  status: 'open' | 'allowed' | 'denied' | 'withdrawn' | 'answered'
}

export interface ErrorItem extends BaseItem {
  kind: 'error'
  text: string
  deliveryId?: string
}

export type Item = UserItem | AssistantItem | IncomingItem | MetaItem | ToolItem | ComputerItem | ApprovalItem | ErrorItem

export type ChatStatus = 'idle' | 'opening' | 'sending' | 'thinking' | 'streaming' | 'stopping'

export interface ChatState {
  profile: string
  storedId?: string
  sessionId?: string
  generation?: number
  loaded: boolean
  status: ChatStatus
  items: Item[]
  liveId?: string
  thinking: boolean
  banner?: { kind: 'error' | 'offline' | 'info'; text: string }
  deliveries: Record<string, RelayDelivery>
  usage?: { model?: string; input?: number; output?: number; tps?: number; contextPercent?: number }
  sentAt?: number
  firstTokenMs?: number
  foreignTurn?: boolean
  tier?: 'fast' | 'deep' | null
  /** The thinking level the hub set for the running turn, stamped onto the turn's answer bubbles when it completes. */
  turnThinking?: string
  /** What the bot is doing right now ("Thinking", "Searching the web"), shown as a status line. */
  activity?: string
  /** The bot's own task list for the running turn (Hermes todo tool), shown as live steps. */
  todos?: { text: string; status: string }[]
  /** Paged history (hub history_pages.py): stored rows before the ones loaded, how many rows are loaded, and
   *  whether an older page is on its way. */
  older?: number
  rawRows?: number
  loadingOlder?: boolean
}

export interface Reaction {
  emoji: string
  actor: string
}

export interface Routine {
  id: string
  name: string
  schedule: string
  lastRun?: string | null
  enabled: boolean
  state?: string
  next?: string | null
  /** What the routine asks the bot to do, and its time as Hermes takes it back ("0 7 * * *", "every 30m"). */
  prompt?: string
  when?: string
}

export interface Skill {
  name: string
  description: string
  source: 'shared' | 'bot' | 'external'
  category: string
  path: string
}

export interface Connector {
  name: string
  enabled: boolean
  transport: string
  /** An OAuth server: on in Hermes, but it has no tools until someone signs in. */
  oauth?: boolean
  signedIn?: boolean
}

export interface ConnectorsData {
  hostedError?: string | null
  connectors: Connector[]
  toolsets: Toolset[]
  hosted: { slug: string; name: string; description: string; category: string; logo?: string | null; connected: boolean; status?: string | null; enabled: boolean }[]
  catalog: { name: string; status: string; description: string }[]
  plugins: { name: string; status: string; enabled: boolean; version: string; description: string; source: string; user?: boolean; missing?: boolean }[]
}

export interface Toolset {
  name: string
  label: string
  enabled: boolean
  description: string
  tools?: number
}

export interface Health {
  hub: string
  hostname: string
  os: string
  hermes: { version: string; home: string; links: { profile: string; state: string; detail: string }[] }
  servers: {
    ollama: { up: boolean; models?: string[]; loaded?: { name: string; sizeVram?: number; size?: number }[]; error?: string }
    /** Only when the PC turns llama.cpp on (GROOVE_LLAMACPP_URL); Ollama is the local model server. */
    llamacpp?: { up: boolean; models?: string[]; error?: string }
  }
  gpu: { name?: string; vramTotalMiB?: number; vramUsedMiB?: number; utilization?: number; temperatureC?: number; error?: string }
}

export interface LibraryItem {
  size?: number
  id: string
  name: string
  mime: string
  url: string
  ts?: number
  source: 'sent' | 'made' | 'link' | 'tool'
}
