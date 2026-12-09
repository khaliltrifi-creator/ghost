import { groupTasks, needsYouCount, taskOf, taskSection, taskTitle } from '../src/lib/tasks.ts'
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
  assert.equal(taskSection(t.state), 'done')
})

test('a waiting approval or a hub OK puts the task under Needs you', () => {
  assert.equal(taskOf(chat([user('clean up'), ask()])).state, 'approval')
  assert.equal(taskOf(chat([user('clean up')]), 1).state, 'approval')
  assert.equal(taskOf(chat([user('pick'), ask({ ask: 'clarify', choices: ['a', 'b'] })])).state, 'question')
  assert.equal(taskOf(chat([user('clean up'), ask({ status: 'allowed' })])).state, 'answered')
})

test('a running turn is Working with its steps; errors and stops show', () => {
  const tool = { id: 't1', kind: 'tool', callId: 'c', name: 'web_search', status: 'running', args: { query: 'x' } }
  const t = taskOf(chat([user('find'), tool], { status: 'thinking', activity: 'Searching' }), 0, (n) => `did ${n}`)
  assert.equal(t.state, 'working')
  assert.deepEqual(t.steps, [{ text: 'did web_search', status: 'running' }])
  assert.equal(t.activity, 'Searching')
  const todos = taskOf(chat([user('go')], { status: 'streaming', todos: [{ text: 'a', status: 'completed' }, { text: 'b', status: 'in_progress' }, { text: 'c', status: 'pending' }] }))
  assert.deepEqual(todos.steps.map((s) => s.status), ['done', 'running', 'pending'])
  assert.equal(taskOf(chat([user('go'), { id: 'e', kind: 'error', text: 'HTTP 429' }])).state, 'failed')
  assert.equal(taskOf(chat([user('go'), bot('partial', { stopped: true })])).state, 'stopped')
})

test('a teammate request counts as the task', () => {
  const t = taskOf(chat([user('hi', 1), { id: 'i', kind: 'incoming', from: 'dana', relay: 'request', text: 'Check prices', ts: 9 }]))
  assert.equal(t.request, 'Check prices')
  assert.equal(t.from, 'dana')
})

test('sections come in order, newest first, and the badge counts Needs you', () => {
  const a = { ...taskOf(chat([user('a', 1), bot('x')])), profile: 'a' }
  const b = { ...taskOf(chat([user('b', 3), ask()])), profile: 'b' }
  const c = { ...taskOf(chat([user('c', 2)], { status: 'thinking' })), profile: 'c' }
  const d = { ...taskOf(chat([user('d', 4), bot('y')])), profile: 'd' }
  const groups = groupTasks([a, b, c, d])
  assert.deepEqual(groups.map((g) => g.section), ['needs', 'working', 'done'])
  assert.deepEqual(groups[2].tasks.map((t) => t.profile), ['d', 'a'])
  assert.equal(needsYouCount([a, b, c, d]), 1)
})

test('the title is one short line', () => {
  assert.equal(taskTitle({ request: 'one\n two', answer: '' }), 'one two')
  assert.equal(taskTitle({ request: 'x'.repeat(200), answer: '' }, 10).length, 10)
  assert.equal(taskTitle({ request: '', answer: '' }), 'Waiting for your OK')
})
