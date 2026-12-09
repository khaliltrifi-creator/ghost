/** A workflow's History panel (KHA-70): its past runs with their results and files (pick one to see it on the board),
 *  and its earlier versions (restore one; the current one is kept as a version too, so a restore can be undone). */
import { useEffect, useState } from 'react'
import { RotateCcw, X } from 'lucide-react'
import { hub } from '../../lib/hub'
import type { WfRun, Workflow } from '../../lib/workflows'
import { FilePreviews } from './AttachmentFields'

interface Version { at: number; by: string; workflow: Workflow }

const REFRESH_MS = 1200

const STATE: Record<string, string> = { done: 'Done', failed: 'Failed', declined: 'Declined', stopped: 'Stopped', running: 'Running' }
const when = (s: number) => new Date(s * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function resultOf(run: WfRun) {
  const steps = Object.values(run.steps).sort((a, b) => (a.finished ?? 0) - (b.finished ?? 0))
  const last = [...steps].reverse().find((s) => s.output || s.files?.length)
  const files = steps.flatMap((s) => s.files ?? []).filter((f, i, all) => all.findIndex((g) => g.ref === f.ref) === i)
  return { text: last?.output ?? steps.find((s) => s.error)?.error ?? '', files }
}

function Runs({ runs, shown, onShow }: { runs: WfRun[]; shown?: string; onShow: (id: string) => void }) {
  if (!runs.length) return <p className="wf-note wf-hist-empty">No runs yet. Run the workflow and its results show here.</p>
  return (
    <ul className="wf-hist-list">
      {runs.map((r) => {
        const { text, files } = resultOf(r)
        return (
          <li key={r.id} className={r.id === shown ? 'on' : ''}>
            <button className="wf-hist-row" onClick={() => onShow(r.id)}>
              <span className={`wf-hist-state state-${r.state}`}>{STATE[r.state] ?? r.state}</span>
              <span className="wf-hist-when">{when(r.started)}{r.reason === 'schedule' ? ' · scheduled' : ''}</span>
            </button>
            {text && <p className="wf-hist-text">{text}</p>}
            {files.length > 0 && <FilePreviews files={files} />}
          </li>
        )
      })}
    </ul>
  )
}

function Versions({ workflow, botName, onRestore }: { workflow: Workflow; botName: (p: string) => string; onRestore: (w: Workflow) => void }) {
  const [rows, setRows] = useState<Version[]>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    // After an edit is saved (the page waits SAVE_MS before saving), so the list shows it.
    const t = window.setTimeout(() => {
      hub.rest<{ versions: Version[] }>(`/api/workflows/versions?id=${encodeURIComponent(workflow.id)}`)
        .then((d) => setRows(d.versions)).catch((e: Error) => setError(e.message))
    }, rows ? REFRESH_MS : 0)
    return () => window.clearTimeout(t)
  }, [workflow])  // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <p className="wf-error">{error}</p>
  if (!rows) return <p className="wf-note wf-hist-empty">Loading…</p>
  if (!rows.length) return <p className="wf-note wf-hist-empty">No earlier versions yet. Each change you or a bot makes is kept here.</p>
  return (
    <ul className="wf-hist-list">
      {rows.map((v, i) => (
        <li key={v.at}>
          <div className="wf-hist-row static">
            <span className="wf-hist-when">{when(v.at)}</span>
            <span className="wf-hist-by">{v.by === 'you' ? 'You' : v.by === 'restore' ? 'You, restored' : v.by === 'earlier' ? 'Before history' : botName(v.by)}</span>
          </div>
          <p className="wf-hist-text">{v.workflow.name} · {v.workflow.nodes.filter((n) => n.kind !== 'note').length} steps</p>
          {i === 0 ? <span className="wf-note">Current version</span>
            : <button className="pill-btn wf-hist-restore" onClick={() => onRestore(v.workflow)}><RotateCcw size={12} /> Restore</button>}
        </li>
      ))}
    </ul>
  )
}

export function HistoryPanel({ workflow, runs, shownRun, botName, onShowRun, onRestore, onClose }: {
  workflow: Workflow; runs: WfRun[]; shownRun?: string; botName: (p: string) => string
  onShowRun: (id: string) => void; onRestore: (w: Workflow) => void; onClose: () => void
}) {
  const [tab, setTab] = useState<'runs' | 'versions'>('runs')
  return (
    <aside className="wf-history" aria-label="History">
      <div className="wf-hist-head">
        <div className="wf-hist-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'runs'} className={tab === 'runs' ? 'on' : ''} onClick={() => setTab('runs')}>Outputs</button>
          <button role="tab" aria-selected={tab === 'versions'} className={tab === 'versions' ? 'on' : ''} onClick={() => setTab('versions')}>Versions</button>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close history"><X size={15} /></button>
      </div>
      <div className="wf-hist-body scroll">
        {tab === 'runs' ? <Runs runs={runs} shown={shownRun} onShow={onShowRun} />
          : <Versions workflow={workflow} botName={botName} onRestore={onRestore} />}
      </div>
    </aside>
  )
}
