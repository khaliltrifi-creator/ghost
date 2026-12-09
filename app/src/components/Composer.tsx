import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { EditorContent, Extension, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Mention from '@tiptap/extension-mention'
import Placeholder from '@tiptap/extension-placeholder'
import Suggestion, { type SuggestionOptions } from '@tiptap/suggestion'
import { PluginKey } from '@tiptap/pm/state'
import { ArrowUp, AudioLines, Camera, ChevronDown, ChevronLeft, Clock, Cpu, FileText, FolderOpen, Image, Mic, Plus, Puzzle, Sparkles, Square, X, Zap, Brain, Wand2 } from 'lucide-react'
import { ModelPicker } from './ModelPicker'
import { shortModel } from '../lib/models'
import { hub, isTauri, computerWord } from '../lib/hub'
import { useGroove } from '../lib/store'
import { usePhoneLayout } from '../lib/phoneLayout'
import { usePhoneBackDismiss } from '../lib/phoneBack'
import { useVoiceRecording } from '../lib/voiceRecording'
import { phoneHaptic } from '../lib/nativeActions'
import { isLongText, pastedTextName } from '../lib/files'
import { Avatar } from './Avatar'
import type { Attachment, Bot } from '../types'

type Choice = { id: string; label: string; hint: string; bot?: Bot; type?: string; note?: string }
interface Picker {
  commands: { name: string; description: string }[]
  skills: { name: string }[]
  plugins: { name: string; connected?: boolean }[]
  files: { id: string; name: string }[]
  routines?: { id: string; name: string }[]
}

interface Suggest {
  items: Choice[]
  index: number
  command: (choice: Choice) => void
}

const slashKey = new PluginKey('grooveSlash')
const emptyPicker: Picker = { commands: [], skills: [], plugins: [], files: [], routines: [] }

function matching(choices: Choice[], query: string, limit = 12) {
  const q = query.toLowerCase()
  return choices.filter((c) => [c.id, c.label, c.hint].some((v) => v.toLowerCase().includes(q))).slice(0, limit)
}

/** The small icon shown for a non-bot @-mention row (a bot shows its avatar instead). */
function mentionIcon(type?: string) {
  if (type === 'Routine') return <Clock size={15} />
  if (type === 'Plugin') return <Puzzle size={15} />
  if (type === 'Skill') return <Sparkles size={15} />
  return <FileText size={15} />
}

type Tier = 'auto' | 'fast' | 'deep'
const TIERS: { id: Tier; label: string; hint: string; icon: typeof Zap }[] = [
  { id: 'auto', label: 'Auto', hint: 'Picks fast or deep per message', icon: Wand2 },
  { id: 'fast', label: 'Fast', hint: 'Quick answers on the fast model', icon: Zap },
  { id: 'deep', label: 'Deep', hint: 'Reasoning on the frontier model', icon: Brain },
]

export function Composer({ bot, chatKey = bot.profile }: { bot: Bot; chatKey?: string }) {
  const profile = bot.profile
  // Messages, replies and drafts belong to the open chat: the bot's own or one of its task threads.
  const key = chatKey
  const send = useGroove((s) => s.send)
  const stop = useGroove((s) => s.stop)
  const say = useGroove((s) => s.say)
  const status = useGroove((s) => s.chats[key]?.status ?? 'idle')
  const reply = useGroove((s) => s.replyTo[key])
  const setReply = useGroove((s) => s.setReply)
  const [suggest, setSuggest] = useState<Suggest | null>(null)
  const [files, setFiles] = useState<Attachment[]>([])
  const [uploading, setUploading] = useState(0)
  const [empty, setEmpty] = useState(true)
  const [tier, setTier] = useState<Tier>('auto')
  const [tierOpen, setTierOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const modelWrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!modelOpen) return
    const closeOutside = (e: PointerEvent) => {
      if (e.target instanceof Node && !modelWrap.current?.contains(e.target)) setModelOpen(false)
    }
    const closeOnEscape = (e: KeyboardEvent) => { if (e.key === 'Escape') setModelOpen(false) }
    document.addEventListener('pointerdown', closeOutside, true)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [modelOpen])
  const [attachOpen, setAttachOpen] = useState(false)
  usePhoneBackDismiss(tierOpen, () => setTierOpen(false))
  usePhoneBackDismiss(modelOpen, () => setModelOpen(false))
  useEffect(() => { if (modelOpen && !useGroove.getState().models.length) void useGroove.getState().loadModels().catch(() => {}) }, [modelOpen])
  usePhoneBackDismiss(attachOpen, () => setAttachOpen(false))
  const phone = usePhoneLayout()
  const voiceGesture = useRef<{ x: number; y: number; id: number } | null>(null)
  const suggestRef = useRef<Suggest | null>(null)
  const pickerRef = useRef<{ profile: string; fetched: number; request: Promise<Picker> } | null>(null)
  const submitRef = useRef<() => void>(() => {})
  const fileInput = useRef<HTMLInputElement>(null)
  const photoInput = useRef<HTMLInputElement>(null)
  const cameraInput = useRef<HTMLInputElement>(null)
  const busy = status === 'thinking' || status === 'streaming' || status === 'sending' || status === 'stopping'
  const routed = bot.models?.mode && bot.models.mode !== 'single'

  const picker = (): Promise<Picker> => {
    if (hub.demo) return Promise.resolve(emptyPicker)
    if (pickerRef.current?.profile !== profile || Date.now() - pickerRef.current.fetched > 30000) {
      const request = hub.rest<Picker>(`/api/picker?profile=${encodeURIComponent(profile)}`).catch(() => emptyPicker)
      pickerRef.current = { profile, fetched: Date.now(), request }
    }
    return pickerRef.current.request
  }

  const renderChoices: NonNullable<SuggestionOptions<Choice, Choice>['render']> = () => {
    const show = (p: { items: Choice[]; command: (item: Choice) => void }) => {
      const next = { items: p.items, index: 0, command: p.command }
      suggestRef.current = next
      setSuggest(next)
    }
    const clear = () => {
      suggestRef.current = null
      setSuggest(null)
    }
    return {
      onStart: show,
      onUpdate: show,
      onExit: clear,
      onKeyDown: ({ event }) => {
        const current = suggestRef.current
        if (!current?.items.length) return false
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const delta = event.key === 'ArrowDown' ? 1 : -1
          const next = { ...current, index: (current.index + delta + current.items.length) % current.items.length }
          suggestRef.current = next
          setSuggest(next)
          return true
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          current.command(current.items[current.index]!)
          return true
        }
        if (event.key === 'Escape') clear()
        return false
      },
    }
  }

  const botChoices = (): Choice[] => useGroove.getState().bots
    .filter((b) => !b.hidden && b.profile !== profile)
    .map((b) => ({ id: b.profile, label: b.name, hint: b.role, bot: b }))

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: false, blockquote: false, bulletList: false, orderedList: false, listItem: false, codeBlock: false,
          horizontalRule: false, bold: false, italic: false, strike: false, code: false, link: false, underline: false,
        }),
        Placeholder.configure({ placeholder: `${phone ? 'Ask' : 'Message'} ${bot.name}${key !== profile ? ' in this thread' : ''}` }),
        Mention.configure({
          HTMLAttributes: { class: 'mention' },
          renderText: ({ node }) => `@${node.attrs.id}`,
          renderHTML: ({ node }) => ['span', { class: 'mention', 'data-id': node.attrs.id }, `@${node.attrs.label ?? node.attrs.id}`],
          suggestion: {
            char: '@',
            initialItems: botChoices().slice(0, 7),
            items: async ({ query }) => {
              const data = await picker()
              // All bots first, then routines, then plugins/connectors (Owner, 29 Nov 2026: the list dropped bots).
              const bots = matching(botChoices().map((b) => ({ ...b, type: 'Bot' })), query, 50)
              const routines = matching((data.routines ?? []).map((r) => ({ id: `routine:${r.id}`, label: r.name, hint: 'Routine', type: 'Routine' })), query, 50)
              const plugins = matching(data.plugins.map((p) => ({ id: `plugin:${p.name}`, label: p.name, hint: 'Plugin or connector', type: 'Plugin', note: p.connected ? 'connected' : undefined })), query, 50)
              const skills = matching(data.skills.map((s) => ({ id: `skill:${s.name}`, label: s.name, hint: 'Skill', type: 'Skill' })), query, query ? 12 : 3)
              const files = matching(data.files.map((f) => ({ id: `lib:${f.id}`, label: f.name, hint: 'Library file', type: 'File' })), query, query ? 12 : 3)
              return [...bots, ...routines, ...plugins, ...skills, ...files]
            },
            render: renderChoices,
          },
        }),
        Extension.create({
          name: 'grooveSlash',
          addProseMirrorPlugins() {
            return [Suggestion<Choice, Choice>({
              editor: this.editor,
              pluginKey: slashKey,
              char: '/',
              startOfLine: true,
              allow: ({ range }) => range.from === 1,
              items: async ({ query }) => matching((await picker()).commands
                .map((c) => ({ id: c.name, label: `/${c.name}`, hint: c.description })), query),
              command: ({ editor, range, props }) => editor.chain().focus().insertContentAt(range, {
                type: 'text', text: `${props.label} `,
              }).run(),
              render: renderChoices,
            })]
          },
        }),
      ],
      editorProps: {
        attributes: { class: 'composer-input selectable', spellcheck: 'true' },
        handleKeyDown: (_view, event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !suggestRef.current?.items.length) {
            event.preventDefault()
            submitRef.current()
            return true
          }
          return false
        },
        handlePaste: (_view, event) => {
          const data = event.clipboardData
          const list = Array.from(data?.files ?? [])
          // A copied image or screenshot often arrives only in `items` (not `files`); attach it like the + button
          // (Owner, 29 Nov 2026: pasting copied files kept being skipped).
          if (!list.length && data?.items) {
            for (const item of Array.from(data.items)) {
              if (item.kind === 'file') {
                const file = item.getAsFile()
                if (file) list.push(file)
              }
            }
          }
          if (list.length) { void addFiles(list); return true }
          // A very long paste goes in as a Markdown file, not a wall of text (Owner, 24 Nov).
          const text = data?.getData('text/plain') ?? ''
          if (!isLongText(text)) return false
          void addFiles([new File([text], pastedTextName(text), { type: 'text/markdown' })])
          return true
        },
      },
      content: draftToDoc(useGroove.getState().drafts[key] ?? ''),
      onUpdate: ({ editor }) => {
        setEmpty(editor.isEmpty)
        const text = editor.getText({ blockSeparator: '\n' })
        const s = useGroove.getState()
        if ((s.drafts[key] ?? '') !== text) s.set({ drafts: { ...s.drafts, [key]: text } })
      },
      onCreate: ({ editor }) => setEmpty(editor.isEmpty),
    },
    [key, phone, bot.name],
  )

  const addFiles = useCallback(
    async (list: File[]) => {
      for (const file of list.slice(0, 8)) {
        setUploading((n) => n + 1)
        try {
          const up = await hub.upload(profile, file, file.name || `pasted-${Date.now()}.png`)
          setFiles((f) => [...f, up])
        } catch (e) {
          say(`Upload failed: ${(e as Error).message}`)
        } finally {
          setUploading((n) => n - 1)
        }
      }
    },
    [profile, say],
  )

  useEffect(() => {
    const onDropFiles = (event: Event) => {
      const drop = (event as CustomEvent<{ profile: string; files: File[] }>).detail
      if (drop.profile === profile) void addFiles(drop.files)
    }
    window.addEventListener('groove:drop-files', onDropFiles)
    return () => window.removeEventListener('groove:drop-files', onDropFiles)
  }, [profile, addFiles])

  const submit = useCallback(() => {
    if (!editor) return
    const text = editor.getText({ blockSeparator: '\n' }).trim()
    if (!text && !files.length) return
    if (!files.length && /^\/(activity|signin)$/i.test(text)) {
      useGroove.getState().set({ panelOpen: true, panel: 'abilities', phoneDetail: 'abilities' })
      if (text.toLowerCase() === '/signin') say('Select a separate browser profile, then tap Open browser.')
      editor.commands.clearContent(true)
      return
    }
    if (/^\/(plan|fast|deep)$/i.test(text)) {
      say('Add a request after the command.')
      return
    }
    if (!hub.isOpen) {
      say(`Reconnecting to your ${computerWord()}. Your draft is still here.`)
      return
    }
    if (busy && (files.length || reply || text.startsWith('/'))) {
      say(`${bot.name} is still working. Stop it first, or wait.`)
      return
    }
    phoneHaptic('light')
    void send(key, text, { tier: tier === 'auto' ? undefined : tier, attachments: files })
    editor.commands.clearContent(true)
    setFiles([])
  }, [editor, files, busy, send, key, tier, say, bot.name, reply])
  submitRef.current = submit

  useEffect(() => {
    if (!hub.demo) void picker()
  }, [profile])

  useEffect(() => {
    setFiles([])
    if (phone) return
    const t = setTimeout(() => editor?.commands.focus('end', { scrollIntoView: false }), 30)
    return () => clearTimeout(t)
  }, [key, editor, phone])

  useEffect(() => {
    if (reply && !phone) editor?.commands.focus('end', { scrollIntoView: false })
  }, [reply, editor, phone])

  // Other parts of the app can prefill the message box ("Create a routine that …").
  useEffect(() => {
    const onDraft = (e: Event) => {
      const d = (e as CustomEvent<{ profile: string; text: string }>).detail
      if (d.profile !== profile || !editor) return
      editor.commands.setContent(draftToDoc(d.text))
      editor.commands.focus('end')
    }
    window.addEventListener('groove:draft', onDraft)
    return () => window.removeEventListener('groove:draft', onDraft)
  }, [profile, editor])

  // Type anywhere to start writing, like a native chat app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      if (document.querySelector('.dialog, .page')) return
      editor?.commands.focus('end')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editor])

  const voice = useVoiceRecording(profile, async (blob, sendNow) => {
    const { text } = await hub.transcribe(blob)
    if (!editor || editor.isDestroyed) return
    if (!text) { say('I did not catch any speech.'); return }
    const end = editor.state.doc.content.size - 1
    editor.commands.insertContentAt(end, { type: 'text', text: `${editor.isEmpty ? '' : ' '}${text}` })
    if (sendNow) submitRef.current()
  }, (message) => say(`Dictation: ${message}`))
  // Escape throws a recording away (the PC pill has only stop and send, so this is the way out without sending).
  const recording = voice.status === 'recording'
  const cancelVoice = useRef(voice.finish)
  cancelVoice.current = voice.finish
  useEffect(() => {
    if (!recording) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      void cancelVoice.current('cancel')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recording])

  // On phones the composer floats over the transcript (glass); the transcript pads itself by its height.
  const wrap = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = wrap.current
    const body = el?.parentElement
    if (!el || !body) return
    const apply = () => body.style.setProperty('--composer-live', `${Math.ceil(el.getBoundingClientRect().height)}px`)
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const hasContent = !empty || files.length > 0
  const current = TIERS.find((t) => t.id === tier)!
  const onFiles = (event: React.ChangeEvent<HTMLInputElement>) => {
    void addFiles(Array.from(event.target.files ?? []))
    event.target.value = ''
  }
  const pick = (input: HTMLInputElement | null) => {
    setAttachOpen(false)
    input?.click()
  }

  return (
    <div ref={wrap} className="composer-wrap" onKeyDown={(event) => {
      if (attachOpen && event.key === 'Escape') setAttachOpen(false)
    }}>
      {phone && attachOpen && <>
        <button className="menu-scrim" aria-label="Close attachments" tabIndex={-1} onClick={() => setAttachOpen(false)} />
        <div className="menu phone-attachment-menu">
          <button className="menu-item" onClick={() => pick(photoInput.current)}><Image size={17} /> Photo or video</button>
          <button className="menu-item" onClick={() => pick(cameraInput.current)}><Camera size={17} /> Take photo</button>
          <button className="menu-item" onClick={() => pick(fileInput.current)}><FolderOpen size={17} /> Choose file</button>
        </div>
      </>}
      <AnimatePresence>
        {suggest && suggest.items.length > 0 && (
          <motion.div className="menu mention-menu" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.06 }}>
            {suggest.items.map((choice, i) => (
              <button type="button" key={choice.id} className={`menu-item mention-row${i === suggest.index ? ' on' : ''}`}
                onMouseDown={(e) => e.preventDefault()} onClick={() => suggest.command(choice)}>
                {choice.bot ? <Avatar bot={choice.bot} size={22} rest /> : <span className="mention-icon">{mentionIcon(choice.type)}</span>}
                <span className="mention-name">{choice.label}</span>
                {choice.note && <span className="mention-note">{choice.note}</span>}
                {choice.type && <span className="mention-type">{choice.type}</span>}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="composer glass">
        <AnimatePresence initial={false}>
          {reply && (
            <motion.div className="composer-reply" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.1 }}>
              <div className="reply-chip">
                <span className="reply-snip">{reply.snippet}</span>
                <button className="reply-x" onClick={() => setReply(key, undefined)} aria-label={`Cancel reply to ${reply.name}`}>
                  <X size={15} />
                </button>
              </div>
            </motion.div>
          )}
          {(files.length > 0 || uploading > 0) && (
            <motion.div className="composer-files" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.1 }}>
              {files.map((f) => (
                <motion.div key={f.id} className="file-chip" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.1 }}>
                  {f.mime.startsWith('image/') ? <img src={hub.media(f.url)} alt="" /> : <span className="file-ico"><FileText size={18} /></span>}
                  {!f.mime.startsWith('image/') && <span className="file-name">{f.name}</span>}
                  <button className="file-x" onClick={() => setFiles((list) => list.filter((x) => x.id !== f.id))} aria-label={`Remove ${f.name}`}>
                    <X size={12} />
                  </button>
                </motion.div>
              ))}
              {uploading > 0 && <div className="file-chip loading" />}
            </motion.div>
          )}
        </AnimatePresence>

        {(voice.status === 'recording' || voice.status === 'transcribing') && !phone ? (
          // PC, as in the reference: "Listening…" in the field, a pill with stop, timer and level dots, then send.
          <motion.div className="voice-desk" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.12 }}>
            <button className="round-btn attach-trigger" disabled aria-label="Attach a photo or file"><Plus size={17} strokeWidth={2.2} /></button>
            <span className="voice-listening" role="status">{voice.status === 'recording' ? 'Listening…' : 'Transcribing…'}</span>
            <div className="voice-pill">
              <button className="voice-stop" onClick={() => void voice.finish('stop')} disabled={voice.status !== 'recording'} aria-label="Stop and edit the text">
                {voice.status === 'transcribing' ? <span className="spinner sm" /> : <Square size={11} fill="currentColor" />}
              </button>
              <time className="voice-time">{Math.floor(voice.seconds / 60)}:{String(voice.seconds % 60).padStart(2, '0')}</time>
              <span className="voice-dots" aria-hidden="true">
                {Array.from({ length: 5 }, (_, index) => <i key={index}
                  style={{ transform: `scaleY(${1 + voice.level * 3 * (0.5 + ((index * 3) % 5) / 6)})` }} />)}
              </span>
            </div>
            <button className="round-btn solid" disabled={voice.status !== 'recording'} onClick={() => void voice.finish('send')} aria-label="Send recording">
              <ArrowUp size={18} strokeWidth={2.5} />
            </button>
          </motion.div>
        ) : voice.status === 'recording' || voice.status === 'transcribing' ? (
          <motion.div className="voice-recorder" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            transition={{ duration: 0.14 }} onPointerDown={(event) => {
              if ((event.target as Element).closest('.round-btn') || voice.status !== 'recording') return
              voiceGesture.current = { x: event.clientX, y: event.clientY, id: event.pointerId }
            }} onPointerUp={(event) => {
              const start = voiceGesture.current
              voiceGesture.current = null
              if (!start || start.id !== event.pointerId) return
              const dx = event.clientX - start.x
              const dy = event.clientY - start.y
              if (dx < -58 && Math.abs(dx) > Math.abs(dy)) void voice.finish('cancel')
              if (dy < -48 && Math.abs(dy) > Math.abs(dx)) void voice.finish('send')
            }} onPointerCancel={() => { voiceGesture.current = null }}>
            <button className="round-btn" onClick={() => void voice.finish('stop')} disabled={voice.status !== 'recording'} aria-label="Stop recording">
              {voice.status === 'transcribing' ? <span className="spinner sm" /> : <Square size={16} fill="currentColor" />}
            </button>
            {voice.status === 'recording'
              ? <><button className="voice-cancel" onClick={() => void voice.finish('cancel')} aria-label="Cancel recording"><ChevronLeft size={14} /> Swipe left to cancel</button>
                <div className="voice-waveform" aria-hidden="true">
                  {Array.from({ length: 24 }, (_, index) => <i key={index}
                    style={{ transform: `scaleY(${0.15 + voice.level * (0.25 + ((index * 7) % 13) / 16)})` }} />)}
                </div>
                <time className="voice-duration">{Math.floor(voice.seconds / 60)}:{String(voice.seconds % 60).padStart(2, '0')}</time></>
              : <span className="voice-cancel" role="status">Transcribing…</span>}
            <button className="round-btn accent" disabled={voice.status !== 'recording'} onClick={() => void voice.finish('send')} aria-label="Send recording">
              <ArrowUp size={20} strokeWidth={2.5} />
            </button>
          </motion.div>
        ) : <div className="composer-row">
          <button className="round-btn attach-trigger" onClick={() => {
            if (!phone || isTauri()) fileInput.current?.click()
            else {
              setTierOpen(false)
              setAttachOpen(!attachOpen)
            }
          }} aria-label="Attach a photo or file" aria-expanded={phone && !isTauri() ? attachOpen : undefined}>
            <Plus size={17} strokeWidth={2.2} />
          </button>
          <input ref={fileInput} type="file" multiple hidden onChange={onFiles} />
          {phone && <>
            <input ref={photoInput} type="file" accept="image/*,video/*" multiple hidden onChange={onFiles} />
            <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={onFiles} />
          </>}
          <EditorContent editor={editor} className="composer-editor scroll" />
          {routed && (
            <div className="tier-wrap">
              <button className="tier-btn" onClick={() => setTierOpen(!tierOpen)} aria-expanded={tierOpen} aria-label="Model for this message">
                <current.icon size={13} />
                <span>{current.label}</span>
                <ChevronDown size={12} />
              </button>
              <AnimatePresence>
                {tierOpen && (
                  <motion.div className="menu tier-menu" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.06 }}>
                    {TIERS.map((t) => (
                      <button key={t.id} className={`menu-item tall${t.id === tier ? ' on' : ''}`} onClick={() => (setTier(t.id), setTierOpen(false))}>
                        <t.icon size={15} />
                        <span className="menu-col">
                          <span className="menu-main">{t.label}</span>
                          <span className="menu-sub">
                            {t.id === 'fast' ? bot.models.fast?.model : t.id === 'deep' ? bot.models.deep?.model : t.hint}
                          </span>
                        </span>
                      </button>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
              {tierOpen && <div className="menu-scrim" onClick={() => setTierOpen(false)} />}
            </div>
          )}
          {/* Quick model switch: the same choices as the bot's page, a tap away (Owner, 2026-11-20). */}
          <div ref={modelWrap} className="tier-wrap">
            <button className="tier-btn model-btn" onClick={() => { setTierOpen(false); setModelOpen(!modelOpen) }} aria-expanded={modelOpen}
              aria-label={`Model: ${bot.model?.model || 'not set'}`}>
              <Cpu size={13} />
              <span className="model-btn-name">{shortModel(bot.model?.model)}</span>
              <ChevronDown size={12} />
            </button>
            <AnimatePresence>
              {modelOpen && (
                <motion.div className="menu model-pop" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.08 }}>
                  <ModelPicker bot={bot} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          {!phone && <button className="round-btn mic" onClick={() => void voice.start()} disabled={voice.status === 'starting'} aria-label="Dictate">
            {voice.status === 'starting' ? <span className="spinner sm" /> : <Mic size={18} strokeWidth={2.1} />}
          </button>}
          <AnimatePresence mode="popLayout" initial={false}>
            {busy && !hasContent ? (
              <motion.button key="stop" className="round-btn solid" onClick={() => void stop(key)} aria-label="Stop" initial={false}>
                <Square size={11} fill="currentColor" strokeWidth={0} />
              </motion.button>
            ) : hasContent ? (
              <motion.button key="send" className="round-btn solid" onClick={submit} aria-label="Send" initial={false}>
                <ArrowUp size={17} strokeWidth={2.6} />
              </motion.button>
            ) : (
              <motion.button key="voice" className={`round-btn ${phone ? 'mic phone-mic' : 'accent'}`} onClick={() => void voice.start()} disabled={voice.status === 'starting'} aria-label={phone ? 'Dictate' : 'Record a message'} initial={false}>
                {voice.status === 'starting' ? <span className="spinner sm" /> : phone ? <Mic size={20} strokeWidth={1.8} /> : <AudioLines size={16} strokeWidth={2.4} />}
              </motion.button>
            )}
          </AnimatePresence>
        </div>}
      </div>
    </div>
  )
}

function draftToDoc(text: string) {
  if (!text) return ''
  return {
    type: 'doc',
    content: text.split('\n').map((line) => ({ type: 'paragraph', content: line ? [{ type: 'text', text: line }] : [] })),
  }
}
