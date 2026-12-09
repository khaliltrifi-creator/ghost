// KHA-77: choices show their short description; thread gaps.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.') || /\.[a-z]+$/i.test(specifier)) throw error
      return next(specifier + '.ts', context)
    }
  },
})

const { choiceText, choiceLabel } = await import('../src/lib/choiceText.ts')
const { islandItems } = await import('../src/lib/island.ts')

test('a choice written as name, new line, description splits in two', () => {
  assert.deepEqual(choiceText('Old Town walk\nTwo hours, free'), { label: 'Old Town walk', note: 'Two hours, free', recommended: false })
})

test('Hermes puts (Recommended) at the end of the first choice: it becomes a tag on the name', () => {
  assert.deepEqual(choiceText('Old Town walk\nTwo hours, free (Recommended)'), { label: 'Old Town walk', note: 'Two hours, free', recommended: true })
  assert.equal(choiceLabel('Old Town walk\nTwo hours (Recommended)'), 'Old Town walk (Recommended)')
})

test('a long dash with spaces also splits; a hyphen inside the name does not', () => {
  assert.deepEqual(choiceText('Day trip — Jurmala beach, 30 min by train'), { label: 'Day trip', note: 'Jurmala beach, 30 min by train', recommended: false })
  assert.deepEqual(choiceText('Self-guided tour'), { label: 'Self-guided tour', note: '', recommended: false })
  assert.deepEqual(choiceText('9 - 5'), { label: '9 - 5', note: '', recommended: false })
})

test('the island shows the name with the note under it, and answers with the whole choice', () => {
  const ask = { id: 'ap1', kind: 'approval', ask: 'clarify', promptId: 'p', title: 'Which plan?', detail: '', choices: ['Walk\nFree (Recommended)', 'Bus'], multi: false, status: 'open', ts: 1 }
  const items = islandItems({ dana: { profile: 'dana', items: [ask], status: 'idle' } }, [{ profile: 'dana', name: 'Dana' }], [], () => '')
  const q = items.find((i) => i.kind === 'question')
  assert.deepEqual(q.choices, [{ key: 'Walk\nFree (Recommended)', label: 'Walk (Recommended)', note: 'Free' }, { key: 'Bus', label: 'Bus' }])
})
