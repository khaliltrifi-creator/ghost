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

const { applyEvent, itemsFromHistory } = await import('../src/lib/chat.ts')
const { buildTasks, taskTitle, tasksByBot, latestEvents, TASK_COLORS } = await import('../src/lib/workflow.ts')
const { layoutCanvas, scatter } = await import('../src/lib/canvasLayout.ts')
// The mechanics tests look at every task; the Canvas itself shows only projects (tested below).
const buildAll = (b, c, n) => buildTasks(b, c, n, { projectsOnly: false })

const user = (content, timestamp, display_kind) => ({ role: 'user', content, timestamp, display_kind })
const assistant = (content, timestamp, extra = {}) => ({ role: 'assistant', content, timestamp, ...extra })
const call = (id, name, args, timestamp) => assistant('', timestamp, { tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }] })
const result = (id, content, timestamp) => ({ role: 'tool', tool_call_id: id, content, timestamp })
const send = (target, message, timestamp, id) => [
  call(id, 'message_agent', { target, message }, timestamp),
  result(id, JSON.stringify({ status: 'queued', to: `@${target}`, delivery_id: id, process_id: `proc_${id}` }), timestamp),
]
const completion = (id, res, timestamp) => user(
  `[IMPORTANT: Background process proc_${id} completed normally (exit code 0).\r\nOutput:\r\n${JSON.stringify({ ...res, delivery_id: id })}\r\n]\n\n[INTERNAL NOTIFICATION]`,
  timestamp, 'process_complete',
)
const chat = (profile, rows, extra = {}) => ({ profile, loaded: true, status: 'idle', thinking: false, deliveries: {}, items: itemsFromHistory(rows), ...extra })
const bots = ['maestro', 'riff', 'atlas', 'sage', 'echo'].map((profile) => ({ profile, name: profile[0].toUpperCase() + profile.slice(1) }))
const NOW = 100_000

test('a hand-off with its answer is one finished task with the teammate under the lead', () => {
  const chats = {
    maestro: chat('maestro', [
      user('Can you build me a music app with a lyrics page?', NOW - 600),
      ...send('riff', 'Write the hook for the app intro.', NOW - 590, 'd1'),
      assistant('Riff is on the hook.', NOW - 588),
      completion('d1', { reply: 'Hook: "Turn it up".', status: 'settled' }, NOW - 500),
      assistant('Riff wrote the hook: "Turn it up".', NOW - 495),
    ]),
    riff: chat('riff', [
      user('Message from Maestro (@maestro): Write the hook for the app intro.', NOW - 585, 'internal_notification'),
      call('w1', 'web_search', { query: 'catchy app hooks' }, NOW - 580),
      result('w1', '3 results', NOW - 570),
      assistant('Hook: "Turn it up".', NOW - 505),
    ]),
  }
  const tasks = buildAll(bots, chats, NOW)
  assert.equal(tasks.length, 1)
  const [task] = tasks
  assert.equal(task.lead, 'maestro')
  assert.equal(task.title, 'Build me a music app…')
  assert.equal(task.state, 'done')
  assert.deepEqual(task.nodes.map((n) => n.key), ['maestro', 'maestro>riff'])
  assert.equal(task.links[0].state, 'answered')
  assert.equal(task.links[0].reply, 'Hook: "Turn it up".')
  const riff = task.nodes[1]
  assert.equal(riff.steps, 1)
  assert.deepEqual(riff.events.map((e) => e.kind), ['received', 'step', 'reply'])
  assert.equal(riff.events[1].text, 'Searching: catchy app hooks')
  assert.match(riff.events[1].input, /catchy app hooks/)
  assert.equal(riff.events[1].output, '3 results')
  assert.ok(TASK_COLORS.includes(task.color))
})

test('a teammate that finished but whose answer never reached the lead does not keep the task waiting', () => {
  const T = NOW + 50000
  const chats = (at) => buildAll(bots, {
    maestro: chat('maestro', [user('Lights to gaming mode', T - 300), ...send('sage', 'Set the lights to gaming mode.', T - 299, 'l1'), assistant('Sage is on the lights.', T - 298)]),
    sage: chat('sage', [user('Message from Maestro (@maestro): Set the lights to gaming mode.', T - 297, 'internal_notification'), assistant('Lights are on gaming mode.', T - 290)]),
  }, at)
  let [task] = chats(T - 250)
  assert.equal(task.state, 'waiting')
  assert.equal(task.links[0].flow, 'up')
  ;[task] = chats(T)
  assert.equal(task.state, 'done')
  assert.equal(task.links[0].state, 'answered')
  assert.equal(task.links[0].reply, 'Lights are on gaming mode.')
  assert.equal(task.nodes[0].now, 'Done')
})

test('a plain question with no work is not a task', () => {
  const chats = { echo: chat('echo', [user('What is tomorrow like?', NOW - 100), assistant('A free day.', NOW - 90)]) }
  assert.deepEqual(buildAll(bots, chats, NOW), [])
})

test('live: the teammate works before its transcript shows the request, and data flows down', () => {
  const T = Date.now() / 1000
  let lead = chat('maestro', [user('Plan the launch party', T - 20)], { status: 'thinking', sessionId: 's' })
  lead = applyEvent(lead, { type: 'tool.start', payload: { tool_name: 'message_agent', tool_call_id: 'c1', args: { target: 'atlas', message: 'Find three venues.' } } })
  lead = applyEvent(lead, { type: 'tool.complete', payload: { tool_call_id: 'c1', result: '{"status":"queued","delivery_id":"x","to":"@atlas"}' } })
  lead = applyEvent(lead, { type: 'message.complete', payload: { text: 'Atlas is finding venues.' } })
  let atlas = chat('atlas', [user('Old question', T - 9000), assistant('Old answer', T - 8990)], { sessionId: 'a' })
  atlas = applyEvent(atlas, { type: 'message.start', payload: {} })
  atlas = applyEvent(atlas, { type: 'tool.start', payload: { tool_name: 'browser_navigate', tool_call_id: 'b1', args: { url: 'https://venues.example.com/list' } } })
  const now = Date.now() / 1000 + 1
  const tasks = buildAll(bots, { maestro: lead, atlas }, now)
  assert.equal(tasks.length, 1)
  const [task] = tasks
  assert.equal(task.state, 'working')
  assert.deepEqual(task.nodes.map((n) => [n.profile, n.state]), [['maestro', 'waiting'], ['atlas', 'working']])
  assert.equal(task.nodes[0].now, 'Waiting for Atlas')
  assert.equal(task.nodes[1].now, 'Opening venues.example.com')
  assert.equal(task.nodes[1].events[0].kind, 'received')
  assert.equal(task.links[0].state, 'active')
  assert.equal(task.links[0].flow, 'down')
  assert.deepEqual(Object.keys(tasksByBot(tasks)).sort(), ['atlas', 'maestro'])
  assert.ok(latestEvents(task, 3).some((e) => e.node.profile === 'atlas' && e.event.kind === 'step'))
})

test('a branch under a branch: the teammate hands part on', () => {
  const chats = {
    maestro: chat('maestro', [user('Build the app', NOW - 300), ...send('riff', 'Do the words', NOW - 299, 'a')]),
    riff: chat('riff', [
      user('Message from Maestro (@maestro): Do the words', NOW - 298, 'internal_notification'),
      ...send('sage', 'Check the grammar', NOW - 297, 'b'),
      assistant('Words done.', NOW - 200),
    ]),
    sage: chat('sage', [user('Message from Riff (@riff): Check the grammar', NOW - 296, 'internal_notification'), assistant('Fine.', NOW - 250)]),
  }
  const [task] = buildAll(bots, chats, NOW)
  assert.deepEqual(task.nodes.map((n) => [n.key, n.depth]), [['maestro', 0], ['maestro>riff', 1], ['maestro>riff>sage', 2]])
  assert.equal(buildAll(bots, chats, NOW).length, 1, 'teammate turns never show as tasks of their own')
})

test('running tasks never share a colour', () => {
  const chats = {}
  for (const [i, p] of ['maestro', 'riff', 'atlas', 'sage', 'echo'].entries()) {
    chats[p] = chat(p, [user(`Task number ${i}`, NOW - 50 + i), call(`t${i}`, 'web_search', { query: 'x' }, NOW - 40 + i)], { status: 'thinking' })
  }
  const tasks = buildAll(bots, chats, NOW)
  assert.equal(tasks.length, 5)
  assert.equal(new Set(tasks.map((t) => t.color)).size, 5)
})

test('the first running task is purple, the next yellow, and a task keeps its colour when an older one ends', () => {
  const T = NOW + 100000
  const a = chat('riff', [user('First job here', T - 50), call('a1', 'web_search', { query: 'x' }, T - 49)], { status: 'thinking' })
  const b = chat('sage', [user('Second job here', T - 40), call('b1', 'web_search', { query: 'y' }, T - 39)], { status: 'thinking' })
  let tasks = buildAll(bots, { riff: a, sage: b }, T)
  const color = (title) => tasks.find((t) => t.asked === title).color
  assert.equal(color('First job here'), TASK_COLORS[0])
  assert.equal(color('Second job here'), TASK_COLORS[1])
  tasks = buildAll(bots, { riff: { ...a, status: 'idle' }, sage: b }, T)
  assert.equal(color('Second job here'), TASK_COLORS[1])
})

test('a teammate that started before its chat shows the request does not wake its old task', () => {
  const T = Date.now() / 1000
  const old = [user('Send me the summary from @atlas', T - 7000), ...send('atlas', 'Send the summary.', T - 6999, 'old'),
    completion('old', { reply: 'Here it is.', status: 'settled' }, T - 6990), assistant('Here is the summary.', T - 6989)]
  let lead = chat('maestro', [...old, user('Build a music app', T - 5), ...send('atlas', 'Research music APIs.', T - 4, 'new')])
  const atlasRows = [{ role: 'user', display_kind: 'internal_notification', text: 'Message from Maestro (@maestro): Send the summary.', timestamp: T - 6998 }, assistant('Sent it.', T - 6995)]
  const atlas = chat('atlas', atlasRows, { status: 'thinking', foreignTurn: true })
  const tasks = buildAll(bots, { maestro: lead, atlas }, T)
  const oldTask = tasks.find((t) => t.asked.startsWith('Send me the summary'))
  const newTask = tasks.find((t) => t.asked === 'Build a music app')
  assert.equal(oldTask.state, 'done')
  assert.equal(newTask.state, 'working')
  assert.deepEqual(newTask.nodes.map((n) => [n.profile, n.state]), [['maestro', 'waiting'], ['atlas', 'working']])
})

test('only projects reach the Canvas: a one-to-one hand-off (lights on) is left out, three bots are a project', () => {
  const T = NOW + 90000
  const lights = {
    maestro: chat('maestro', [user('Lights off', T - 60), ...send('sage', 'Turn the lights off.', T - 59, 'x1'), completion('x1', { reply: 'Off.', status: 'settled' }, T - 50), assistant('Lights are off.', T - 49)]),
    sage: chat('sage', [user('Message from Maestro (@maestro): Turn the lights off.', T - 58, 'internal_notification'), call('l1', 'lights_set', { on: false }, T - 56), result('l1', 'ok', T - 55), assistant('Off.', T - 54)]),
  }
  assert.equal(buildTasks(bots, lights, T).length, 0)
  assert.equal(buildAll(bots, lights, T).length, 1)
  const team = {
    maestro: chat('maestro', [user('Plan the launch party', T - 60), ...send('sage', 'Lights plan.', T - 59, 'p1'), ...send('atlas', 'Find venues.', T - 59, 'p2'), assistant('On it.', T - 58)]),
    sage: chat('sage', [user('Message from Maestro (@maestro): Lights plan.', T - 57, 'internal_notification'), assistant('Done.', T - 50)]),
    atlas: chat('atlas', [user('Message from Maestro (@maestro): Find venues.', T - 57, 'internal_notification'), assistant('Three venues.', T - 40)]),
  }
  assert.equal(buildTasks(bots, team, T).length, 1)
})

test('one shared task: a follow-up to the same lead joins its task, and a teammate turn whose asker is not loaded is no task', () => {
  const T = NOW + 95000
  const round = (n, at) => [user(n === 1 ? 'Review the reimbursements' : 'Again', at), ...send('sage', `Check part ${n}.`, at + 1, `r${n}a`), ...send('atlas', `Check prices ${n}.`, at + 1, `r${n}b`),
    completion(`r${n}a`, { reply: 'ok', status: 'settled' }, at + 20), completion(`r${n}b`, { reply: 'ok', status: 'settled' }, at + 21), assistant(`Round ${n} done.`, at + 22)]
  const turnOf = (who, n, at) => [user(`Message from Maestro (@maestro): ${who} ${n}.`, at + 2, 'internal_notification'), assistant('ok', at + 10)]
  const chats = {
    maestro: chat('maestro', [...round(1, T - 400), ...round(2, T - 340), ...round(3, T - 100)]),
    sage: chat('sage', [user('Message from Riff (@riff): Old ask from a chat that is not loaded.', T - 900, 'internal_notification'), call('z', 'web_search', { query: 'x' }, T - 899), assistant('Sent.', T - 890),
      ...turnOf('Check part', 1, T - 400), ...turnOf('Check part', 2, T - 340), ...turnOf('Check part', 3, T - 100)]),
    atlas: chat('atlas', [...turnOf('Check prices', 1, T - 400), ...turnOf('Check prices', 2, T - 340), ...turnOf('Check prices', 3, T - 100)]),
  }
  const tasks = buildAll(bots, chats, T)
  // Rounds 1 and 2 are one task (round 2 came 38 s after round 1 ended); round 3 came 200 s later: its own task.
  assert.deepEqual(tasks.map((t) => t.title).sort(), ['Again', 'Review the reimbursements'])
  const first = tasks.find((t) => t.title === 'Review the reimbursements')
  assert.deepEqual(first.nodes.map((n) => n.key), ['maestro', 'maestro>sage', 'maestro>atlas'])
  assert.equal(first.nodes[1].events.filter((e) => e.kind === 'reply').length, 2)
  assert.equal(first.state, 'done')
})

test('task names', () => {
  assert.equal(taskTitle('Hey, can you build a music app for me'), 'Build a music app for me')
  assert.equal(taskTitle('@riff please write the hook. Then send it'), 'Write the hook')
  assert.equal(taskTitle('I need you to find flights to Rome next friday under 2000 AED'), 'Find flights to Rome next friday…')
  assert.equal(taskTitle('```code```'), 'Task')
})

test('layout: idle bots dock top-left small, working bots big in a tree; any number of bots fits', () => {
  let lead = chat('maestro', [user('Plan the launch party', NOW - 20), ...send('atlas', 'Find venues', NOW - 19, 'v')], { status: 'thinking' })
  const many = Array.from({ length: 40 }, (_, i) => ({ profile: `b${i}`, name: `B${i}` }))
  const all = [...bots, ...many]
  const tasks = buildAll(all, { maestro: lead }, NOW)
  const width = 390
  const lay = layoutCanvas({ width, height: 700, bots: all.map((b) => b.profile), tasks })
  const node = (p) => lay.nodes.find((n) => n.profile === p && n.home)
  assert.equal(node('maestro').mode, 'tree')
  assert.equal(node('atlas').mode, 'tree')
  assert.equal(node('echo').mode, 'dock')
  assert.ok(node('echo').size < node('maestro').size / 2)
  assert.ok(node('echo').x < width / 2 && node('echo').y < node('maestro').y)
  for (const n of lay.nodes) assert.ok(n.x >= 0 && n.x + n.size <= width + 0.5, `${n.profile} inside the width`)
  assert.equal(lay.wires.length, 1)
  assert.equal(lay.wires[0].color, tasks[0].color)
  const wide = layoutCanvas({ width: 1440, height: 900, bots: all.map((b) => b.profile), tasks, landscape: true })
  assert.ok(wide.height <= 900)
  const idle = layoutCanvas({ width, height: 700, bots: all.map((b) => b.profile), tasks: [] })
  assert.ok(idle.nodes.every((n) => n.mode === 'float'))
  assert.equal(scatter(all.map((b) => b.profile), width, 700).length, all.length)
})

test('wide canvas: floating bots fill even rows and never overlap', () => {
  for (const n of [3, 5, 8, 9, 14]) {
    const bots = Array.from({ length: n }, (_, i) => 'bot' + i)
    const nodes = scatter(bots, 1160, 360, true)
    for (const a of nodes) {
      assert.ok(a.x >= 0 && a.x + a.size <= 1160, `${a.profile} inside the width`)
      for (const b of nodes) if (a !== b) {
        const apart = a.x + a.size <= b.x || b.x + b.size <= a.x || a.y + a.size <= b.y || b.y + b.size <= a.y
        assert.ok(apart, `${a.profile} and ${b.profile} overlap with ${n} bots`)
      }
    }
    // No row holds fewer than half as many bots as the widest one.
    const cols = Math.ceil(n / Math.ceil(n / Math.min(n, 6)))
    const last = n - cols * (Math.ceil(n / cols) - 1)
    assert.ok(last * 2 >= cols || n <= cols, `${n} bots: last row ${last} of ${cols}`)
  }
})

test('a workflow report shows as hand-offs and the bot\'s own words; its own steps stay out', () => {
  const report = 'Message from ⚙ Workflow (@workflow): The workflow “MMA” finished.\n[[ghost-workflow {"run":"r","workflow":"w","name":"MMA","state":"done","steps":[{"bot":"connor-mcgregor","state":"done","id":"r-c","reply":"ten names"},{"bot":"charles-oliveira","state":"done","id":"r-o","reply":"five names"}]}]]\n\nResult:\nfive names'
  const rows = [
    { role: 'user', display_kind: 'internal_notification', content: 'Message from ⚙ Workflow (@workflow): Say hi.\n\n[Ghost Bot workflow step: ...]', timestamp: 1 },
    { role: 'assistant', content: 'hi (step answer)', timestamp: 2 },
    { role: 'user', display_kind: 'internal_notification', content: report, timestamp: 3 },
    { role: 'assistant', content: 'Connor and Charles picked these five.', timestamp: 4 },
  ]
  const items = itemsFromHistory(rows).filter((i) => !(i.kind === 'meta' && i.variant === 'time') && i.kind !== 'incoming')
  assert.deepEqual(items.map((i) => i.kind === 'meta' ? `${i.variant}:${(i.bots ?? []).join() || i.text}` : `${i.kind}:${i.text}`), [
    'notice:Ran workflow “MMA”',
    'messaged:connor-mcgregor', 'message-from:connor-mcgregor',
    'messaged:charles-oliveira', 'message-from:charles-oliveira',
    'assistant:Connor and Charles picked these five.',
  ])
})
