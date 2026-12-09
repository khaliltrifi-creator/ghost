/**
 * The right-click menu on the Mac and PC (lib/contextMenu.ts). One for the whole app, drawn at the pointer.
 * Also stops the web view's own menu ("Reload") everywhere except text boxes and selected text.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight } from 'lucide-react'
import { placeMenu, useContextMenu, wantsSystemMenu, type MenuItem } from '../lib/contextMenu'
import { usePhoneLayout } from '../lib/phoneLayout'

function MenuList({ items, x, y, onDone, nested = false }: { items: MenuItem[]; x: number; y: number; onDone: () => void; nested?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number }>({ left: x, top: y })
  const [focus, setFocus] = useState(-1)
  const [sub, setSub] = useState<{ index: number; x: number; y: number }>()
  useLayoutEffect(() => {
    const el = box.current
    if (el) setAt(placeMenu(x, y, el.offsetWidth, el.offsetHeight, window.innerWidth, window.innerHeight))
  }, [x, y, items])
  useEffect(() => { if (!nested) box.current?.focus() }, [nested])
  const pick = (item: MenuItem, index: number, el?: HTMLElement | null) => {
    if (item.disabled) return
    if (item.submenu?.length) {
      const r = el?.getBoundingClientRect()
      setSub({ index, x: r ? r.right - 4 : x, y: r ? r.top - 5 : y })
      return
    }
    onDone()
    item.run?.()
  }
  const live = items.map((item, i) => (item.disabled ? -1 : i)).filter((i) => i >= 0)
  return (
    <>
      <div ref={box} className="ctx-menu" role="menu" tabIndex={-1} style={{ left: at.left, top: at.top } as CSSProperties}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            const pos = live.indexOf(focus)
            const next = e.key === 'ArrowDown' ? live[(pos + 1) % live.length] : live[(pos - 1 + live.length) % live.length]
            setFocus(next ?? -1)
            box.current?.querySelectorAll<HTMLElement>('.ctx-item')[next ?? 0]?.focus()
          } else if (e.key === 'ArrowRight' && focus >= 0 && items[focus]?.submenu) {
            pick(items[focus]!, focus, box.current?.querySelectorAll<HTMLElement>('.ctx-item')[focus])
          }
        }}>
        {items.map((item, i) => (
          <div key={item.id} role="none">
            {item.divider && i > 0 && <div className="ctx-divider" role="separator" />}
            <button type="button" role="menuitem" className={`ctx-item${item.danger ? ' danger' : ''}${sub?.index === i ? ' open' : ''}`}
              disabled={item.disabled} aria-haspopup={item.submenu ? 'menu' : undefined}
              onMouseEnter={(e) => { setFocus(i); if (item.submenu) pick(item, i, e.currentTarget); else setSub(undefined) }}
              onClick={(e) => pick(item, i, e.currentTarget)}>
              {item.icon ? <item.icon size={15} aria-hidden /> : <span className="ctx-icon-gap" />}
              <span>{item.label}</span>
              {item.submenu && <ChevronRight size={14} className="ctx-more" aria-hidden />}
            </button>
          </div>
        ))}
      </div>
      {sub && items[sub.index]?.submenu && <MenuList items={items[sub.index]!.submenu!} x={sub.x} y={sub.y} onDone={onDone} nested />}
    </>
  )
}

export function ContextMenu() {
  const phone = usePhoneLayout()
  const open = useContextMenu((s) => s.open)
  const close = useContextMenu((s) => s.close)
  // No "Reload" menu from the web view: a right-click on a part without its own menu opens nothing (as OpenBot).
  useEffect(() => {
    if (phone) return
    const stop = (e: MouseEvent) => { if (!e.defaultPrevented && !wantsSystemMenu(e.target)) e.preventDefault() }
    window.addEventListener('contextmenu', stop)
    return () => window.removeEventListener('contextmenu', stop)
  }, [phone])
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!(e.target instanceof Element) || !e.target.closest('.ctx-menu')) close() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('wheel', away, true)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('wheel', away, true)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [open, close])
  if (!open || phone) return null
  return createPortal(<MenuList key={`${open.x},${open.y}`} items={open.items} x={open.x} y={open.y} onDone={close} />, document.body)
}
