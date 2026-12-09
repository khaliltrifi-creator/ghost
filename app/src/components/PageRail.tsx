/** The page column at the window's left edge on the PC, Mac and web app (Owner, 9 Dec 2026: "move Plugins and Canvas
 *  to a column at the side, like OpenBot"). One icon per page, then the split usage circle and the owner's letter at
 *  the bottom, which opens Settings (KHA-72: it replaced the gear and the sidebar's "You" row).
 *  The phone keeps its own Home layout and never shows it. */
import { ListChecks, MessagesSquare, Network, Plug, Sparkles, Workflow, type LucideIcon } from 'lucide-react'
import { useGroove, type Page } from '../lib/store'
import { UsageMeter } from './UsageMeter'
import { useNeedsYou } from './TasksPage'
import { initials } from '../lib/initials'

interface RailItem { page: Page; label: string; icon: LucideIcon }

const ITEMS: readonly RailItem[] = [
  { page: 'chat', label: 'Bots', icon: MessagesSquare },
  { page: 'tasks', label: 'Threads', icon: ListChecks },
  { page: 'workflows', label: 'Workflows', icon: Workflow },
  { page: 'canvas', label: 'Canvas', icon: Network },
  { page: 'skills', label: 'Skills', icon: Sparkles },
  { page: 'connectors', label: 'Plugins', icon: Plug },
]

function RailButton({ item, current, badge = 0 }: { item: RailItem; current: boolean; badge?: number }) {
  const set = useGroove((s) => s.set)
  const Icon = item.icon
  const label = badge ? `${item.label}, ${badge} waiting for you` : item.label
  return (
    <button className="rail-btn no-drag" aria-label={label} aria-current={current ? 'page' : undefined}
      onClick={() => set({ page: item.page })}>
      <Icon size={19} strokeWidth={2} aria-hidden="true" />
      {badge > 0 && <span className="rail-badge" aria-hidden="true">{badge > 9 ? '9+' : badge}</span>}
      <span className="rail-tip" aria-hidden="true">{label}</span>
    </button>
  )
}

export function PageRail() {
  const page = useGroove((s) => s.page)
  const set = useGroove((s) => s.set)
  const userName = useGroove((s) => s.userName)
  const waiting = useNeedsYou()
  const me = userName.trim() || 'You'
  return (
    <nav className="page-rail drag" data-tauri-drag-region aria-label="Pages">
      <div className="rail-items">
        {ITEMS.map((item) => <RailButton key={item.page} item={item} current={page === item.page} badge={item.page === 'tasks' ? waiting : 0} />)}
      </div>
      <div className="rail-foot">
        <div className="rail-usage no-drag"><UsageMeter /></div>
        <button className="rail-btn rail-me no-drag" aria-label={`${me}: Settings`} aria-current={page === 'settings' ? 'page' : undefined}
          onClick={() => set({ page: 'settings' })}>
          <span className="me-badge" aria-hidden="true">{initials(userName || 'You')}</span>
          <span className="rail-tip" aria-hidden="true">{me} · Settings</span>
        </button>
      </div>
    </nav>
  )
}
