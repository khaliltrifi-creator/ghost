// KHA-74: cite tokens stripped, the right-click menu stays on screen, threads placed in the bot's chat.
import { withoutCiteTokens } from '../src/lib/citations.ts'
import { placeMenu, wantsSystemMenu } from '../src/lib/contextMenu.ts'
import { placeThreads } from '../src/lib/threadRows.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

test('citation tokens from the model are dropped, with the space before them', () => {
  const raw = 'Start at the castle. citeturn518882view2turn984875view2\n- Lunch at Etno Dvaras. citeturn1'
  assert.equal(withoutCiteTokens(raw), 'Start at the castle.\n- Lunch at Etno Dvaras.')
  assert.equal(withoutCiteTokens('no tokens here'), 'no tokens here')
  assert.equal(withoutCiteTokens('cut off citeturn1'), 'cut off')
})

test('the menu opens down-right of the pointer and flips at the edges', () => {
  assert.deepEqual(placeMenu(100, 100, 200, 300, 1000, 800), { left: 100, top: 100 })
  assert.deepEqual(placeMenu(900, 700, 200, 300, 1000, 800), { left: 700, top: 400 })
  assert.deepEqual(placeMenu(50, 50, 200, 900, 1000, 800), { left: 50, top: 6 })
})


test('a thread shows where it began, before the first later message', () => {
  const rows = [{ kind: 'user', id: 'u1', ts: 10 }, { kind: 'assistant', id: 'a1', ts: 12 }, { kind: 'user', id: 'u2', ts: 30 }]
  const out = placeThreads(rows, [{ id: 'late', sessionId: 's2', title: 'Late', created: 40 }, { id: 't', sessionId: 's', title: 'Kaunas', created: 20 }])
  assert.deepEqual(out.map((r) => r.id), ['u1', 'a1', 'thread-t', 'u2', 'thread-late'])
  assert.equal(out[2].thread.title, 'Kaunas')
})
