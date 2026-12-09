import { questionsIn, replyToQuestions, taskOf } from '../src/lib/tasks.ts'
import { islandItems, TEXT_QUESTION } from '../src/lib/island.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const SPAIN = `For January 2027, I'd look at the Canary Islands if you want winter sun. The Canaries are mild, around 20°C.

To put together flights, stays and an itinerary: where would you fly from, how many days do you have, and roughly what's your budget? Also, would you prefer beaches or city sightseeing?`

const chat = (items, extra = {}) => ({ profile: 'dana', loaded: true, status: 'idle', items, thinking: false, deliveries: {}, ...extra })
const user = (text, ts = 10) => ({ id: 'u' + ts, kind: 'user', text, ts })
const bot = (text, ts = 20, extra = {}) => ({ id: 'a' + ts, kind: 'assistant', text, ts, ...extra })

test('a list of questions in one sentence becomes one question each', () => {
  assert.deepEqual(questionsIn(SPAIN).map((q) => q.text), [
    'Where would you fly from?', 'How many days do you have?', "Roughly what's your budget?",
    'Would you prefer beaches or city sightseeing?',
  ])
})

test('"this or that" questions offer both as choices', () => {
  assert.deepEqual(questionsIn(SPAIN)[3].choices, ['Beaches', 'City sightseeing'])
})

test('an answer with no question asks nothing', () => {
  assert.deepEqual(questionsIn('12 times 12 is 144.'), [])
  assert.deepEqual(questionsIn('Here:\n```\nwhy?\n```\nDone.'), [])
})

test('only answered questions go in the reply, each after its question', () => {
  const qs = questionsIn(SPAIN)
  assert.equal(replyToQuestions(qs, ['Madrid', '', '2000 euros']), "Where would you fly from? Madrid\nRoughly what's your budget? 2000 euros")
  assert.equal(replyToQuestions(qs.slice(0, 1), ['Madrid']), 'Madrid')
  assert.equal(replyToQuestions(qs, []), '')
})

test('a task whose answer asks questions waits for Owner', () => {
  const t = taskOf(chat([user('plan me a trip to spain'), bot(SPAIN)]))
  assert.equal(t.state, 'question')
  assert.equal(t.questions.length, 4)
})

test('once Owner writes again, or while the bot works, the questions are not shown', () => {
  assert.equal(taskOf(chat([user('plan a trip'), bot(SPAIN), user('Madrid', 30)])).questions.length, 0)
  assert.equal(taskOf(chat([user('plan a trip'), bot(SPAIN)], { status: 'streaming' })).questions.length, 0)
  assert.equal(taskOf(chat([user('plan a trip'), bot(SPAIN, 20, { stopped: true })])).state, 'stopped')
})

test('the island shows written questions, answered as a message', () => {
  const [item] = islandItems({ 'dana~t1': chat([user('plan a trip'), bot(SPAIN)], { profile: 'dana~t1' }) }, [{ profile: 'dana', name: 'Dana' }], [], () => '')
  assert.equal(item.kind, 'question')
  assert.ok(item.id.startsWith(TEXT_QUESTION))
  assert.equal(item.chatKey, 'dana~t1')
  assert.equal(item.questions.length, 4)
  assert.equal(item.title, '4 questions in its answer')
})
