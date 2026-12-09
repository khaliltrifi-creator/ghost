/** The Attachments step's editor (KHA-68): add pictures, videos and files from the computer (uploaded to the hub), or
 *  paste a link or a file or folder path. Drop files on it too. Plus the file previews a step's result shows. */
import { useRef, useState, type DragEvent } from 'react'
import { File, FileAudio, Folder, Image as ImageIcon, Link2, Loader2, Paperclip, Video, X, type LucideIcon } from 'lucide-react'
import { hub } from '../../lib/hub'
import { attachItems, attachLabel, type Attachment, type AttachType, type WfNode } from '../../lib/workflows'

const ICON: Record<AttachType, LucideIcon> = { image: ImageIcon, video: Video, audio: FileAudio, file: File, folder: Folder, link: Link2 }
const MAX_ITEMS = 40

export function AttachmentFields({ node, onField }: { node: WfNode; onField: (id: string, key: string, value: string) => void }) {
  const items = attachItems(node.fields)
  const input = useRef<HTMLInputElement>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(0)
  const [error, setError] = useState<string>()
  const [over, setOver] = useState(false)
  // The latest list, so uploads that finish one after another all land.
  const latest = useRef(items)
  latest.current = items

  const save = (next: string[]) => {
    latest.current = next
    onField(node.id, 'items', next.join('\n'))
  }
  const addLine = (line: string) => {
    const clean = line.trim().replace(/^["']|["']$/g, '')
    if (!clean) return
    if (latest.current.length >= MAX_ITEMS) { setError(`At most ${MAX_ITEMS} attachments.`); return }
    if (!latest.current.includes(clean)) save([...latest.current, clean])
  }
  const upload = async (files: FileList | File[]) => {
    setError(undefined)
    for (const file of Array.from(files)) {
      setBusy((n) => n + 1)
      try {
        const up = await hub.upload('default', file, file.name)
        addLine(`upload:${up.id}:${up.name}`)
      } catch (e) {
        setError(`${file.name}: ${(e as Error).message}`)
      } finally {
        setBusy((n) => n - 1)
      }
    }
  }
  const drop = (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    if (e.dataTransfer.files.length) void upload(e.dataTransfer.files)
    else addLine(e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain'))
  }

  return (
    <div className={`wf-attach nodrag${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true) }}
      onDragLeave={() => setOver(false)} onDrop={drop}>
      {items.length > 0 && <ul className="wf-attach-list">
        {items.map((item) => {
          const { name, type } = attachLabel(item)
          const Icon = ICON[type]
          return (
            <li key={item} title={item.startsWith('upload:') ? name : item}>
              <Icon size={13} aria-hidden="true" /><span>{name}</span>
              <button className="wf-attach-x" aria-label={`Remove ${name}`} onClick={() => save(items.filter((x) => x !== item))}><X size={12} /></button>
            </li>
          )
        })}
      </ul>}
      <div className="wf-attach-row">
        <button className="pill-btn" onClick={() => input.current?.click()} disabled={busy > 0}>
          {busy ? <Loader2 size={13} className="spin" /> : <Paperclip size={13} />} Add files
        </button>
        <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files) void upload(e.target.files); e.target.value = '' }} />
      </div>
      <input className="wf-input" value={typed} placeholder="Paste a link, or a file or folder path, then Enter"
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addLine(typed); setTyped('') } }} />
      <textarea className="wf-input" rows={2} value={node.fields.note ?? ''} maxLength={2000} placeholder="What these are for (optional)"
        onChange={(e) => onField(node.id, 'note', e.target.value)} />
      {error && <p className="wf-error">{error}</p>}
    </div>
  )
}

/** The files and links a step's result carries: pictures and videos shown, the rest as chips that open the file. */
export function FilePreviews({ files }: { files: Attachment[] }) {
  const media = files.filter((f) => f.type === 'image' || f.type === 'video').slice(0, 6)
  const rest = files.filter((f) => !media.includes(f))
  return (
    <div className="wf-files nodrag">
      {media.length > 0 && <div className="wf-media">
        {media.map((f) => f.type === 'image'
          ? <a key={f.ref} href={hub.localFile(f.ref)} target="_blank" rel="noreferrer"><img src={hub.localFile(f.ref)} alt={f.name} loading="lazy" /></a>
          : <video key={f.ref} src={hub.localFile(f.ref)} controls preload="metadata" />)}
      </div>}
      {rest.map((f) => {
        const Icon = ICON[f.type]
        const href = f.type === 'link' ? f.ref : f.type === 'folder' ? undefined : hub.localFile(f.ref)
        return href
          ? <a key={f.ref} className="wf-chip-file" href={href} target="_blank" rel="noreferrer"><Icon size={12} /> {attachLabel(f.ref).name}</a>
          : <span key={f.ref} className="wf-chip-file" title={f.ref}><Icon size={12} /> {f.name}</span>
      })}
    </div>
  )
}
