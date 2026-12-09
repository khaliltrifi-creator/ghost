/**
 * A choice a bot offered, split into its name and the small line under it (KHA-77, Owner 9 Dec 2026: answers had no
 * description under each option, as OpenBot shows). Hermes' clarify tool only takes plain strings, so bots are told
 * (abilities.ASK_NOTE) to write "Name\nwhat it means"; "Name — what it means" is read the same way. Hermes adds
 * "(Recommended)" to the end of the first choice, which becomes a tag on the name. The answer sent back is always
 * the whole choice, as Hermes offered it.
 */
export interface ChoiceText {
  label: string
  note: string
  recommended: boolean
}

const RECOMMENDED = /\s*\(Recommended\)\s*$/i
/** A long dash with spaces around it: "Old Town walk — two hours, free". A plain hyphen stays part of the name. */
const DASH = /\s+[—–]\s+/

export function choiceText(choice: string): ChoiceText {
  const raw = String(choice ?? '').trim()
  const recommended = RECOMMENDED.test(raw)
  const text = raw.replace(RECOMMENDED, '').trim()
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (lines.length > 1) return { label: lines[0], note: lines.slice(1).join(' '), recommended }
  const dash = DASH.exec(text)
  if (dash && dash.index > 0) {
    return { label: text.slice(0, dash.index).trim(), note: text.slice(dash.index + dash[0].length).trim(), recommended }
  }
  return { label: text, note: '', recommended }
}

/** The name alone, with the recommendation kept as words (for places with one line of text, like the island chip). */
export function choiceLabel(choice: string): string {
  const { label, recommended } = choiceText(choice)
  return recommended ? `${label} (Recommended)` : label
}
