// KHA-76: only the bot Owner asked answers him; teammate work stays behind the "Messaged" line.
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

const { itemsFromHistory, foldRelays } = await import('../src/lib/chat.ts')
const { taskOf } = await import('../src/lib/tasks.ts')

const chat = (items, status = 'idle', profile = 'connor-mcgregor') => ({ profile, items, status })
const ask = { kind: 'incoming', id: 'in', from: 'default', relay: 'request', text: 'Khalil wants to know your favourite fighter' }

test('a teammate request is not a task of its own in the asked bot\'s chat', () => {
  assert.equal(taskOf(chat([{ kind: 'meta', id: 'm', variant: 'message-from', bots: ['default'] }, ask])), null)
  assert.equal(taskOf(chat([ask, { kind: 'assistant', id: 'r', text: 'Anderson Silva.' }], 'thinking')), null)
})

test('Owner\'s own task ends where a teammate request starts, and keeps its answer', () => {
  const items = [
    { kind: 'user', id: 'u', text: 'what is 12 times 12?' },
    { kind: 'assistant', id: 'a', text: '144.' },
    ask,
    { kind: 'assistant', id: 'r', text: 'Anderson Silva.' },
  ]
  const task = taskOf(chat(items, 'streaming'))
  assert.equal(task.request, 'what is 12 times 12?')
  assert.equal(task.answer, '144.')
  assert.equal(task.state, 'answered', 'the bot working for a teammate is not Owner\'s task working')
  assert.equal(task.from, '')
  assert.deepEqual(task.turn.map((i) => i.id), ['u', 'a'])
})

test('a permission the bot waits on for a teammate still reaches Owner', () => {
  const approval = { kind: 'approval', id: 'p', ask: 'approval', status: 'open', choices: ['once', 'deny'] }
  assert.equal(taskOf(chat([ask, approval])).state, 'approval')
})

test('a [SILENT] reply while teammates are still out is not the answer', () => {
  const items = [
    { kind: 'user', id: 'u', text: 'ask connor and charles' },
    { kind: 'assistant', id: 'a1', text: 'I asked both.' },
    { kind: 'assistant', id: 'a2', text: '[SILENT]' },
  ]
  assert.equal(taskOf(chat(items, 'idle', 'default~t'), 0, true).answer, 'I asked both.')
})

test('a hand-off to a name that is not a teammate shows no error once the bot sends it again', () => {
  const call = (id, target) => ({ role: 'assistant', content: '', tool_calls: [{ id, function: { name: 'message_agent', arguments: JSON.stringify({ target, message: 'Favourite style?' }) } }] })
  const result = (id, body) => ({ role: 'tool', tool_call_id: id, tool_name: 'message_agent', content: JSON.stringify(body) })
  const items = itemsFromHistory([
    { role: 'user', content: 'ask connor what his favorite fighting style is' },
    call('c1', 'connor'),
    result('c1', { error: "No teammate named 'connor'", reason: 'unknown', teammates: ['connor-mcgregor'] }),
    call('c2', 'connor-mcgregor'),
    result('c2', { status: 'queued', delivery_id: 'd1', to: '@connor-mcgregor' }),
    { role: 'assistant', content: 'I asked Connor.' },
    { role: 'user', display_kind: 'process_complete', content: '[IMPORTANT: Background process proc_9 completed normally (exit code 0).\nOutput:\n' +
      JSON.stringify({ delivery_id: 'd1', reply: 'Counter-striking.' }) + '\n]' },
    { role: 'assistant', content: 'Connor likes counter-striking.' },
  ])
  assert.equal(items.some((i) => i.kind === 'error'), false)
  assert.equal(taskOf(chat(items, 'idle', 'default~t'), 0, true).state, 'answered')
})

test('in the task panel a teammate\'s answer is a "Message from" line, not a bubble', () => {
  const items = [
    { kind: 'user', id: 'u', text: 'ask charles' },
    { kind: 'meta', id: 'm', variant: 'messaged', bots: ['charles-oliveira'] },
    { kind: 'meta', id: 'f', variant: 'message-from', bots: ['charles-oliveira'], relay: 'answer' },
    { kind: 'incoming', id: 'in', from: 'charles-oliveira', relay: 'answer', text: 'Rear-naked choke.' },
    { kind: 'assistant', id: 'a', text: 'Charles likes the rear-naked choke.' },
  ]
  const out = foldRelays(items)
  assert.equal(out.some((i) => i.kind === 'incoming'), false)
  assert.equal(out.filter((i) => i.kind === 'assistant').length, 1)
  assert.equal(out.filter((i) => i.kind === 'meta' && i.variant === 'message-from').length, 1)
})

test('one report with both teammates\' replies gives each its answer, and no extra "Message from" lines', () => {
  const call = { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'message_agent', arguments: JSON.stringify({ target: 'connor-mcgregor,charles-oliveira', message: 'Favourite KO?' }) } }] }
  const sent = { role: 'tool', tool_call_id: 'c1', tool_name: 'message_agent', content: JSON.stringify({ status: 'queued', fan_out: [
    { to: '@connor-mcgregor', status: 'queued', delivery_id: 'd1', process_id: 'proc_1' }, { to: '@charles-oliveira', status: 'queued', delivery_id: 'd2', process_id: 'proc_1' }] }) }
  const report = { role: 'user', display_kind: 'process_complete', content: '[IMPORTANT: Background process proc_1 completed normally (exit code 0).\nCommand: x --fan-out y\nOutput:\n' +
    JSON.stringify({ outcome: 'both answered', replies: [{ to: '@connor-mcgregor', delivery_id: 'd1', reply: 'Silva on Belfort.' }, { to: '@charles-oliveira', delivery_id: 'd2', reply: 'Holm on Rousey.' }] }) + '\n]' }
  const items = itemsFromHistory([{ role: 'user', content: 'ask connor and charles' }, call, sent,
    { role: 'assistant', content: 'Both got the question.' }, report, { role: 'assistant', content: 'Connor picked Silva; Charles picked Holm.' }])
  assert.deepEqual(items.filter((i) => i.kind === 'incoming').map((i) => i.from), ['connor-mcgregor', 'charles-oliveira'])
  const shown = foldRelays(items)
  assert.equal(shown.filter((i) => i.kind === 'meta' && i.variant === 'message-from').length, 0)
  assert.equal(shown.filter((i) => i.kind === 'meta' && i.variant === 'messaged').length, 1)
  assert.deepEqual(shown.filter((i) => i.kind === 'assistant' && !i.interim).map((i) => i.text).slice(-1), ['Connor picked Silva; Charles picked Holm.'])
  const done = taskOf({ profile: 'default~t', items, status: 'idle' }, 0, true)
  assert.equal(done.state, 'answered')
  assert.equal(done.answer, 'Connor picked Silva; Charles picked Holm.')
})

test('while teammates have not answered, the task is working, not answered', () => {
  const now = Date.now() / 1000
  const items = [
    { kind: 'user', id: 'u', text: 'ask connor and charles', ts: now },
    { kind: 'meta', id: 'm', variant: 'messaged', bots: ['connor-mcgregor', 'charles-oliveira'], ts: now },
    { kind: 'assistant', id: 'a1', text: 'Both got the question.', ts: now },
  ]
  const task = taskOf({ profile: 'default~t', items, status: 'idle' }, 0, true)
  assert.equal(task.state, 'working')
  assert.equal(task.activity, 'Waiting for teammates')
  const half = [...items, { kind: 'incoming', id: 'i1', from: 'charles-oliveira', relay: 'answer', text: 'Holm.' }]
  assert.equal(taskOf({ profile: 'default~t', items: half, status: 'idle' }, 0, true).state, 'working')
  const old = items.map((i) => ({ ...i, ts: now - 3600 }))
  assert.equal(taskOf({ profile: 'default~t', items: old, status: 'idle' }, 0, true).state, 'answered', 'a teammate that never answers does not keep it working')
})

test('a teammate\'s raw reply stays hidden when the bot answers after the next teammate\'s reply', () => {
  const items = [
    { kind: 'user', id: 'u', text: 'ask both' },
    { kind: 'incoming', id: 'i1', from: 'charles-oliveira', relay: 'answer', text: 'Holm.' },
    { kind: 'incoming', id: 'i2', from: 'connor-mcgregor', relay: 'answer', text: 'Silva.' },
    { kind: 'assistant', id: 'a', text: 'Charles picked Holm, Connor picked Silva.' },
  ]
  assert.equal(foldRelays(items).filter((i) => i.kind === 'assistant').length, 1)
})
