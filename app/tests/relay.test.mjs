import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

// Use the same extensionless TypeScript imports as the app.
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

const { applyEvent, foldRelays, groupSteps, itemsFromHistory, mergeInterim, previewDetailsOf, reconcile } = await import('../src/lib/chat.ts')
const { relayLines } = await import('../src/lib/relay.ts')

const user = (content, timestamp, display_kind) => ({ role: 'user', content, timestamp, display_kind })
const assistant = (content, timestamp) => ({ role: 'assistant', content, timestamp })
const send = (target, message, timestamp, id) => [
  { ...assistant('', timestamp), tool_calls: [{ id, function: { name: 'message_agent', arguments: JSON.stringify({ target, message }) } }] },
  { role: 'tool', tool_call_id: id, content: JSON.stringify({ status: 'queued', to: `@${target}`, delivery_id: id, process_id: `proc_${id}` }) },
]
const completion = (id, result, timestamp) => user(
  `[IMPORTANT: Background process proc_${id} completed normally (exit code 0).\r\nOutput:\r\n${JSON.stringify({ ...result, delivery_id: id })}\r\n]\n\n[INTERNAL NOTIFICATION]`,
  timestamp, 'process_complete',
)
const replies = (items) => foldRelays(items).filter((item) => item.kind === 'assistant').map((item) => item.text)

test('queued replies are scoped by delivery ID and survive silent wake turns', () => {
  const history = itemsFromHistory([
    ...send('luma', 'Check the devices', 10, 'one'),
    ...send('ghost', 'Check the order', 11, 'two'),
    assistant('I’ve asked both teammates.', 12),
    completion('two', { outcome: '@ghost answered.', reply: 'Done {with details}.', status: 'settled' }, 13),
    completion('one', { outcome: '@luma answered.', reply: 'Done {with details}.', status: 'settled' }, 14),
    completion('one', { reply: 'Done {with details}.', status: 'settled' }, 15),
    assistant('[SILENT]', 16),
    completion('unrelated', { reply: 'Other process output.' }, 17),
  ])
  assert.deepEqual(history.filter((i) => i.kind === 'incoming').map((i) => i.from), ['ghost', 'luma'])
  assert.deepEqual(replies(history), ['I’ve asked both teammates.', 'Done {with details}.', 'Done {with details}.'])
  assert.equal(history.filter((i) => i.kind === 'meta' && i.text === 'Background task finished').length, 1)
})

test('the recipient keeps its answer in the shared thread, one copy per exchange', () => {
  const request = 'Check the devices.'
  const answer = 'The commands were sent. Hardware confirmation is pending.'
  const sender = itemsFromHistory([1, 2].flatMap((n) => [
    ...send('luma', request, n * 10, String(n)), completion(String(n), { reply: answer }, n * 10 + 3),
  ]))
  const recipient = mergeInterim(itemsFromHistory([1, 2].flatMap((n) => [
    user(`Message from Annatar (@annatar): ${request}\n\nReply needed: Confirm the result.`, n * 10 + 1, 'internal_notification'),
    assistant(answer, n * 10 + 2),
  ])), [{ ts: 11.5, text: 'Checking now.' }])
  assert.deepEqual(replies(recipient), [])
  assert.notEqual(previewDetailsOf({ status: 'idle', items: recipient })?.text, answer)
  assert.deepEqual(foldRelays(recipient).filter((i) => i.variant === 'relay-thread').map((i) => i.count), [2, 2])
  assert.deepEqual(relayLines('annatar', 'luma', { annatar: { items: sender }, luma: { items: recipient } }, 'annatar')
    .map((line) => line.from), ['annatar', 'luma', 'annatar', 'luma'])
})

test('private relay results stay in their thread and delivery failures appear in chat', () => {
  const instruction = 'Make the internal note. Do not message Owner about this.'
  const sender = itemsFromHistory([
    ...send('luma', instruction, 10, 'private'),
    completion('private', { reply: 'Internal note is ready.' }, 12),
    ...send('ghost', 'Check the order.', 13, 'failure'),
    completion('failure', { status: 'failed', error: 'Recipient offline' }, 15),
  ])
  const recipient = itemsFromHistory([
    user(`Message from Annatar (@annatar): ${instruction}`, 11, 'internal_notification'),
    assistant('Internal note is ready.', 12),
    user('What is the status?', 17),
    assistant('Here is the status.', 18),
  ])
  assert.deepEqual(replies(sender), [])
  assert.deepEqual(replies(recipient), ['Here is the status.'])
  assert(foldRelays(sender).some((item) => item.kind === 'error' && item.text.includes('@ghost')))
  assert(relayLines('annatar', 'luma', { annatar: { items: sender }, luma: { items: recipient } })
    .some((line) => line.text === 'Internal note is ready.'))
})

test('live tool completions record delivery IDs for a later result', () => {
  let chat = { profile: 'annatar', loaded: true, items: [], status: 'idle', thinking: false, deliveries: {} }
  const event = (type, payload) => { chat = applyEvent(chat, { type, payload }) }
  event('tool.start', { tool_name: 'message_agent', tool_call_id: 'call', args: { target: 'luma', message: 'Check the devices.' } })
  event('tool.complete', { tool_call_id: 'call', result: '{"status":"queued","delivery_id":"one","to":"@luma"}' })
  event('agent.terminal.output', { chunk: '{"outcome":"@luma answered.","reply":"Verified.","delivery_id":"one"}' })
  // The answer is linked from the "message from" line, not shown as a reply, while the asking bot is woken with it.
  assert.deepEqual(replies(chat.items), [])
  assert.equal(chat.items.filter((i) => i.kind === 'incoming').length, 1)
})

test("a teammate's answer never flashes in the asking bot's chat before its summary (Owner, 7 Dec 2026)", () => {
  let chat = { profile: 'annatar', loaded: true, items: [], status: 'idle', thinking: false, deliveries: {} }
  const seen = []
  const event = (type, payload) => {
    chat = applyEvent(chat, { type, payload })
    seen.push(foldRelays(chat.items, chat.status !== 'idle').filter((i) => i.kind === 'assistant').map((i) => i.text))
  }
  event('message.start', {})
  event('tool.start', { tool_name: 'message_agent', tool_call_id: 'call', args: { target: 'luma', message: 'Check the devices.' } })
  event('tool.complete', { tool_call_id: 'call', result: '{"status":"queued","delivery_id":"one","to":"@luma"}' })
  event('message.complete', { text: 'I asked Luma.' })
  event('agent.terminal.output', { chunk: '{"outcome":"@luma answered.","reply":"Lights are off.","delivery_id":"one"}' })
  // A reload after the first turn, before the transcript has the answer, keeps it (no vanish and come back).
  chat = { ...chat, items: reconcile(chat.items, chat.items.filter((i) => i.kind !== 'incoming' && !(i.kind === 'meta' && i.variant === 'message-from'))) }
  assert.equal(chat.items.filter((i) => i.kind === 'incoming').length, 1)
  event('message.start', {})
  event('message.delta', { text: 'Luma says the lights' })
  event('message.delta', { text: ' are off.' })
  event('message.complete', { text: 'Luma says the lights are off.' })
  assert(seen.every((texts) => !texts.includes('Lights are off.')), JSON.stringify(seen))
  assert.deepEqual(seen.at(-1), ['I asked Luma.', 'Luma says the lights are off.'])
})

test("an asking bot that answered [SILENT] still shows the teammate's answer once its turn ended", () => {
  const items = itemsFromHistory([
    ...send('luma', 'Check the devices', 10, 'one'),
    completion('one', { reply: 'Lights are off.' }, 13),
    assistant('[SILENT]', 14),
  ])
  assert.deepEqual(replies(items), ['Lights are off.'])
  // Opened while the asking bot is still on it: nothing yet.
  assert.deepEqual(foldRelays(items, true).filter((i) => i.kind === 'assistant').map((i) => i.text), [])
})


test('the bot\'s progress lines go inside one steps row, the answer stays a bubble (Owner 9 Dec 2026)', () => {
  const progress = { id: 'opening', kind: 'assistant', text: 'I’ll check.', interim: true }
  const followup = { ...progress, id: 'progress', text: 'I found the manual.' }
  const tool = { id: 'one', kind: 'tool', callId: 'one', name: 'search_files', status: 'done' }
  const final = { id: 'final', kind: 'assistant', text: 'Here is the answer.' }
  const rows = groupSteps([progress, tool, followup, { ...tool, id: 'two', callId: 'two' }, final])
  assert.deepEqual(rows.map((r) => r.kind), ['tools', 'assistant'])
  assert.deepEqual(rows[0].tools.map((t) => t.name === '__note' ? t.label : t.id), ['I’ll check.', 'one', 'I found the manual.', 'two'])
  assert.equal(rows[1], final)
})
