// KHA-75: teammate lines for several bots, hand-off replies folded into steps, threads not failed by a retried hand-off.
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

const { itemsFromHistory, targetsOf, joinNames, activityFor } = await import('../src/lib/chat.ts')
const { foldHandOffs } = await import('../src/lib/handOffs.ts')
const { taskOf } = await import('../src/lib/tasks.ts')

const call = (id, target) => ({ role: 'assistant', content: '', tool_calls: [{ id, function: { name: 'message_agent', arguments: JSON.stringify({ target, message: 'Favourite fighter?' }) } }] })
const result = (id, body) => ({ role: 'tool', tool_call_id: id, tool_name: 'message_agent', content: JSON.stringify(body) })

test('one message_agent call to two bots names both, with pictures looked up by profile', () => {
  assert.deepEqual(targetsOf('connor-mcgregor,charles-oliveira'), ['connor-mcgregor', 'charles-oliveira'])
  assert.deepEqual(targetsOf('@hermes, connor-mcgregor'), ['default', 'connor-mcgregor'])
  assert.equal(joinNames(['Connor', 'Charles', 'Dana']), 'Connor, Charles and Dana')
  assert.equal(activityFor('message_agent', { target: 'a,b' }, (p) => p.toUpperCase()), 'Messaging A and B')
  const items = itemsFromHistory([
    { role: 'user', content: 'ask connor and charles' },
    call('c1', 'connor-mcgregor,charles-oliveira'),
    result('c1', { status: 'queued', fan_out: [{ to: '@connor-mcgregor', delivery_id: 'd1' }, { to: '@charles-oliveira', delivery_id: 'd2' }] }),
  ])
  const line = items.find((i) => i.kind === 'meta' && i.variant === 'messaged')
  assert.deepEqual(line.bots, ['connor-mcgregor', 'charles-oliveira'])
  assert.equal(items.some((i) => i.kind === 'error'), false)
})

test('a bot whose part of a fan-out failed leaves the line and gets its own failure', () => {
  const items = itemsFromHistory([
    { role: 'user', content: 'ask both' },
    call('c1', 'connor-mcgregor,nobody'),
    result('c1', { status: 'queued', fan_out: [{ to: '@connor-mcgregor', delivery_id: 'd1' }, { to: '@nobody', error: 'NOT sent' }] }),
  ])
  assert.deepEqual(items.find((i) => i.kind === 'meta' && i.variant === 'messaged').bots, ['connor-mcgregor'])
  assert.match(items.find((i) => i.kind === 'error').text, /@nobody/)
})

test('the "I asked them" reply folds into a step once the answer follows', () => {
  const items = [
    { kind: 'user', id: 'u', text: 'ask them' },
    { kind: 'meta', id: 'm', variant: 'messaged', bots: ['connor-mcgregor'] },
    { kind: 'assistant', id: 'a1', text: 'Both have been asked.' },
    { kind: 'assistant', id: 'a2', text: 'They both picked GSP.' },
    { kind: 'user', id: 'u2', text: 'thanks' },
    { kind: 'assistant', id: 'a3', text: 'Any time.' },
  ]
  const out = foldHandOffs(items)
  assert.equal(out[2].interim, true)
  assert.equal(out[3].interim, undefined)
  assert.equal(out[5].interim, undefined)
  assert.equal(items[2].interim, undefined, 'the input is not changed')
  const waiting = foldHandOffs(items.slice(0, 3))
  assert.equal(waiting[2].interim, undefined, 'still a bubble while the answer has not come')
})

test('a hand-off error the bot recovered from does not fail the thread', () => {
  const chat = (items) => ({ profile: 'default~t', items, status: 'idle' })
  const base = [{ kind: 'user', id: 'u', text: 'ask connor' }, { kind: 'error', id: 'e', text: "Couldn't get a reply from @connor." }]
  assert.equal(taskOf(chat(base), 0, true).state, 'failed')
  assert.equal(taskOf(chat([...base, { kind: 'assistant', id: 'a', text: 'Connor likes counter-striking.' }]), 0, true).state, 'answered')
})
