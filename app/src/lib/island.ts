/**
 * The island (Mac, KHA-71): what the black pill at the top of the screen shows (island.rs, Island.tsx).
 *
 * The main window holds the hub connection, so it works out what waits for Owner (a bot's question, a permission
 * for a command, an action the hub holds such as an email to send) and sends that list to the shell. Answers given
 * on the island come back here and are sent like answers given in the app.
 */
import type { ApprovalItem, Bot, ChatState } from '../types'
import type { PendingApproval } from './approvals'
// tasks.ts has no imports of its own, so the island's tests can load it (tests/island.test.mjs).
import { actionChoices, chatProfile, permissionLabel, taskOf, type TextQuestion } from './tasks.ts'
import { choiceLabel, choiceText } from './choiceText.ts'

export type IslandKind = 'question' | 'permission' | 'action'

/** A question's choice: its name, and the short line under it when the bot wrote one (KHA-77). */
function islandChoice(choice: string): IslandChoice {
  const { note } = choiceText(choice)
  return note ? { key: choice, label: choiceLabel(choice), note } : { key: choice, label: choiceLabel(choice) }
}

export interface IslandChoice { key: string; label: string; note?: string }

export interface IslandItem {
  id: string
  kind: IslandKind
  profile: string
  /** The chat the ask is in: a bot's own chat (its profile) or a thread's key. */
  chatKey: string
  name: string
  picture: string
  title: string
  detail: string
  choices: IslandChoice[]
  /** Questions the bot wrote in its answer, each answered in its own box; the reply goes as a message. */
  questions?: TextQuestion[]
}

/** Ids of written questions start with this: their answer is sent as a message, not as a Hermes answer. */
export const TEXT_QUESTION = 'text:'

export interface IslandAnswer { id: string; kind: IslandKind; chatKey: string; value: string }

/** The chip on the closed pill. */
export function islandChip(items: Pick<IslandItem, 'kind'>[]): string {
  if (!items.length) return ''
  if (items.length > 1) return `${items.length} waiting`
  return items[0].kind === 'question' ? 'Question' : 'Approval'
}

/** "<Bot> asks" / "<Bot> wants to …" above the ask. */
export function islandHeading(item: Pick<IslandItem, 'kind' | 'name'>): string {
  return item.kind === 'question' ? `${item.name} asks` : `${item.name} needs your OK`
}

const openAsk = (item: unknown): item is ApprovalItem =>
  (item as ApprovalItem | undefined)?.kind === 'approval' && (item as ApprovalItem).status === 'open'

/**
 * Everything that waits for Owner, oldest first: open asks in every loaded chat (a bot's own and its threads), then
 * the hub's held actions that no chat shows as its own card. Hidden bots are left out.
 */
export function islandItems(
  chats: Record<string, ChatState | undefined>,
  bots: Pick<Bot, 'profile' | 'name' | 'hidden'>[],
  actions: PendingApproval[],
  pictureOf: (profile: string) => string,
): IslandItem[] {
  const shown = new Map(bots.filter((b) => !b.hidden).map((b) => [b.profile, b.name]))
  const asks: (IslandItem & { ts: number })[] = []
  for (const [chatKey, chat] of Object.entries(chats)) {
    const profile = chatProfile(chatKey)
    const name = shown.get(profile)
    if (!name || !chat) continue
    const written = taskOf(chat, 0, chatKey.includes('~'))
    if (written?.questions.length) {
      const last = written.turn.at(-1)
      asks.push({
        id: `${TEXT_QUESTION}${chatKey}:${last?.id ?? ''}`, kind: 'question', profile, chatKey, name, picture: pictureOf(profile),
        title: written.questions.length === 1 ? written.questions[0].text : `${written.questions.length} questions in its answer`,
        detail: '', choices: [], questions: written.questions, ts: last?.ts ?? 0,
      })
    }
    for (const item of chat.items) {
      if (!openAsk(item)) continue
      const permission = item.ask === 'approval'
      asks.push({
        id: item.id, kind: permission ? 'permission' : 'question', profile, chatKey, name, picture: pictureOf(profile),
        title: item.title, detail: item.detail,
        choices: item.choices.map((c) => (permission ? { key: c, label: permissionLabel(c) } : islandChoice(c))),
        ts: item.ts ?? 0,
      })
    }
  }
  for (const a of actions) {
    const name = shown.get(a.profile)
    if (!name || a.inChat) continue
    asks.push({
      id: a.id, kind: 'action', profile: a.profile, chatKey: a.profile, name, picture: pictureOf(a.profile),
      title: `wants to ${a.action}`, detail: a.detail,
      choices: actionChoices(a.kind).map((c) => ({ key: c.choice, label: c.label })),
      ts: a.ts,
    })
  }
  return asks.sort((a, b) => a.ts - b.ts).map(({ ts: _ts, ...item }) => item)
}
