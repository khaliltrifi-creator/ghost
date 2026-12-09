/** The page column at the window's left edge on the PC, Mac and web app (Owner, 9 Dec 2026: "move Plugins and Canvas
 *  to a column at the side, like OpenBot"). One icon per page, the split usage circle and Settings at the bottom.
 *  The phone keeps its own Home layout and never shows it. */
import { MessagesSquare, Network, Plug, Settings, Sparkles, Workflow, type LucideIcon } from 'lucide-react'
import { useGroove, type Page } from '../lib/store'
import { UsageMeter } from './UsageMeter'

interface RailItem { page: Page; label: string; icon: LucideIcon }

const ITEMS: readonly RailItem[] = [
  { page: 'chat', label: 'Bots', icon: MessagesSquare },
  { page: 'workflows', label: 'Workflows', icon: Workflow },
  { page: 'canvas', label: 'Canvas', icon: Network },
  { page: 'skills', label: 'Skills', icon: Sparkles },
  { page: 'connectors', label: 'Plugins', icon: Plug },
]

function RailButton({ item, current }: { item: RailItem; current: boolean }) {
  const set = useGroove((s) => s.set)
  const Icon = item.icon
  return (
    <button className="rail-btn no-drag" aria-label={item.label} aria-current={current ? 'page' : undefined}
      onClick={() => set({ page: item.page })}>
      <Icon size={19} strokeWidth={2} aria-hidden="true" />
      <span className="rail-tip" aria-hidden="true">{item.label}</span>
    </button>
  )
}

export function PageRail() {
  const page = useGroove((s) => s.page)
  const set = useGroove((s) => s.set)
  return (
    <nav className="page-rail drag" data-tauri-drag-region aria-label="Pages">
      <div className="rail-items">
        {ITEMS.map((item) => <RailButton key={item.page} item={item} current={page === item.page} />)}
      </div>
      <div className="rail-foot">
        <div className="rail-usage no-drag"><UsageMeter /></div>
        <button className="rail-btn no-drag" aria-label="Settings" aria-current={page === 'settings' ? 'page' : undefined}
          onClick={() => set({ page: 'settings' })}>
          <Settings size={19} strokeWidth={2} aria-hidden="true" />
          <span className="rail-tip" aria-hidden="true">Settings</span>
        </button>
      </div>
    </nav>
  )
}
