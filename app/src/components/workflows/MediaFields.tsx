/** The Image and Video steps' settings (KHA-69): which model, what to make, its shape and length. The models are the
 *  ones Hermes can reach (ChatGPT sign-in, OpenRouter, xAI ...); one without a key shows as "needs a key". */
import { useEffect, useState } from 'react'
import { hub } from '../../lib/hub'
import type { WfNode } from '../../lib/workflows'

interface MediaModel { id: string; name: string }
interface MediaProvider { id: string; name: string; ready: boolean; models: MediaModel[] }
type Catalog = { image: MediaProvider[]; video: MediaProvider[] }

// Read again after a minute, so a key Owner just added shows its models without restarting the app.
const CATALOG_MS = 60_000
let catalog: { at: number; data: Promise<Catalog> } | undefined
const loadCatalog = () => {
  if (!catalog || Date.now() - catalog.at > CATALOG_MS) {
    const data = hub.rest<Catalog>('/api/workflows/media-models').catch((e) => { catalog = undefined; throw e })
    catalog = { at: Date.now(), data }
  }
  return catalog.data
}

const ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4']
const SECONDS = ['4', '5', '6', '8', '10']

export function MediaFields({ node, onField }: { node: WfNode; onField: (id: string, key: string, value: string) => void }) {
  const kind = node.kind === 'video' ? 'video' : 'image'
  const [providers, setProviders] = useState<MediaProvider[]>()
  const [error, setError] = useState<string>()
  const f = node.fields
  useEffect(() => {
    loadCatalog().then((c) => setProviders(c[kind])).catch((e: Error) => setError(e.message))
  }, [kind])
  const set = (key: string) => (e: React.ChangeEvent<HTMLSelectElement | HTMLTextAreaElement>) => onField(node.id, key, e.target.value)
  const chosen = providers?.find((p) => p.id === f.provider) ?? providers?.find((p) => p.ready)
  return (
    <>
      <label className="wf-field"><span>Model</span>
        <select className="wf-input nodrag" value={f.provider || chosen?.id || ''} onChange={(e) => {
          onField(node.id, 'provider', e.target.value)
          onField(node.id, 'model', '')
        }} disabled={!providers}>
          {!providers && <option>{error ? 'Unavailable' : 'Loading…'}</option>}
          {providers?.map((p) => <option key={p.id} value={p.id}>{p.name}{p.ready ? '' : ' (needs a key)'}</option>)}
        </select>
      </label>
      {chosen && chosen.models.length > 0 && <label className="wf-field"><span>Version</span>
        <select className="wf-input nodrag" value={f.model ?? ''} onChange={set('model')}>
          <option value="">Default</option>
          {chosen.models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </label>}
      <textarea className="wf-input nodrag" rows={3} maxLength={4000} value={f.prompt ?? ''} onChange={set('prompt')}
        placeholder={kind === 'image' ? 'What to draw. {{input}} is the text before it; pictures before it are the starting point.'
          : 'What happens in the clip. {{input}} is the text before it; a picture before it is the first frame.'} />
      <label className="wf-field"><span>Shape</span>
        <select className="wf-input nodrag" value={f.aspect || (kind === 'video' ? '16:9' : '1:1')} onChange={set('aspect')}>
          {ASPECTS.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
      </label>
      {kind === 'video' && <label className="wf-field"><span>Length</span>
        <select className="wf-input nodrag" value={f.duration || '5'} onChange={set('duration')}>
          {SECONDS.map((s) => <option key={s} value={s}>{s} seconds</option>)}
        </select>
      </label>}
      {chosen && !chosen.ready && <p className="wf-error">{chosen.name} needs its key before this step can run.</p>}
      {error && <p className="wf-error">{error}</p>}
    </>
  )
}
