import assert from 'node:assert/strict'
import { test } from 'node:test'

const wf = await import('../src/lib/workflows.ts')

const sample = () => {
  const t = wf.newNode('trigger', 0, 0)
  const c = wf.newNode('condition', 300, 0)
  const o = wf.newNode('output', 600, 0)
  const n = wf.newNode('note', 50, 400)
  return { id: 'w', name: 'x', active: false, nodes: [t, c, o, n], edges: [], t, c, o, n }
}

test('arrows only go from an output to an input, and a condition needs a branch', () => {
  const s = sample()
  assert.equal(wf.canConnect(s, s.t.id, s.c.id), true)
  assert.equal(wf.canConnect(s, s.o.id, s.t.id), false) // an output has no outgoing port, a trigger no incoming one
  assert.equal(wf.canConnect(s, s.c.id, s.o.id), false) // which branch?
  assert.equal(wf.canConnect(s, s.c.id, s.o.id, 'yes'), true)
  assert.equal(wf.canConnect(s, s.t.id, s.n.id), false) // notes never run
  assert.equal(wf.canConnect(s, s.t.id, s.t.id), false)
  const joined = wf.connect(s, s.t.id, s.c.id)
  assert.equal(joined.edges.length, 1)
  assert.equal(wf.connect(joined, s.t.id, s.c.id).edges.length, 1) // no double arrow
})

test('deleting a step deletes its arrows, and edits return a new workflow', () => {
  const s = sample()
  const joined = wf.connect(wf.connect(s, s.t.id, s.c.id), s.c.id, s.o.id, 'no')
  const left = wf.removeNodes(joined, new Set([s.c.id]))
  assert.equal(left.nodes.length, 3)
  assert.equal(left.edges.length, 0)
  const edited = wf.setField(joined, s.c.id, 'rule', 'Is it cheap?')
  assert.equal(edited.nodes.find((n) => n.id === s.c.id).fields.rule, 'Is it cheap?')
  assert.equal(joined.nodes.find((n) => n.id === s.c.id).fields.rule, '')
})

test('tidy puts each step one column after the one that leads into it', () => {
  const s = sample()
  const joined = wf.connect(wf.connect({ ...s, nodes: s.nodes.map((n) => ({ ...n, x: 999, y: 999 })) }, s.t.id, s.c.id), s.c.id, s.o.id, 'yes')
  const tidied = wf.tidy(joined)
  const x = (id) => tidied.nodes.find((n) => n.id === id).x
  assert.ok(x(s.t.id) < x(s.c.id) && x(s.c.id) < x(s.o.id))
  assert.equal(tidied.nodes.find((n) => n.id === s.n.id).x, 999) // the note stays
})

test('fit shows every step and zoom keeps the point under the pointer still', () => {
  const s = sample()
  const cam = wf.fitCamera(s.nodes, 1000, 700)
  const b = wf.bounds(s.nodes)
  assert.ok(cam.x + b.x * cam.zoom >= 0 && cam.x + (b.x + b.w) * cam.zoom <= 1000)
  const zoomed = wf.zoomAt({ x: 10, y: 20, zoom: 1 }, 2, 300, 200)
  assert.equal((300 - zoomed.x) / zoomed.zoom, 290)
  assert.equal(wf.zoomAt({ x: 0, y: 0, zoom: 1 }, 50, 0, 0).zoom, wf.MAX_ZOOM)
})

test('the add menu finds steps by name or purpose', () => {
  assert.deepEqual(wf.findKinds('appro').map((k) => k.kind), ['approval'])
  assert.ok(wf.findKinds('schedule').some((k) => k.kind === 'trigger'))
  assert.equal(wf.findKinds('').length, wf.KINDS.length)
})

test('trigger words match the hub', () => {
  assert.equal(wf.triggerWords({ trigger: 'manual' }), 'Run by hand')
  assert.equal(wf.triggerWords({ trigger: 'schedule', every: 'week', day: 'fri', time: '16:00' }), 'Every Fri at 16:00')
  assert.equal(wf.triggerWords({ trigger: 'schedule', every: 'day', time: '08:00' }), 'Every day at 08:00')
})

test('every template starts with a trigger and its arrows point at its own steps', () => {
  for (const t of wf.TEMPLATES) {
    const built = t.build('dana')
    assert.equal(built.nodes[0].kind, 'trigger', t.name)
    const ids = new Set(built.nodes.map((n) => n.id))
    for (const e of built.edges) assert.ok(ids.has(e.from) && ids.has(e.to), t.name)
    for (const n of built.nodes.filter((n) => n.kind === 'agent')) assert.equal(n.fields.bot, 'dana')
  }
})

test('attachments read as names and types', () => {
  assert.deepEqual(wf.attachLabel('upload:ab12:holiday.JPG'), { name: 'holiday.JPG', type: 'image' })
  assert.deepEqual(wf.attachLabel('/Users/me/Movies/clip.mov'), { name: 'clip.mov', type: 'video' })
  assert.deepEqual(wf.attachLabel('/Users/me/Projects/site'), { name: 'site', type: 'folder' })
  assert.equal(wf.attachLabel('https://www.example.com/page/').type, 'link')
  assert.deepEqual(wf.attachItems({ items: 'a\n\n b \n' }), ['a', 'b'])
})
