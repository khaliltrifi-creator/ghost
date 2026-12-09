/**
 * The island (Mac, KHA-71): a black pill around the notch that shows when a bot waits for Owner (island.rs).
 * Closed, it shows the bot on the left of the notch and a chip on the right. Hovering or clicking opens it to the
 * ask: a question is answered with a pick or a typed answer, a permission or a held action with its buttons.
 * "Later" puts it away until something new waits; "Open in Ghost Bot" opens the chat the ask is in.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { ArrowUp, CircleHelp, ShieldCheck } from 'lucide-react'
import { islandChip, islandHeading, type IslandItem } from '../lib/island'
import { replyToQuestions } from '../lib/tasks'

/** The open island's width; the shell keeps it centred on the notch. */
const OPEN_WIDTH = 560
/** Leaving the open island closes it after this long, unless an answer is being typed. */
const CLOSE_DELAY_MS = 400

function Choices({ item, onPick }: { item: IslandItem; onPick: (key: string) => void }) {
  if (!item.choices.length) return null
  return (
    <div className={`island-choices ${item.kind}`}>
      {item.choices.map((c) => (
        <button key={c.key} type="button" className={`island-choice${c.key === 'deny' ? ' deny' : ''}${c.note ? ' with-note' : ''}`} onClick={() => onPick(c.key)}>
          {c.note ? <><span>{c.label}</span><small>{c.note}</small></> : c.label}
        </button>
      ))}
    </div>
  )
}

/** Questions the bot wrote in its answer: a box each, with the choices it offered. */
function Written({ item, onSend }: { item: IslandItem; onSend: (reply: string) => void }) {
  const questions = item.questions ?? []
  const [answers, setAnswers] = useState<string[]>([])
  const setAt = (i: number, value: string) => setAnswers((list) => questions.map((_, j) => (j === i ? value : list[j] ?? '')))
  const reply = replyToQuestions(questions, answers)
  return (
    <form className="island-written" onSubmit={(e) => { e.preventDefault(); if (reply) onSend(reply) }}>
      {questions.map((q, i) => (
        <div className="island-question" key={q.text}>
          <div className="island-question-text">{q.text}</div>
          {q.choices.length > 0 && (
            <div className="island-choices">
              {q.choices.map((c) => (
                <button key={c} type="button" className={`island-choice${answers[i] === c ? ' picked' : ''}`}
                  onClick={() => setAt(i, answers[i] === c ? '' : c)}>{c}</button>
              ))}
            </div>
          )}
          <div className="island-answer">
            <input value={answers[i] ?? ''} onChange={(e) => setAt(i, e.target.value)} placeholder="Type an answer" />
          </div>
        </div>
      ))}
      <button type="submit" className="island-send" disabled={!reply}>Send answers</button>
    </form>
  )
}

export function Island() {
  const [items, setItems] = useState<IslandItem[]>([])
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const closeTimer = useRef(0)

  useEffect(() => {
    void invoke<IslandItem[]>('island_items').then(setItems).catch(() => {})
    const off = listen<IslandItem[]>('island-items', (e) => setItems(e.payload))
    return () => { void off.then((unlisten) => unlisten()) }
  }, [])

  const item = items[Math.min(at, items.length - 1)]
  useEffect(() => { setError(''); setText('') }, [item?.id])
  useEffect(() => { if (!items.length) setOpen(false) }, [items.length])
  // The shell watches the pointer (island.rs): a window in the background gets no mouse-over events of its own.
  const hover = useRef<(over: boolean) => void>(() => {})
  useEffect(() => {
    const off = listen<boolean>('island-hover', (e) => hover.current(e.payload))
    return () => { void off.then((unlisten) => unlisten()) }
  }, [])

  // The window follows the page: a slim pill closed, the card's size open.
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const fit = () => void invoke('island_fit', { width: open ? OPEN_WIDTH : 0, height: open ? el.scrollHeight : 0 }).catch(() => {})
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(el)
    return () => watch.disconnect()
  }, [open, item?.id])

  if (!item) return null

  const show = () => { window.clearTimeout(closeTimer.current); setOpen(true) }
  // Leaving closes it after a moment, unless an answer is half typed.
  const hideSoon = () => {
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => {
      const typed = [...(root.current?.querySelectorAll('input') ?? [])].some((input) => input.value.trim())
      if (!typed) setOpen(false)
    }, CLOSE_DELAY_MS)
  }
  hover.current = (over) => {
    if (!over) hideSoon()
    else if (!open) show()
    else window.clearTimeout(closeTimer.current)
  }
  const send = (value: string) => {
    if (!value.trim()) return
    void invoke('island_answer', { answer: { id: item.id, kind: item.kind, chatKey: item.chatKey, value: value.trim() } })
      .then(() => { setText(''); setOpen(false); setAt(0) })
      .catch((e) => setError(String(e)))
  }
  const later = () => { setOpen(false); setAt(0); void invoke('island_later').catch(() => {}) }
  const openApp = () => { setOpen(false); void invoke('island_open', { profile: item.profile, chatKey: item.chatKey }).catch(() => {}) }
  const Icon = item.kind === 'question' ? CircleHelp : ShieldCheck

  return (
    <div ref={root} className={`island${open ? ' open' : ''}`} onMouseEnter={show} onMouseLeave={hideSoon}>
      {!open ? (
        <button type="button" className="island-pill" onClick={show} aria-label={`${islandHeading(item)}: open`}>
          <span className="island-who">
            <img src={item.picture} alt="" />
            <span>{item.name}</span>
          </span>
          <span className={`island-chip ${item.kind}`}><Icon size={12} aria-hidden="true" />{islandChip(items)}</span>
        </button>
      ) : (
        <div className="island-card" role="dialog" aria-label={islandHeading(item)}>
          <div className="island-ask">
            <img src={item.picture} alt="" />
            <div>
              <div className="island-heading">
                {islandHeading(item)}
                {items.length > 1 && (
                  <button type="button" className="island-next" onClick={() => setAt((at + 1) % items.length)}>
                    {Math.min(at, items.length - 1) + 1} of {items.length}
                  </button>
                )}
              </div>
              {!item.questions?.length && (
                <div className="island-title">{item.kind === 'action' ? `${item.name} ${item.title}` : item.title}</div>
              )}
              {item.detail && item.detail !== item.title && <pre className="island-detail">{item.detail}</pre>}
            </div>
          </div>
          <Choices item={item} onPick={send} />
          {item.questions?.length ? (
            <Written key={item.id} item={item} onSend={send} />
          ) : item.kind === 'question' && (
            <form className="island-answer" onSubmit={(e) => { e.preventDefault(); send(text) }}>
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type an answer"
                onKeyDown={(e) => { if (e.key === 'Escape') { setText(''); setOpen(false) } }} />
              <button type="submit" disabled={!text.trim()} aria-label="Send the answer"><ArrowUp size={14} /></button>
            </form>
          )}
          {error && <div className="island-error">{error}</div>}
          <div className="island-foot">
            <button type="button" className="island-later" onClick={later}>Later</button>
            <button type="button" className="island-open-app" onClick={openApp}>Open in Ghost Bot</button>
          </div>
        </div>
      )}
    </div>
  )
}
