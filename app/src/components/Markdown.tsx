import { Children, isValidElement, memo, useMemo, type ReactNode } from 'react'
import { Download, TriangleAlert } from 'lucide-react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useGroove } from '../lib/store'
import { hub } from '../lib/hub'
import { downloadFile, nameFromUrl } from '../lib/files'
import { Avatar } from './Avatar'
import { LinkCard } from './Cards'
import { handleTarget, linkBotNames, linkHandles, type Network } from '../lib/mentions'

/** @name inside text becomes a link on a custom scheme so the renderer can make it a clickable chip. */
function withMentions(text: string, names: Map<string, string>): string {
  if (!names.size) return text
  return text.replace(/(^|[\s(])@([A-Za-zÀ-ÿ][\wÀ-ÿ.-]{0,31})/g, (m, pre, name) => {
    const profile = names.get(String(name).toLowerCase())
    return profile ? `${pre}[@${name}](bot:${profile})` : m
  })
}

export function BotChip({ profile, label }: { profile: string; label?: string }) {
  const bot = useGroove((s) => s.bots.find((b) => b.profile === profile))
  const open = useGroove((s) => s.openBot)
  if (!bot) return <span className="chip-bot missing">@{label ?? profile}</span>
  return (
    <button className="chip-bot" onClick={() => void open(profile)} aria-label={`Open ${bot.name}`}
      style={{ '--chip-color': readableOn(bot.color) } as React.CSSProperties}>
      <Avatar bot={bot} size={16} rest />
      <span>{bot.name}</span>
    </button>
  )
}

/** The Save button on every picture: a small round button in its corner (always shown on a phone, on hover on the PC). */
export function SaveImage({ file }: { file: { url: string; name: string } }) {
  return (
    <button type="button" className="image-save" onClick={(e) => { e.stopPropagation(); downloadFile(file) }} aria-label={`Save ${file.name}`}>
      <Download size={15} />
    </button>
  )
}

export function ChatImage({ src, alt }: { src: string; alt: string }) {
  const url = /^(https?:|data:image\/|blob:)/i.test(src) ? src : hub.localFile(src)
  if (!url) return null
  return (
    <span className="image-save-wrap">
      <button type="button" className="chat-image" aria-label={`Open image${alt ? `: ${alt}` : ''}`}
        onClick={() => window.dispatchEvent(new CustomEvent('groove:lightbox', { detail: url }))}>
        <img className="md-img" src={url} alt={alt} loading="lazy" referrerPolicy="no-referrer" />
      </button>
      <SaveImage file={{ url, name: nameFromUrl(url) }} />
    </span>
  )
}

/** The network's mark, drawn small next to a handle (the Instagram one in its gradient, as in the reference). */
export function SocialGlyph({ net, size = 14 }: { net: Network; size?: number }) {
  if (net === 'ig') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <defs>
          <radialGradient id="ig-g" cx="0.3" cy="1.07" r="1.2">
            <stop offset="0" stopColor="#fdf497" /><stop offset="0.1" stopColor="#fdf497" /><stop offset="0.5" stopColor="#fd5949" />
            <stop offset="0.68" stopColor="#d6249f" /><stop offset="1" stopColor="#285AEB" />
          </radialGradient>
        </defs>
        <rect width="24" height="24" rx="6.5" fill="url(#ig-g)" />
        <rect x="5" y="5" width="14" height="14" rx="4.2" fill="none" stroke="#fff" strokeWidth="1.9" />
        <circle cx="12" cy="12" r="3.3" fill="none" stroke="#fff" strokeWidth="1.9" />
        <circle cx="16.4" cy="7.6" r="1.1" fill="#fff" />
      </svg>
    )
  }
  const mark = { x: '𝕏', tt: '♪', yt: '▶' }[net]
  const bg = { x: '#000', tt: '#000', yt: '#ff0033' }[net]
  return <span className="social-mark" style={{ width: size, height: size, background: bg, fontSize: size * 0.62 }} aria-hidden="true">{mark}</span>
}

export function HandleChip({ href }: { href: string }) {
  const t = handleTarget(href)
  if (!t) return null
  return (
    <a className="chip-handle" href={t.url} target="_blank" rel="noopener noreferrer" aria-label={`@${t.handle}, open profile`}>
      <SocialGlyph net={t.net} />
      <span>@{t.handle}</span>
    </a>
  )
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children)
  return ''
}

const components = (): Components => ({
  a({ href = '', children }) {
    if (href.startsWith('bot:')) return <BotChip profile={href.slice(4)} label={String(children).replace(/^@/, '')} />
    if (href.startsWith('handle:')) return <HandleChip href={href} />
    // Email addresses (remark-gfm links them as mailto:) are blue, with no site logo.
    if (/^mailto:/i.test(href)) return <a className="link-email" href={href}>{children}</a>
    return <LinkCard href={href}>{children}</LinkCard>
  },
  img({ src = '', alt }) {
    return src ? <ChatImage src={src} alt={alt ?? ''} /> : null
  },
  table: ({ children }) => (
    <div className="md-table scroll">
      <table>{children}</table>
    </div>
  ),
  p({ children }) {
    // "Error: <message>" on its own line is shown the way failed turns are: red, with the exact message.
    const first = Children.toArray(children)[0]
    if (typeof first === 'string' && /^\s*Error:/.test(first)) {
      return <div className="md-error" role="alert"><TriangleAlert size={14} /><span>{children}</span></div>
    }
    return <p>{children}</p>
  },
  pre({ children }) {
    // Long raw output (terminal, logs) folds away behind a summary line instead of filling the chat.
    const text = textOf(children)
    const lines = text.split('\n').length
    const lang = /language-([\w-]+)/.exec(String((isValidElement(children) && (children.props as any)?.className) || ''))?.[1] ?? ''
    if (lines > 14 && /^(|text|console|shell|bash|sh|powershell|ps1?|log|output|json)$/i.test(lang)) {
      return (
        <details className="md-output">
          <summary>{/json/i.test(lang) ? 'Data' : 'Output'} · {lines} lines</summary>
          <pre className="md-pre selectable">{children}</pre>
        </details>
      )
    }
    return <pre className="md-pre selectable">{children}</pre>
  },
  code({ className, children }) {
    const block = /language-/.test(className ?? '')
    return <code className={block ? 'md-block' : 'md-inline'}>{children}</code>
  },
})

export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const bots = useGroove((s) => s.bots)
  const names = useMemo(() => {
    const m = new Map<string, string>()
    for (const b of bots) {
      m.set(b.profile.toLowerCase(), b.profile)
      m.set(b.name.toLowerCase(), b.profile)
    }
    m.set('hermes', 'default')
    return m
  }, [bots])
  const comps = useMemo(components, [])
  return (
    <div className={`md selectable${streaming ? ' streaming' : ''}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={comps} urlTransform={(url, key) => {
        if (url.startsWith('bot:') || url.startsWith('handle:') || (key === 'src' && /^(?:[a-z]:[\\/]|data:image\/)/i.test(url))) return url
        return defaultUrlTransform(url)
      }}>
        {linkHandles(linkBotNames(withMentions(unwrapSources(text), names), bots))}
      </ReactMarkdown>
    </div>
  )
})

/** "fact. ([site.com](https://…))": the source shows as a pill, so the brackets around it go. */
function unwrapSources(text: string): string {
  return text.includes('([') ? text.replace(/\(\s*(\[[^\]\n]{1,80}\]\(https?:\/\/[^)\s]+\))\s*\)/g, '$1') : text
}

/** Plain text with clickable @bot chips (used for user bubbles, which are not markdown). */
export function MentionText({ text }: { text: string }) {
  const bots = useGroove((s) => s.bots)
  const parts = text.split(/(@[A-Za-zÀ-ÿ][\wÀ-ÿ.-]{0,31})/g)
  return (
    <>
      {parts.map((p, i) => {
        if (p.startsWith('@')) {
          const name = p.slice(1).toLowerCase()
          const bot = bots.find((b) => b.profile.toLowerCase() === name || b.name.toLowerCase() === name)
          if (bot) return <BotChip key={i} profile={bot.profile} />
        }
        return <span key={i}>{p}</span>
      })}
    </>
  )
}

/** A bot's color, lifted when it is too dark to read on the dark chat. */
function readableOn(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return 'inherit'
  const n = parseInt(m[1]!, 16)
  const l = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)
  const dark = l < 90 ? `color-mix(in srgb, ${hex} 55%, #fff)` : hex
  return `light-dark(color-mix(in srgb, ${hex} 42%, black), ${dark})`
}
