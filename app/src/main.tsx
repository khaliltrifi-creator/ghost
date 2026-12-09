import './lib/webAppearance'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './styles/tokens.css'
import './styles/base.css'
import './styles/app.css'
import './styles/mobile.css'
import './styles/desktop.css'
import './styles/polish.css'
import './styles/quickAsk.css'
import './styles/approvals.css'
import './styles/pcPolish.css'
import './styles/island.css'
import { App } from './App'
import { isMacDesktop, isTauri, isWindowsDesktop } from './lib/hub'
import { routeExternalLinks } from './lib/open'
import { installLabelledCopy } from './lib/copyChat'
import { installFocusRing } from './lib/focusRing'

if (isTauri()) document.documentElement.classList.add('tauri')
// The Mac app keeps macOS's own window buttons (tauri.macos.conf.json), so it draws no Windows ones.
if (isTauri() && isMacDesktop()) document.documentElement.classList.add('mac')
routeExternalLinks()
installLabelledCopy()
installFocusRing()

// The floating Ask box (quick_ask.rs, Mac and Windows) is a second window on the same page: it draws only the box.
const windowLabel = () =>
  isTauri() ? (window as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } })
    .__TAURI_INTERNALS__?.metadata?.currentWindow?.label : undefined
const isQuickAskWindow = () => windowLabel() === 'quick'

// The island at the top of the screen (island.rs, Mac) is a third window on the same page: it draws only the pill.
if (windowLabel() === 'island') {
  document.documentElement.classList.add('island-window')
  void import('./components/Island').then(({ Island }) => createRoot(document.getElementById('root')!).render(<Island />))
} else if (isQuickAskWindow()) {
  document.documentElement.classList.add('quick-ask-window')
  // Windows draws the box with its own Acrylic glass and smaller corners (quick_ask_windows.rs).
  if (isWindowsDesktop()) document.documentElement.classList.add('quick-ask-windows')
  void import('./components/QuickAsk').then(({ QuickAsk }) => createRoot(document.getElementById('root')!).render(<QuickAsk />))
} else {
  createRoot(document.getElementById('root')!).render(<App />)
}
