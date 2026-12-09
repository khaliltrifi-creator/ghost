/** One step on the workflow board: its fields, its ports, Run step, and what the last run did there. */
import { memo, type PointerEvent as ReactPointerEvent } from 'react'
import { Bot, Check, Clapperboard, ImageIcon, Paperclip, CircleHelp, FileText, GitFork, Loader2, MessageSquareText, Play, Send, Sparkles, StickyNote, X, Zap, type LucideIcon } from 'lucide-react'
import { AttachmentFields, FilePreviews } from './AttachmentFields'
import { MediaFields } from './MediaFields'
import { DAYS, kindInfo, NODE_W, triggerWords, type Branch, type NodeKind, type RunStep, type WfNode } from '../../lib/workflows'

const ICONS: Record<NodeKind, LucideIcon> = {
  trigger: Zap, prompt: MessageSquareText, asset: Paperclip, image: ImageIcon, video: Clapperboard, agent: Bot, llm: Sparkles, condition: GitFork, approval: CircleHelp,
  output: Send, note: StickyNote,
}

export interface CardProps {
  node: WfNode
  bots: { profile: string; name: string }[]
  step?: RunStep
  selected: boolean
  running: boolean
  onField: (id: string, key: string, value: string) => void
  onGrab: (event: ReactPointerEvent, id: string) => void
  onPortOut: (event: ReactPointerEvent, id: string, branch?: Branch) => void
  onPortIn: (id: string) => void
  onRunStep: (id: string) => void
  onAnswer: (id: string, approve: boolean) => void
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="wf-field"><span>{label}</span>{children}</label>
}

function Text({ node, name, placeholder, rows = 3, onField }: Pick<CardProps, 'node' | 'onField'> & { name: string; placeholder: string; rows?: number }) {
  return (
    <textarea className="wf-input nodrag" rows={rows} value={node.fields[name] ?? ''} placeholder={placeholder} maxLength={8000}
      onChange={(e) => onField(node.id, name, e.target.value)} />
  )
}

function Select({ node, name, options, onField }: Pick<CardProps, 'node' | 'onField'> & { name: string; options: [string, string][] }) {
  return (
    <select className="wf-input nodrag" value={node.fields[name] ?? ''} onChange={(e) => onField(node.id, name, e.target.value)}>
      {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  )
}

function TriggerFields({ node, onField }: Pick<CardProps, 'node' | 'onField'>) {
  const f = node.fields
  return (
    <>
      <Field label="Starts"><Select node={node} name="trigger" onField={onField} options={[['manual', 'By hand'], ['schedule', 'On a schedule']]} /></Field>
      {f.trigger === 'schedule' && <>
        <Field label="Every"><Select node={node} name="every" onField={onField}
          options={[['hour', 'Hour'], ['day', 'Day'], ['weekdays', 'Weekday'], ['week', 'Week']]} /></Field>
        {f.every === 'week' && <Field label="On"><Select node={node} name="day" onField={onField}
          options={DAYS.map((d) => [d, d.replace(/^./, (c) => c.toUpperCase())])} /></Field>}
        {f.every !== 'hour' && <Field label="At">
          <input className="wf-input nodrag" type="time" value={f.time || '08:00'} onChange={(e) => onField(node.id, 'time', e.target.value)} />
        </Field>}
      </>}
      <p className="wf-note">{triggerWords(f)}</p>
    </>
  )
}

function Fields(props: CardProps) {
  const { node, bots, onField } = props
  switch (node.kind) {
    case 'trigger': return <TriggerFields node={node} onField={onField} />
    case 'prompt': case 'note': return <Text node={node} name="text" onField={onField} rows={node.kind === 'note' ? 4 : 3}
      placeholder={node.kind === 'note' ? 'A note for yourself' : 'Text for the next step'} />
    case 'asset': return <AttachmentFields node={node} onField={onField} />
    case 'image': case 'video': return <MediaFields node={node} onField={onField} />
    case 'agent': return <>
      <Field label="Bot"><Select node={node} name="bot" onField={onField} options={[['', 'Pick a bot'], ...bots.map((b): [string, string] => [b.profile, b.name])]} /></Field>
      <Text node={node} name="task" onField={onField} placeholder="The task. {{input}} is what the step before passes on." />
    </>
    case 'llm': return <Text node={node} name="prompt" onField={onField} placeholder="What the model should do with the input" />
    case 'condition': return <>
      <Text node={node} name="rule" onField={onField} rows={2} placeholder="A yes or no question, like: Is the price below 100?" />
      <div className="wf-branches"><span>Yes</span><span>No</span></div>
    </>
    case 'approval': return <Text node={node} name="question" onField={onField} rows={2} placeholder="What to ask you" />
    case 'output': return <Field label="Send to"><Select node={node} name="target" onField={onField}
      options={[['notify', 'Notification on your devices'], ['file', 'A folder in Documents › Ghost Bot, with the files']]} /></Field>
  }
}

const STATE_WORDS: Record<string, string> = {
  running: 'Working', waiting: 'Waiting for you', done: 'Done', failed: 'Failed', declined: 'Declined', skipped: 'Skipped',
}

function StepResult({ node, step, onAnswer }: { node: WfNode; step: RunStep; onAnswer: CardProps['onAnswer'] }) {
  return (
    <div className={`wf-result state-${step.state}`}>
      <div className="wf-result-head">
        {step.state === 'running' ? <Loader2 size={13} className="spin" /> : step.state === 'done' ? <Check size={13} /> : step.state === 'failed' ? <X size={13} /> : null}
        <span>{STATE_WORDS[step.state]}{step.branch ? `: ${step.branch}` : ''}</span>
      </div>
      {step.state === 'waiting' && <div className="wf-approve">
        <p>{step.question}</p>
        <div><button className="pill-btn primary nodrag" onClick={() => onAnswer(node.id, true)}>Approve</button>
          <button className="pill-btn nodrag" onClick={() => onAnswer(node.id, false)}>Decline</button></div>
      </div>}
      {step.error && <p className="wf-error">{step.error}</p>}
      {step.file && <p className="wf-file" title={step.file}><FileText size={12} /> Saved in {step.file.split(/[\\/]/).pop()}</p>}
      {step.files && step.files.length > 0 && <FilePreviews files={step.files} />}
      {step.output && step.state === 'done' && node.kind !== 'trigger' && node.kind !== 'asset' && node.kind !== 'image' && node.kind !== 'video' && <p className="wf-output">{step.output}</p>}
    </div>
  )
}

export const WorkflowNodeCard = memo(function WorkflowNodeCard(props: CardProps) {
  const { node, step, selected, running, onGrab, onPortOut, onPortIn, onRunStep, onAnswer } = props
  const info = kindInfo(node.kind)
  const Icon = ICONS[node.kind]
  const runnable = node.kind !== 'note' && node.kind !== 'trigger'
  return (
    <div className={`wf-node kind-${node.kind}${selected ? ' selected' : ''}${step ? ` state-${step.state}` : ''}`}
      style={{ transform: `translate(${node.x}px, ${node.y}px)`, width: NODE_W }} data-node={node.id}
      onPointerUp={() => onPortIn(node.id)}>
      <div className="wf-node-head" onPointerDown={(e) => onGrab(e, node.id)}>
        <Icon size={14} aria-hidden="true" /><span>{info.label}</span>
      </div>
      <div className="wf-node-body"><Fields {...props} /></div>
      {step && <StepResult node={node} step={step} onAnswer={onAnswer} />}
      {runnable && <button className="wf-run-step nodrag" disabled={running} onClick={() => onRunStep(node.id)}>
        Run step <Play size={11} />
      </button>}
      {info.ins && <span className="wf-port in" aria-hidden="true" />}
      {info.outs && node.kind !== 'condition' && <span className="wf-port out" onPointerDown={(e) => onPortOut(e, node.id)} />}
      {node.kind === 'condition' && <>
        <span className="wf-port out yes" title="Yes" onPointerDown={(e) => onPortOut(e, node.id, 'yes')} />
        <span className="wf-port out no" title="No" onPointerDown={(e) => onPortOut(e, node.id, 'no')} />
      </>}
    </div>
  )
})
