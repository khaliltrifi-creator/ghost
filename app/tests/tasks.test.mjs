import { chatProfile, choiceAt, choiceLetter, groupTasks, markDeniedSteps, needsYouCount, taskOf, taskSection, taskStatusText, taskTitle, threadTaskOf } from '../src/lib/tasks.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const chat = (items, extra = {}) => ({ profile: 'chef', loaded: true, status: 'idle', items, thinking: false, deliveries: {}, ...extra })
const user = (text, ts = 10) => ({ id: 'u' + ts, kind: 'user', text, ts })
const bot = (text, extra = {}) => ({ id: 'a' + text.length, kind: 'assistant', text, ts: 20, ...extra })
const ask = (extra = {}) => ({ id: 'ap1', kind: 'approval', ask: 'approval', promptId: 'p1', title: 'Needs your approval', detail: 'rm x', choices: ['once', 'always', 'deny'], status: 'open', ...extra })

test('a chat with no request has no task', () => {
  assert.equal(taskOf(undefined), null)
  assert.equal(taskOf(chat([])), null)
  assert.equal(taskOf(chat([bot('hello')])), null)
})

test('the latest request and its answer make the task', () => {
  const t = taskOf(chat([user('old', 1), bot('old answer'), user('Plan my week', 5), bot('Here is the plan')]))
  assert.equal(t.request, 'Plan my week')
  assert.equal(t.answer, 'Here is the plan')
  assert.equal(t.state, 'answered')
  assert.equal(t.ts, 5)
  assert.equal(taskSection(t.state), 'needs')
  assert.equal(taskSection(t.state, true), 'archived')
  assert.equal(taskStatusText(t), 'Answered')
  assert.equal(t.turn[0].text, 'Plan my week')
})

test('a waiting approval or a hub OK puts the task under Needs you', () => {
  assert.equal(taskOf(chat([user('clean up'), ask()])).state, 'approval')
  assert.equal(taskOf(chat([user('clean up')]), 1).state, 'approval')
  assert.equal(taskOf(chat([user('pick'), ask({ ask: 'clarify', choices: ['a', 'b'] })])).state, 'question')
  assert.equal(taskOf(chat([user('clean up'), ask({ status: 'allowed' })])).state, 'answered')
})

test('a running turn is Working with its step; sent-but-not-started is Waiting; errors and stops show', () => {
  const tool = { id: 't1', kind: 'tool', callId: 'c', name: 'web_search', status: 'running', args: { query: 'x' } }
  const t = taskOf(chat([user('find'), tool], { status: 'thinking', activity: 'Searching' }))
  assert.equal(t.state, 'working')
  assert.equal(taskStatusText(t), 'Searching')
  assert.equal(t.turn.length, 2)
  assert.equal(taskOf(chat([user('go')], { status: 'sending' })).state, 'waiting')
  assert.equal(taskOf(chat([user('go'), { id: 'e', kind: 'error', text: 'HTTP 429' }])).state, 'failed')
  assert.equal(taskOf(chat([user('go'), bot('partial', { stopped: true })])).state, 'stopped')
})

test('archiving keeps working tasks where they are; a new request is not archived', () => {
  const t = taskOf(chat([user('a', 1), bot('x')]))
  assert.equal(taskSection('working', true), 'working')
  const later = taskOf(chat([user('a', 1), bot('x'), user('b', 2)], { status: 'thinking' }))
  assert.notEqual(later.key, t.key)
})

test('a teammate request is not a task: Owner\'s request stays the task (KHA-76)', () => {
  const t = taskOf(chat([user('hi', 1), { id: 'i', kind: 'incoming', from: 'dana', relay: 'request', text: 'Check prices', ts: 9 }]))
  assert.equal(t.request, 'hi')
  assert.equal(t.from, '')
})

test('groups come in order, newest first; the badge counts only what waits for you', () => {
  const a = { ...taskOf(chat([user('a', 1), bot('x')])), profile: 'a', key: 'a' }
  const b = { ...taskOf(chat([user('b', 3), ask()])), profile: 'b', key: 'b' }
  const c = { ...taskOf(chat([user('c', 2)], { status: 'thinking' })), profile: 'c', key: 'c' }
  const d = { ...taskOf(chat([user('d', 4), bot('y')])), profile: 'd', key: 'd' }
  const e = { ...taskOf(chat([user('e', 5)], { status: 'sending' })), profile: 'e', key: 'e' }
  const groups = groupTasks([a, b, c, d, e], new Set(['a']))
  assert.deepEqual(groups.map((g) => g.section), ['needs', 'working', 'waiting', 'archived'])
  assert.deepEqual(groups[0].tasks.map((t) => t.profile), ['d', 'b'])
  assert.deepEqual(groups[3].tasks.map((t) => t.profile), ['a'])
  assert.equal(needsYouCount([a, b, c, d, e]), 1)
})

test('number keys pick lettered answers', () => {
  assert.equal(choiceAt({ choices: ['x', 'y'] }, 2), 'y')
  assert.equal(choiceAt({ choices: ['x'] }, 0), undefined)
  assert.equal(choiceAt({ choices: ['x'] }, 3), undefined)
  assert.equal(choiceLetter(0), 'A')
  assert.equal(choiceLetter(3), 'D')
})

test('a step a denied approval stopped shows as failed', () => {
  const tool = { id: 't1', kind: 'tool', callId: 'c', name: 'terminal', status: 'done' }
  const out = markDeniedSteps([user('rm'), tool, ask({ status: 'denied' }), bot('ok')])
  assert.equal(out[1].status, 'error')
  const allowed = [user('rm'), tool, ask({ status: 'allowed' })]
  assert.equal(markDeniedSteps(allowed), allowed)
})

test('the title is one short line', () => {
  assert.equal(taskTitle({ request: 'one\n two', answer: '' }), 'one two')
  assert.equal(taskTitle({ request: 'x'.repeat(200), answer: '' }, 10).length, 10)
  assert.equal(taskTitle({ request: '', answer: '' }), 'Waiting for your OK')
})

test('answers are worded for what waits: a permission, or an action like sending an email', async () => {
  const { actionChoices, permissionLabel } = await import('../src/lib/tasks.ts')
  assert.equal(permissionLabel('once'), 'Allow once')
  assert.equal(permissionLabel('always'), 'Always allow')
  assert.deepEqual(actionChoices('send').map((c) => c.label), ['Send it', "Don't send"])
  assert.deepEqual(actionChoices('other').map((c) => c.choice), ['once', 'deny'])
})

test('a thread is one task from its first message, named by the thread', () => {
  const info = { key: 'chef~t1', title: 'Plan the dinner', created: 3 }
  const t = threadTaskOf(info, chat([user('Plan the dinner', 5), bot('Menu ready'), user('Add dessert', 8), bot('Added')], { profile: 'chef~t1' }))
  assert.equal(t.profile, 'chef')
  assert.equal(t.chatKey, 'chef~t1')
  assert.equal(t.key, 'chef~t1')
  assert.equal(taskTitle(t), 'Plan the dinner')
  assert.equal(t.turn[0].text, 'Plan the dinner')
  assert.equal(t.turn.length, 4)
  assert.equal(t.state, 'answered')
  assert.equal(t.ts, 3)
})

test('a thread not loaded yet shows as waiting, and an old error does not fail a later answer', () => {
  const info = { key: 'chef~t2', title: 'Book a table', created: 4 }
  assert.equal(threadTaskOf(info, undefined).state, 'waiting')
  const err = { id: 'e1', kind: 'error', text: 'timeout' }
  const t = threadTaskOf(info, chat([user('Book', 5), err, user('Try again', 6), bot('Booked')], { profile: 'chef~t2' }))
  assert.equal(t.state, 'answered')
  assert.equal(chatProfile('chef'), 'chef')
  assert.equal(taskOf(chat([user('a', 1), bot('b')])).chatKey, 'chef')
})
