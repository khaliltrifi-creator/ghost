/**
 * The card at the foot of an open task when its bot waits for Owner (KHA-71), as OpenBot's "… needs you" card:
 * a header that folds, then each thing that waits, answered in the way that fits it (Owner, 9 Dec 2026):
 * - a permission (a command, reading files): Allow once, Allow in this chat, Always allow, Deny;
 * - an action the hub holds (an email to send, a payment, a delete): worded for it ("Send it", "Don't send"),
 *   with the exact step to look at first;
 * - a question: lettered answers, picked with a click or the number keys, sent with Done or Enter; "Something
 *   else" and questions with no answers to pick go to the message box below.
 */
import { useEffect, useState } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import { useGroove } from '../lib/store'
import { useApprovals } from '../lib/approvalsLive'
import { approvalHeadline, type PendingApproval } from '../lib/approvals'
import { actionChoices, choiceAt, choiceLetter, permissionLabel } from '../lib/tasks'
import { choiceText } from '../lib/choiceText'
import type { ApprovalItem } from '../types'

interface Option { key: string; label: string; hint?: string; deny?: boolean }

function Letters({ options, picked, onPick }: { options: Option[]; picked: ReadonlySet<string>; onPick: (key: string) => void }) {
  return (
    <ol className="needs-options">
      {options.map((o, i) => (
        <li key={o.key}>
          <button type="button" className={`needs-option${picked.has(o.key) ? ' picked' : ''}${o.deny ? ' deny' : ''}`}
            onClick={() => onPick(o.key)} aria-pressed={picked.has(o.key)}>
            <span className="needs-letter" aria-hidden="true">{choiceLetter(i)}</span>
            <span className="needs-option-text"><span>{o.label}</span>{o.hint && <small>{o.hint}</small>}</span>
          </button>
        </li>
      ))}
    </ol>
  )
}

/** A Hermes permission or question of the chat. */
function AskBody({ item, profile, name, active, step, onTypeAnswer }: {
  item: ApprovalItem; profile: string; name: string; active: boolean; step?: string; onTypeAnswer: () => void
}) {
  const answer = useGroove((s) => s.answer)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const permission = item.ask === 'approval'
  const options: Option[] = permission
    ? item.choices.map((c) => ({ key: c, label: permissionLabel(c), deny: c === 'deny' }))
    : item.choices.map((c) => {
      const { label, note, recommended } = choiceText(c)
      return { key: c, label: recommended ? `${label} (Recommended)` : label, hint: note || undefined }
    })
  const send = (keys: ReadonlySet<string>) => {
    if (!keys.size) return
    void answer(profile, item.id, [...keys].join(', '))
  }
  const pick = (key: string) => {
    if (permission) { void answer(profile, item.id, key); return }
    const next = new Set(item.multi ? picked : [])
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setPicked(next)
  }
  // Number keys pick, Enter sends (only for the first waiting thing, and not while typing in a box).
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable="true"]')) return
      const n = Number(event.key)
      const choice = choiceAt(item, n)
      if (choice) { event.preventDefault(); pick(choice) }
      else if (event.key === 'Enter' && picked.size) { event.preventDefault(); send(picked) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  if (!options.length) {
    return (
      <div className="needs-item">
        <div className="needs-title">{name} waits for your answer</div>
        {item.title && <div className="needs-detail selectable">{item.title}</div>}
        <button type="button" className="needs-wide" onClick={onTypeAnswer}>Answer below</button>
      </div>
    )
  }
  return (
    <div className="needs-item">
      <div className="needs-title selectable">{item.title}</div>
      {item.detail && <div className="needs-detail selectable">{item.detail}</div>}
      {permission && step && step !== item.detail && <pre className="needs-code selectable">{step}</pre>}
      <Letters options={options} picked={picked} onPick={pick} />
      {!permission && (
        <>
          <button type="button" className="needs-option other" onClick={onTypeAnswer}>
            <span className="needs-letter" aria-hidden="true">{choiceLetter(options.length)}</span>
            <span className="needs-option-text"><span>Something else</span></span>
          </button>
          <div className="needs-foot">
            <button type="button" className="needs-skip" onClick={() => void answer(profile, item.id, 'Skip this question')}>Skip</button>
            <button type="button" className="needs-done" disabled={!picked.size} onClick={() => send(picked)}>Done</button>
          </div>
        </>
      )}
    </div>
  )
}

/** An action the hub holds for Owner's OK ("Needs your OK"). */
function ActionBody({ item, name }: { item: PendingApproval; name: string }) {
  const busy = useApprovals((s) => s.busy[item.id])
  const decide = useApprovals((s) => s.decide)
  const [open, setOpen] = useState(false)
  const options: Option[] = actionChoices(item.kind).map((c) => ({ key: c.choice, label: busy === c.choice ? '…' : c.label, deny: c.choice === 'deny' }))
  return (
    <div className="needs-item">
      <div className="needs-title">{approvalHeadline(name, item)}</div>
      {item.rule && <div className="needs-detail">Your rule: “{item.rule}”</div>}
      {item.detail && (
        <>
          <button type="button" className="needs-show" onClick={() => setOpen(!open)} aria-expanded={open}>
            <ChevronDown size={13} style={{ transform: open ? 'rotate(180deg)' : undefined }} /> {open ? 'Hide the exact step' : 'Show the exact step'}
          </button>
          {open && <pre className="needs-code selectable">{item.detail}</pre>}
        </>
      )}
      <Letters options={options} picked={new Set()} onPick={(key) => { if (!busy) void decide(item.id, key as 'once' | 'deny') }} />
    </div>
  )
}

export function NeedsYouCard({ profile, name, asks, step, actionsOf, onTypeAnswer }: {
  /** The chat the questions are in (a profile, or a thread's key). */
  profile: string; name: string; asks: ApprovalItem[]
  /** The bot whose hub approvals ("send this email?") this task shows, if they belong to it. */
  actionsOf?: string
  /** The exact command or step a permission is for, when the chat knows it. */
  step?: string
  onTypeAnswer: () => void
}) {
  const all = useApprovals((s) => s.list)
  const actions = actionsOf ? all.filter((a) => a.profile === actionsOf && !a.inChat) : []
  const [folded, setFolded] = useState(false)
  if (!asks.length && !actions.length) return null
  const freeOnly = !actions.length && asks.every((a) => a.ask === 'clarify' && !a.choices.length)
  return (
    <section className="needs-card" aria-label={`${name} needs you`}>
      <button type="button" className="needs-head" onClick={() => setFolded(!folded)} aria-expanded={!folded}>
        <span className="needs-dot" aria-hidden="true" />
        <span>{name} needs you</span>
        <ChevronDown size={15} className="needs-chev" style={{ transform: folded ? 'rotate(180deg)' : undefined }} />
      </button>
      {!folded && (
        <div className="needs-body">
          {actions.map((a) => <ActionBody key={a.id} item={a} name={name} />)}
          {asks.map((a, i) => (
            <AskBody key={a.id} item={a} profile={profile} name={name} active={!actions.length && i === 0} step={step} onTypeAnswer={onTypeAnswer} />
          ))}
          {freeOnly && <div className="needs-wait"><Loader2 size={12} className="spin" /> Waits for you</div>}
          {asks.some((a) => a.ask === 'clarify' && a.choices.length > 0) && (
            <div className="needs-keys">1–9 choose · Enter send · Esc close</div>
          )}
        </div>
      )}
    </section>
  )
}
