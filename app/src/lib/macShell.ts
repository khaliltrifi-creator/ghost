/**
 * The Mac app's menu bar, Dock badge and menu-bar icon (app/src-tauri/src/mac_shell.rs).
 *
 * Replies typed into a Mac notification arrive as `groove-reply` events and are sent like typed messages.
 *
 * The page tells the shell about its bots whenever their names, work or unread state change; the shell sends menu
 * choices back as `groove-menu` events. The menu owns ⌘, ⌘N ⌘K ⌘I and ⌘1-9 on a Mac, so the page's own key handler
 * leaves those keys alone there (see menuOwnsKey).
 */
import { hub, isMacDesktop, isTauri, isWindowsDesktop } from './hub'
import { avatarSvg } from '../components/Avatar'
import type { Attachment } from '../types'
import { watchBoxAnswer } from './boxAnswer'
import { fileTarget, isWorking } from './quickAsk'
import { openWhenListed, useGroove } from './store'
import { useApprovals } from './approvalsLive'
import type { ApprovalChoice } from './approvals'
import { TEXT_QUESTION, islandItems, type IslandAnswer } from './island'

const UPDATE_DELAY_MS = 300

export const hasMacMenu = () => isTauri() && isMacDesktop()
/** The Windows app has no menu bar to keep, only the Ask box (quick_ask.rs): its bots and the messages it sends. */
const hasWindowsBox = () => isTauri() && isWindowsDesktop()

/** True for a shortcut the Mac menu bar already handles (the page must not run it a second time). */
export function menuOwnsKey(e: KeyboardEvent): boolean {
  if (!hasMacMenu() || !e.metaKey) return false
  return [',', 'n', 'k', 'i'].includes(e.key.toLowerCase()) || /^[1-9]$/.test(e.key)
}

/** What a menu item asks for: `settings`, `new-bot`, `search`, `info-panel` or `bot:<profile>`. */
export function runMenuAction(action: string) {
  const s = useGroove.getState()
  if (action === 'settings') s.set({ page: 'settings' })
  else if (action === 'new-bot') s.set({ newBotOpen: true })
  else if (action === 'search') s.set({ searchOpen: true })
  else if (action === 'info-panel') s.set({ panelOpen: !s.panelOpen })
  else if (action.startsWith('bot:')) {
    const profile = action.slice(4)
    if (s.bots.some((b) => b.profile === profile)) void s.openBot(profile)
  }
}

interface NotificationReply { profile: string; text: string }

/** Approve or Deny pressed on a Mac notification or a Windows toast (lib.rs `approval_from_link`). */
interface NotificationApproval { id: string; choice: ApprovalChoice }

function sendApproval(answer: NotificationApproval) {
  void useApprovals.getState().decide(answer.id, answer.choice)
}

function sendReply(reply: NotificationReply) {
  const s = useGroove.getState()
  void s.send(reply.profile, reply.text).catch((e: Error) => s.say(`Your reply to ${reply.profile} was not sent: ${e.message}`))
}

/** A file dropped on the Dock icon or sent from Finder (app/src-tauri/src/mac_files.rs). */
interface HandedFile { path: string; name: string; size: number }

/** The handed-over files' contents, read through the shell (each file can be read once). */
async function readHanded(handed: HandedFile[]): Promise<File[]> {
  const { invoke } = await import('@tauri-apps/api/core')
  const files: File[] = []
  for (const file of handed) {
    try {
      const bytes = await invoke<ArrayBuffer>('read_dropped_file', { path: file.path })
      files.push(new File([bytes], file.name))
    } catch (e) {
      useGroove.getState().say(`${file.name} was not added: ${String(e)}`)
    }
  }
  return files
}

/** Read the files from the shell and put them in the open bot's message box, as a drop on the window does. */
async function receiveFiles(handed: HandedFile[]) {
  if (!handed.length) return
  const s = useGroove.getState()
  const profile = fileTarget(s.active, s.bots)
  if (!profile) { s.say('Add a bot first, then send it files.'); return }
  const files = await readHanded(handed)
  if (!files.length) return
  if (s.active !== profile) await s.openBot(profile)
  // The chat's message box listens for this once it is on screen.
  window.requestAnimationFrame(() =>
    window.dispatchEvent(new CustomEvent('groove:drop-files', { detail: { profile, files } })))
}

/** A question from the Ask box with files dropped or pasted into it: upload them, then send it all at once. */
interface BoxMessage { profile: string; text: string; files: HandedFile[]; answer?: boolean }

async function sendBoxMessage(message: BoxMessage) {
  const s = useGroove.getState()
  const attachments: Attachment[] = []
  for (const file of await readHanded(message.files)) {
    try {
      attachments.push(await hub.upload(message.profile, file, file.name))
    } catch (e) {
      s.say(`${file.name} was not sent: ${(e as Error).message}`)
    }
  }
  if (!message.text && !attachments.length) return
  if (message.answer) watchBoxAnswer(message.profile)
  await s.send(message.profile, message.text, { attachments })
    .catch((e: Error) => s.say(`Your message to ${message.profile} was not sent: ${e.message}`))
}

/** The picture the Ask box shows for a bot: its photo, or its mascot drawn as an SVG. */
function pictureOf(bot: { avatar: string | null; color: string; shape: string }): string {
  if (bot.avatar) return hub.media(bot.avatar)
  return `data:image/svg+xml;utf8,${encodeURIComponent(avatarSvg(bot as Parameters<typeof avatarSvg>[0], 64))}`
}

interface ShellBot { profile: string; name: string; working: boolean; unread: boolean; picture: string }

function snapshot(): { bots: ShellBot[]; unread: number } {
  const s = useGroove.getState()
  const bots = s.bots.filter((b) => !b.hidden).map((b) => {
    return { profile: b.profile, name: b.name, working: isWorking(s.chats[b.profile]?.status), unread: Boolean(s.unread[b.profile]), picture: pictureOf(b) }
  })
  return { bots, unread: bots.filter((b) => b.unread).length }
}

/** What waits for Owner, for the island at the top of the screen (island.rs). */
function islandSnapshot() {
  const s = useGroove.getState()
  const pictures = new Map(s.bots.map((b) => [b.profile, pictureOf(b)]))
  return islandItems(s.chats, s.bots, useApprovals.getState().list, (p) => pictures.get(p) ?? '')
}

/** An answer, Allow or Deny given on the island: sent as if given in the app. */
function islandAnswer(answer: IslandAnswer) {
  const s = useGroove.getState()
  if (answer.id.startsWith(TEXT_QUESTION)) {
    void s.send(answer.chatKey, answer.value).catch((e: Error) => s.say(`Your answer was not sent: ${e.message}`))
    return
  }
  if (answer.kind === 'action') {
    if (answer.value === 'once' || answer.value === 'deny') void useApprovals.getState().decide(answer.id, answer.value)
    return
  }
  void s.answer(answer.chatKey, answer.id, answer.value)
}

/** "Open in Ghost Bot" on the island: the bot's chat, on the thread the ask is in. */
function islandOpen({ profile, chatKey }: { profile: string; chatKey: string }) {
  const s = useGroove.getState()
  s.set({ page: 'chat', mobileView: 'chat', chatTab: { ...s.chatTab, [profile]: chatKey } })
  openWhenListed(profile)
}

/** Start keeping the Mac shell (or, on Windows, the Ask box) in step with the page. Returns a stop function. */
export function startMacShell(): () => void {
  const mac = hasMacMenu()
  if (!mac && !hasWindowsBox()) return () => {}
  let last = ''
  let timer = 0
  let disposed = false
  let offMenu: (() => void) | undefined
  let offReply: (() => void) | undefined
  let offFiles: (() => void) | undefined
  let offBox: (() => void) | undefined
  let offApprove: (() => void) | undefined

  const push = () => {
    timer = 0
    const next = snapshot()
    const key = JSON.stringify(next)
    if (key === last) return
    last = key
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('update_mac_shell', next))
      .catch((e) => console.warn('Mac menu update failed', e))
  }
  let lastIsland = ''
  const pushIsland = () => {
    if (!mac) return
    const items = islandSnapshot()
    const key = JSON.stringify(items)
    if (key === lastIsland) return
    lastIsland = key
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('island_update', { items }))
      .catch((e) => console.warn('Island update failed', e))
  }
  const schedule = () => { if (!timer) timer = window.setTimeout(() => { push(); pushIsland() }, UPDATE_DELAY_MS) }

  const offStore = useGroove.subscribe(schedule)
  const offApprovals = useApprovals.subscribe(schedule)
  schedule()
  let offIsland: (() => void)[] = []
  if (mac) void import('@tauri-apps/api/event')
    .then(({ listen }) => Promise.all([
      listen<IslandAnswer>('groove-island-answer', (e) => islandAnswer(e.payload)),
      listen<{ profile: string; chatKey: string }>('groove-island-open', (e) => islandOpen(e.payload)),
    ]))
    .then((offs) => (disposed ? offs.forEach((off) => off()) : (offIsland = offs)))
    .catch(() => {})
  if (mac) void import('@tauri-apps/api/event')
    .then(({ listen }) => listen<string>('groove-menu', (e) => runMenuAction(e.payload)))
    .then((unlisten) => (disposed ? unlisten() : (offMenu = unlisten)))
    .catch(() => {})
  // Replies typed into a Mac notification, and Ask box questions without files: sent like a message typed in that
  // bot's chat.
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen<NotificationReply>('groove-reply', (e) => sendReply(e.payload)))
    .then((unlisten) => {
      if (disposed) return unlisten()
      offReply = unlisten
      // Replies that launched the app came in before this listener: the shell kept them.
      return import('@tauri-apps/api/core').then(({ invoke }) => invoke<NotificationReply[]>('pending_replies'))
        .then((waiting) => waiting?.forEach(sendReply))
    })
    .catch(() => {})

  // Approve / Deny pressed on a notification; ones that launched the app waited in the shell.
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen<NotificationApproval>('groove-approve', (e) => sendApproval(e.payload)))
    .then((unlisten) => {
      if (disposed) return unlisten()
      offApprove = unlisten
      return import('@tauri-apps/api/core').then(({ invoke }) => invoke<NotificationApproval[]>('pending_approvals'))
        .then((waiting) => waiting?.forEach(sendApproval))
    })
    .catch(() => {})

  // Files from the Dock icon or Finder's Services menu; ones that launched the app waited in the shell.
  if (mac) void import('@tauri-apps/api/event')
    .then(({ listen }) => listen<HandedFile[]>('groove-files', (e) => void receiveFiles(e.payload)))
    .then((unlisten) => {
      if (disposed) return unlisten()
      offFiles = unlisten
      return import('@tauri-apps/api/core').then(({ invoke }) => invoke<HandedFile[]>('pending_files'))
        .then((waiting) => receiveFiles(waiting ?? []))
    })
    .catch(() => {})

  // Questions from the Ask box that carry files.
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen<BoxMessage>('groove-box-message', (e) => void sendBoxMessage(e.payload)))
    .then((unlisten) => (disposed ? unlisten() : (offBox = unlisten)))
    .catch(() => {})

  return () => {
    disposed = true
    offStore()
    offApprovals()
    offIsland.forEach((off) => off())
    offMenu?.()
    offReply?.()
    offFiles?.()
    offBox?.()
    offApprove?.()
    if (timer) window.clearTimeout(timer)
  }
}
