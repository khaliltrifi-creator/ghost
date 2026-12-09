/**
 * Questions a bot wrote in its answer, shown at the foot of the task to answer one by one (Owner, 9 Dec 2026:
 * "i want these questions to also show up for me to answer and deal with, it shouldn't be silent").
 * Each question gets its own box, and the choices it offered ("beaches or city sightseeing") as buttons. "Send
 * answers" sends what was filled in as one reply; questions left blank are left out.
 */
import { useEffect, useState, type KeyboardEvent } from 'react'
import { ChevronDown } from 'lucide-react'
import { useGroove } from '../lib/store'
import { replyToQuestions, type TextQuestion } from '../lib/tasks'

export function QuestionsCard({ chatKey, name, questions }: { chatKey: string; name: string; questions: TextQuestion[] }) {
  const send = useGroove((s) => s.send)
  const [answers, setAnswers] = useState<string[]>([])
  const [folded, setFolded] = useState(false)
  const [error, setError] = useState('')
  const key = questions.map((q) => q.text).join('\n')
  useEffect(() => { setAnswers([]); setError('') }, [key])
  if (!questions.length) return null

  const setAt = (i: number, value: string) => setAnswers((list) => questions.map((_, j) => (j === i ? value : list[j] ?? '')))
  const reply = replyToQuestions(questions, answers)
  const submit = () => {
    if (!reply) return
    send(chatKey, reply).then(() => setAnswers([])).catch((e: Error) => setError(`Not sent: ${e.message}`))
  }
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit() }
  }

  return (
    <section className="needs-card" aria-label={`${name} asks`}>
      <button type="button" className="needs-head" onClick={() => setFolded(!folded)} aria-expanded={!folded}>
        <span className="needs-dot" aria-hidden="true" />
        <span>{name} asks {questions.length === 1 ? 'a question' : `${questions.length} questions`}</span>
        <ChevronDown size={15} className="needs-chev" style={{ transform: folded ? 'rotate(180deg)' : undefined }} />
      </button>
      {!folded && (
        <div className="needs-body">
          {questions.map((q, i) => (
            <div className="needs-item text-question" key={q.text}>
              <label className="needs-title selectable" htmlFor={`tq-${i}`}>{q.text}</label>
              {q.choices.length > 0 && (
                <div className="text-question-choices">
                  {q.choices.map((c) => (
                    <button key={c} type="button" className={`text-question-choice${answers[i] === c ? ' picked' : ''}`}
                      aria-pressed={answers[i] === c} onClick={() => setAt(i, answers[i] === c ? '' : c)}>{c}</button>
                  ))}
                </div>
              )}
              <input id={`tq-${i}`} className="text-question-input" value={answers[i] ?? ''} placeholder="Your answer"
                onChange={(e) => setAt(i, e.target.value)} onKeyDown={onKey} />
            </div>
          ))}
          {error && <div className="needs-detail">{error}</div>}
          <div className="needs-foot">
            <button type="button" className="needs-done" disabled={!reply} onClick={submit}>Send answers</button>
          </div>
        </div>
      )}
    </section>
  )
}
