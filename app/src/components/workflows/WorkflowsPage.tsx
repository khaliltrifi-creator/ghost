/** The Workflows page (9 Dec 2026, KHA-66): a start page with templates and your workflows, and the board for one
 *  workflow with its name, On/Paused switch, Run workflow and the run's live progress. Saved on the hub as you edit;
 *  undo with ⌘Z. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, History, LayoutGrid, Pause, Play, Plus, Square, Trash2 } from 'lucide-react'
import { hub, type HubMessage } from '../../lib/hub'
import { useGroove } from '../../lib/store'
import { kindInfo, TEMPLATES, type WfRun, type Workflow } from '../../lib/workflows'
import { HistoryPanel } from './HistoryPanel'
import { WorkflowBoard } from './WorkflowBoard'
import '../../styles/workflows.css'

const SAVE_MS = 600
const UNDO_KEEP = 60

function Preview({ workflow }: { workflow: Workflow }) {
  const steps = workflow.nodes.filter((n) => n.kind !== 'note').slice(0, 5)
  return (
    <div className="wf-preview" aria-hidden="true">
      {steps.map((n, i) => <span key={n.id} className={`wf-chip kind-${n.kind}`} style={{ marginTop: i % 2 ? 18 : 0 }}>{kindInfo(n.kind).label}</span>)}
    </div>
  )
}

function StartPage({ workflows, runs, onOpen, onCreate }: {
  workflows: Workflow[]; runs: Record<string, WfRun[]>; onOpen: (id: string) => void; onCreate: (wf: Workflow) => void
}) {
  const bots = useGroove((s) => s.bots)
  const main = (bots.find((b) => b.home) ?? bots.find((b) => b.profile === 'default') ?? bots[0])?.profile ?? 'default'
  return (
    <div className="wf-start scroll">
      {workflows.length > 0 && <>
        <h2>Your workflows</h2>
        <div className="wf-grid">
          {workflows.map((w) => {
            const last = runs[w.id]?.[0]
            return (
              <button key={w.id} className="wf-tile" onClick={() => onOpen(w.id)}>
                <Preview workflow={w} />
                <b>{w.name}</b>
                <small>{w.active ? 'On' : 'Paused'}{last ? ` · last run ${new Date(last.started * 1000).toLocaleString()}: ${last.state}` : ''}</small>
              </button>
            )
          })}
        </div>
      </>}
      <h2>Start from a template</h2>
      <div className="wf-grid">
        {TEMPLATES.map((t) => {
          const sample = t.build(main)
          return (
            <button key={t.name} className="wf-tile" onClick={() => onCreate(t.build(main))}>
              {t.blurb ? <Preview workflow={sample} /> : <div className="wf-preview blank"><Plus size={18} /></div>}
              <b>{t.name}</b>
              {t.blurb && <small>{t.blurb}</small>}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function Switcher({ workflows, current, onOpen, onHome }: { workflows: Workflow[]; current?: Workflow; onOpen: (id: string) => void; onHome: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="wf-switcher">
      <button className="pill-btn" onClick={() => setOpen(!open)} aria-expanded={open}>
        <LayoutGrid size={14} /> All workflows <span className="wf-count">{workflows.length}</span> <ChevronDown size={13} />
      </button>
      {open && <>
        <div className="menu-scrim" onClick={() => setOpen(false)} />
        <div className="menu wf-switch-menu">
          <button className="menu-item" onClick={() => { onHome(); setOpen(false) }}><Plus size={14} /> New from a template</button>
          {workflows.map((w) => (
            <button key={w.id} className={`menu-item${w.id === current?.id ? ' on' : ''}`} onClick={() => { onOpen(w.id); setOpen(false) }}>
              <span className={`wf-dot${w.active ? ' on' : ''}`} /> {w.name}
            </button>
          ))}
        </div>
      </>}
    </div>
  )
}

export default function WorkflowsPage() {
  const bots = useGroove((s) => s.bots)
  const say = useGroove((s) => s.say)
  const [workflows, setWorkflows] = useState<Workflow[]>([])
  const [runs, setRuns] = useState<Record<string, WfRun[]>>({})
  const [live, setLive] = useState<Record<string, WfRun>>({})
  const [openId, setOpenId] = useState<string>()
  const [error, setError] = useState<string>()
  const timers = useRef(new Map<string, number>())
  const undo = useRef<Workflow[]>([])
  const redo = useRef<Workflow[]>([])
  const lastPush = useRef(0)

  useEffect(() => {
    const load = () => hub.rest<{ workflows: Workflow[]; runs: Record<string, WfRun[]>; live: WfRun[] }>('/api/workflows')
      .then((d) => {
        // A workflow a bot saved comes in; one Owner is editing here keeps its unsaved changes.
        setWorkflows((mine) => d.workflows.map((w) => (timers.current.has(w.id) ? mine.find((m) => m.id === w.id) ?? w : w)))
        setRuns(d.runs)
        setLive(Object.fromEntries(d.live.map((r) => [r.workflow, r])))
      })
      .catch((e: Error) => setError(`Workflows are unavailable: ${e.message}`))
    void load()
    return hub.on((msg: HubMessage) => {
      if (msg.type === 'workflows.changed') { void load(); return }
      if (msg.type !== 'workflow.run') return
      const run = msg.run as WfRun
      if (run.state === 'running') setLive((l) => ({ ...l, [run.workflow]: run }))
      else {
        setLive((l) => { const { [run.workflow]: _gone, ...rest } = l; return rest })
        setRuns((r) => ({ ...r, [run.workflow]: [run, ...(r[run.workflow] ?? []).filter((x) => x.id !== run.id)].slice(0, 30) }))
      }
    })
  }, [])

  const persist = useCallback((wf: Workflow) => {
    window.clearTimeout(timers.current.get(wf.id))
    timers.current.set(wf.id, window.setTimeout(() => {
      hub.rest('/api/workflows/save', { workflow: wf }).catch((e: Error) => say(`Not saved: ${e.message}`))
        .finally(() => timers.current.delete(wf.id))
    }, SAVE_MS))
  }, [say])

  const current = workflows.find((w) => w.id === openId)

  const update = useCallback((next: Workflow, record = true) => {
    setWorkflows((list) => {
      const before = list.find((w) => w.id === next.id)
      if (record && before && Date.now() - lastPush.current > 400) {
        undo.current = [...undo.current, before].slice(-UNDO_KEEP)
        redo.current = []
        lastPush.current = Date.now()
      }
      return before ? list.map((w) => (w.id === next.id ? next : w)) : [...list, next]
    })
    persist(next)
  }, [persist])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' || !current) return
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea')) return
      const from = e.shiftKey ? redo : undo
      const to = e.shiftKey ? undo : redo
      const prev = from.current.filter((w) => w.id === current.id).pop()
      if (!prev) return
      e.preventDefault()
      from.current = from.current.filter((w) => w !== prev)
      to.current = [...to.current, current]
      update(prev, false)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [current, update])

  const create = (wf: Workflow) => {
    const unique = workflows.some((w) => w.name === wf.name) ? { ...wf, name: `${wf.name} ${workflows.length + 1}` } : wf
    update(unique, false)
    setOpenId(unique.id)
  }
  const remove = async () => {
    if (!current || !window.confirm(`Delete “${current.name}”? This can't be undone.`)) return
    await hub.rest('/api/workflows/delete', { id: current.id }).catch((e: Error) => say(e.message))
    setWorkflows((list) => list.filter((w) => w.id !== current.id))
    setOpenId(undefined)
  }
  const runNow = async (node?: string) => {
    if (!current) return
    window.clearTimeout(timers.current.get(current.id))
    try {
      await hub.rest('/api/workflows/save', { workflow: current })
      await hub.rest('/api/workflows/run', { id: current.id, node })
    } catch (e) { say(`Not started: ${(e as Error).message}`) }
  }
  const [historyOpen, setHistoryOpen] = useState(false)
  const [shownRun, setShownRun] = useState<string>()
  useEffect(() => setShownRun(undefined), [openId])
  const picked = shownRun ? runs[current?.id ?? '']?.find((r) => r.id === shownRun) : undefined
  const run = current ? live[current.id] ?? picked ?? runs[current.id]?.[0] : undefined
  const botName = (p: string) => bots.find((b) => b.profile === p)?.name ?? p
  const restore = (version: Workflow) => {
    if (!current) return
    const back = { ...current, name: version.name, nodes: version.nodes, edges: version.edges, lead: version.lead }
    update(back)
    window.clearTimeout(timers.current.get(current.id))
    timers.current.delete(current.id)
    hub.rest('/api/workflows/save', { workflow: back, by: 'restore' }).catch((e: Error) => say(`Not restored: ${e.message}`))
  }
  const running = !!(current && live[current.id])
  const botList = useMemo(() => bots.filter((b) => !b.hidden).map((b) => ({ profile: b.profile, name: b.name })), [bots])

  return (
    <div className="wf-page">
      <header className="wf-top drag" data-tauri-drag-region>
        <Switcher workflows={workflows} current={current} onOpen={setOpenId} onHome={() => setOpenId(undefined)} />
        {current && <>
          <input className="wf-name no-drag" value={current.name} aria-label="Workflow name" maxLength={80}
            onChange={(e) => update({ ...current, name: e.target.value })} />
          <div className="wf-top-actions no-drag">
            <button className={`pill-btn wf-state${current.active ? ' on' : ''}`} onClick={() => update({ ...current, active: !current.active })}
              title={current.active ? 'Scheduled runs are on. Click to pause.' : 'Paused: only runs by hand. Click to turn on.'}>
              {current.active ? <><Play size={13} /> On</> : <><Pause size={13} /> Paused</>}
            </button>
            <button className={`icon-btn${historyOpen ? ' on' : ''}`} onClick={() => setHistoryOpen(!historyOpen)} aria-label="History" title="Outputs and versions">
              <History size={15} /></button>
            <button className="icon-btn" onClick={remove} aria-label="Delete workflow"><Trash2 size={15} /></button>
            {running && run
              ? <button className="pill-btn" onClick={() => hub.rest('/api/workflows/stop', { run: run.id })}><Square size={13} /> Stop</button>
              : <button className="pill-btn primary" onClick={() => void runNow()}><Play size={13} /> Run workflow</button>}
          </div>
        </>}
      </header>
      {error && <div className="empty-note">{error}</div>}
      {current ? (
        <div className="wf-main">
          <WorkflowBoard workflow={current} run={run} running={running} bots={botList} onChange={update}
            onRunStep={(node) => void runNow(node)}
            onAnswer={(node, approve) => run && void hub.rest('/api/workflows/answer', { run: run.id, node, approve })} />
          {historyOpen && <HistoryPanel workflow={current} runs={runs[current.id] ?? []} shownRun={run?.id} botName={botName}
            onShowRun={setShownRun} onRestore={restore} onClose={() => setHistoryOpen(false)} />}
        </div>
      ) : !error && <StartPage workflows={workflows} runs={runs} onOpen={setOpenId} onCreate={create} />}
    </div>
  )
}
