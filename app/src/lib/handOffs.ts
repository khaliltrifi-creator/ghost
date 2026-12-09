import type { Item } from '../types'

const isRequest = (it: Item) => it.kind === 'user' || (it.kind === 'incoming' && it.relay === 'request')
const isAnswer = (it: Item) => it.kind === 'assistant' && !it.interim && !it.stopped && Boolean(it.text.trim())

/** KHA-75: "Connor and Charles have both been asked, I'll share their picks" is a step, not an answer, once the
 *  answer it promises has come. A bot's reply that follows its own `message_agent` hand-off, and is followed by
 *  another reply before Owner writes again, turns into a step line (interim), so the request shows one answer.
 *  New objects only; the items passed in are not changed. */
export function foldHandOffs<T extends Item>(items: T[]): T[] {
  let handedOff = false
  let pending = -1
  const fold = new Set<number>()
  items.forEach((it, n) => {
    if (isRequest(it)) {
      handedOff = false
      pending = -1
    } else if (it.kind === 'meta' && it.variant === 'messaged') {
      handedOff = true
    } else if (isAnswer(it)) {
      if (pending >= 0) fold.add(pending)
      pending = handedOff ? n : -1
      handedOff = false
    }
  })
  if (!fold.size) return items
  return items.map((it, n) => (fold.has(n) ? { ...it, interim: true } : it))
}
