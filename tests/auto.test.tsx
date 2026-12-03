import { expect, mock, test } from 'claude-code/testing'

import { AUTO_CLAUDE, claudeTurn } from '../hooks/list_next'
import { currentOf } from '../hooks/steps'
import { NOTES, TODOS, fileOf, mount, shows, start, toNextStep } from './kit'
import type { World } from './kit'

const NOW = Date.UTC(2026, 10, 19, 12, 0, 0)
const TICK = 15000
const TASK = '9000008'
const PATH = `${NOTES}/task-${TASK}/review.json`

const pathOf = (task: string) => `${NOTES}/task-${task}/review.json`

// A todo row with its review where review.py writes it.
const row = (id: string, rank: number, task: string, more: object = {}) => ({
  id,
  rank,
  effort: '1 h',
  tasks: [task],
  name: `Task ${task}`,
  prs: [],
  action: 'Go on.',
  review: `~/src/notes/task-${task}/review.json`,
  ...more,
})

const todos = (...items: object[]) => ({ checked: '19 Nov 2026', items })

const reviewOf = (task: string, next: object[], decisions: object[] = []): any => ({ task, updated: '2026-11-19T10:00:00Z', decisions, next })

const NOTE = { id: 'note', kind: 'claude', label: 'Draft a note for the reviewer', why: 'The reviewer asked why the field moved.', done: null }
const WAIT = { id: 'green', kind: 'wait', label: 'Tests on the pull request', when: 'the tests to go green', done: null }
const SENDS = { id: 'tester', kind: 'send', label: 'Tell tester it is ready', to: 'tester', where: 'chat', draft: '/n/DRAFT.md', done: null }
const DONE = { at: '2026-11-19T11:00:00Z', by: 'script' }

// The check script and the send script of a run step, and the hash review.py practice gives them.
const CHECK = '#!/bin/bash\necho check\n'
const SEND = '#!/bin/bash\nbash check.sh\n'
const HASH = '17b813b5f42827f68d13439b8b09a8fd34f13fbcfec0ffb63a0206c082c576f6'
const SCRIPTS = { '/n/check.sh': CHECK, '/n/send.sh': SEND }
const RUN = { id: 'push', kind: 'run', label: 'Upload the fix', send: '/n/send.sh', check: '/n/check.sh', practice: null, done: null }
const READY = { ...RUN, practice: { at: '2026-11-19T10:41:00Z', ok: true, hash: HASH } }

const ASK = {
  id: 'target',
  question: 'Upload this fix as it is?',
  options: [
    { id: 'yes', label: 'Yes, upload it', then: 'go' },
    { id: 'no', label: 'No, change the fix', then: 'work' },
  ],
  answer: { option: 'no', text: '', at: '2026-11-19T11:00:00Z' } as object | null,
}

// The prompts g sends, word for word as review.test.tsx has them.
const KEEP = 'Read the review file again right before you write it, and keep every answer, chat line and done mark you did not set.'
const AGENT = "Put the task number in each agent's description."
const DROP = 'When it ends, drop delegated on this item in /home/dev/src/notes/todos.json.'
const SKILL = 'Follow the todos:pane skill.'
const AFTER = 'When it ends, set "taken" to the UTC time on each answer you handled, rewrite the next steps in that review file (with a new practice run if a script or a text that gets sent changed), run review.py check on it and update the todo item.'
const NO_SEND = 'Nothing gets sent, posted or pushed, and no send script is run: such steps stay drafts for me.'

const STEP_PROMPT = [
  'Sent by the todos pane by itself; nobody typed it.',
  `From the todos pane: do the next step of task ${TASK}: Draft a note for the reviewer.`,
  'The reviewer asked why the field moved.',
  `Read ${PATH} (the step, my answers and the chat on each page) and do what the step says.`,
  AFTER,
  KEEP,
  AGENT,
  NO_SEND,
  DROP,
  SKILL,
].join('\n')

const ANSWERS_PROMPT = [
  'Sent by the todos pane by itself; nobody typed it.',
  `From the todos pane: continue task ${TASK} with my answers in its review.`,
  'Upload this fix as it is? You answered: No, change the fix',
  `Read ${PATH} (my decision answers and the chat on each page) and do the work these answers ask for.`,
  AFTER,
  KEEP,
  AGENT,
  NO_SEND,
  DROP,
  SKILL,
].join('\n')

const PRACTICE_PROMPT = [
  'Sent by the todos pane by itself; nobody typed it.',
  `From the todos pane: task ${TASK} is not ready to run: no practice run is on record.`,
  `Read ${PATH}. For the step "Upload the fix", write or fix the check script (it sends nothing) and the send script, run python3 ~/.local/share/todos-pane/kit/tools/review/review.py scan <check script> and go on only when it says ok, run only the check script, record it with python3 ~/.local/share/todos-pane/kit/tools/review/review.py practice ${TASK} push --ok or --fail, then run review.py check.`,
  KEEP,
  AGENT,
  'Nothing gets sent, posted or pushed, and the send script is never run: such steps stay drafts for me.',
  DROP,
  SKILL,
].join('\n')

// A prompt as g sends it: the same text without the first line the tick adds.
const plain = (text: string) => text.split('\n').slice(1).join('\n')

// A call is answered by one hook only, and the kit is frozen, so the answers a test brings itself are kept from the kit.
const without = (on: any, names: string[]) => (name: string, ...rest: unknown[]) => (names.includes(name) ? undefined : on(name, ...rest))

// The kit's clock never moves, so the tick runs on a clock the test advances.
const begin = async ($: any, on: any, files: Record<string, string | object>, own: string[] = []) => {
  const clock = mock.clock(on, { now: NOW })
  const world = await start($, without(on, ['clock.every', 'clock.now', ...own]), { [`${NOTES}/candidates.json`]: { items: [] }, ...files })
  return { world, clock, ui: await mount($) }
}

const rewrite = (world: World, path: string, value: object) => world.files.set(path, JSON.stringify(value))

const flagsOf = (world: World) => fileOf(world, TODOS).items.map((item: { delegated?: boolean }) => !!item.delegated)

// The agent drops delegated when it ends, as its prompt asks, and leaves the rest of the row as it is.
const agentEnds = (world: World) => {
  const file = fileOf(world, TODOS)
  rewrite(world, TODOS, { ...file, items: file.items.map((item: object) => ({ ...item, delegated: false })) })
}

const openReview = async (ui: any) => {
  if (!(await ui.find({ key: 'key-m' }))) {
    await ui.press({ key: 'key-x' })
  }
  await ui.press({ key: 'key-m' })
}

test("a step of Claude's starts at the next tick as g would start it, and not again once its agent ended with the step unchanged", async ($, on) => {
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), [PATH]: reviewOf(TASK, [NOTE, WAIT]) })
  expect(world.prompts).toEqual([])

  await clock.advance(TICK)
  expect(world.prompts).toEqual([{ text: STEP_PROMPT, asUser: undefined }])
  expect(flagsOf(world)).toEqual([true])
  expect(world.toasts).toEqual([`${TASK}: Claude started by itself: Draft a note for the reviewer`])
  expect((await ui.find({ type: 'Text', text: /^ · in progress, agent on it$/ }))?.props.color).toBe('merged')
  // The row keeps the step's key in the file, where every session reads it.
  expect(fileOf(world, TODOS).items[0].started.key).toBe(`${PATH} claude:note`)

  // The agent drops the flag but leaves the step open.
  agentEnds(world)
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(world.prompts).toHaveLength(1)
  expect(flagsOf(world)).toEqual([false])

  // The next step of Claude's is a new step, so it starts.
  rewrite(world, PATH, reviewOf(TASK, [{ ...NOTE, done: DONE }, { ...NOTE, id: 'reply', label: 'Answer the reviewer' }, WAIT]))
  await clock.advance(TICK)
  expect(world.prompts).toHaveLength(2)
  expect(world.prompts[1]?.text.split('\n')[1]).toBe(`From the todos pane: do the next step of task ${TASK}: Answer the reviewer.`)
  expect(world.toasts.at(-1)).toBe(`${TASK}: Claude started by itself: Answer the reviewer`)
  await ui.unmount()
})

test('answers that ask for work start Claude with those answers, and an answer changed later starts it again', async ($, on) => {
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), [PATH]: reviewOf(TASK, [WAIT], [ASK]) })
  await clock.advance(TICK)
  expect(world.prompts.map(one => one.text)).toEqual([ANSWERS_PROMPT])
  expect(flagsOf(world)).toEqual([true])
  expect(world.toasts).toEqual([`${TASK}: Claude started by itself: your answers`])

  // The agent ends without marking the answer as taken: the same answer is not sent again.
  agentEnds(world)
  await clock.advance(TICK)
  expect(world.prompts).toHaveLength(1)

  rewrite(world, PATH, reviewOf(TASK, [WAIT], [{ ...ASK, answer: { option: 'other', text: 'Split it in two.', at: '2026-11-19T11:30:00Z' } }]))
  await clock.advance(TICK)
  expect(world.prompts[1]?.text.split('\n').slice(1, 3)).toEqual([`From the todos pane: continue task ${TASK} with my answers in its review.`, 'Upload this fix as it is? You answered: Split it in two.'])
  expect(flagsOf(world)).toEqual([true])
  await ui.unmount()
})

test('a run step that is not ready to run goes back to Claude with the practice prompt g sends, and nothing runs', async ($, on) => {
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), ...SCRIPTS, [PATH]: reviewOf(TASK, [RUN, SENDS]) })
  await clock.advance(TICK)
  expect(world.prompts).toEqual([{ text: PRACTICE_PROMPT, asUser: undefined }])
  expect(flagsOf(world)).toEqual([true])
  expect(world.toasts).toEqual([`${TASK}: Claude started by itself: practice run for Upload the fix`])
  expect([world.runs, world.fills, world.copies]).toEqual([[], [], []])
  await ui.unmount()
})

test("nothing starts for a step of the owner's: a run ready to run, a send, a wait, an open decision or an optional step", async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos(row('a', 1, '9000002'), row('b', 2, '9000005'), row('c', 3, '9000003'), row('d', 4, '9000006'), row('e', 5, '9000007')),
    ...SCRIPTS,
    [pathOf('9000002')]: reviewOf('9000002', [READY, NOTE]),
    [pathOf('9000005')]: reviewOf('9000005', [SENDS, NOTE]),
    [pathOf('9000003')]: reviewOf('9000003', [WAIT, NOTE]),
    [pathOf('9000006')]: reviewOf('9000006', [NOTE], [{ ...ASK, answer: null }]),
    [pathOf('9000007')]: reviewOf('9000007', [{ ...NOTE, optional: true }, WAIT]),
  })
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(world.prompts).toEqual([])
  // A row that only waits has nothing for the owner either, so it leaves the list.
  expect(world.toasts).toEqual([
    '9000003 (Task 9000003): nothing for you now, so it left the list. u brings it back.',
    '9000007 (Task 9000007): nothing for you now, so it left the list. u brings it back.',
  ])
  expect(flagsOf(world)).toEqual([false, false, false, false, false])
  await ui.unmount()
})

test('a row an agent is on, a row the owner brought back and a done row start nothing, while the plain row under them does', async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos(row('a', 1, '9000002', { delegated: true }), row('b', 2, '9000005', { kept: true }), row('c', 3, '9000003', { done: true }), row('d', 4, TASK)),
    [pathOf('9000002')]: reviewOf('9000002', [NOTE]),
    [pathOf('9000005')]: reviewOf('9000005', [NOTE]),
    [pathOf('9000003')]: reviewOf('9000003', [NOTE]),
    [PATH]: reviewOf(TASK, [NOTE]),
  })
  await clock.advance(TICK)
  expect(world.prompts.map(one => one.text)).toEqual([STEP_PROMPT])
  expect(flagsOf(world)).toEqual([true, false, false, true])
  expect(world.toasts).toEqual([`${TASK}: Claude started by itself: Draft a note for the reviewer`])
  await ui.unmount()
})

test('a session whose pane waits undrawn starts nothing, since the owner does not see it there', async ($, on) => {
  on('ui.panes', () => ({ value: [{ id: 'todos', title: 'Todos', isShown: false, isFocused: false, isPlaced: false }] }))
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), [PATH]: reviewOf(TASK, [NOTE]) }, ['ui.panes'])
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(world.prompts).toEqual([])
  expect(world.toasts).toEqual([])
  expect(flagsOf(world)).toEqual([false])
  await ui.unmount()
})

test('at most two steps start on one tick, the top rows first, and the next tick starts the rest', async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos(row('c', 3, '9000003'), row('a', 1, '9000002'), row('b', 2, '9000005')),
    [pathOf('9000002')]: reviewOf('9000002', [NOTE]),
    [pathOf('9000005')]: reviewOf('9000005', [NOTE]),
    [pathOf('9000003')]: reviewOf('9000003', [NOTE]),
  })
  await clock.advance(TICK)
  expect(world.prompts).toHaveLength(2)
  expect(world.toasts).toEqual(['9000002: Claude started by itself: Draft a note for the reviewer', '9000005: Claude started by itself: Draft a note for the reviewer'])
  expect(flagsOf(world)).toEqual([false, true, true])

  await clock.advance(TICK)
  expect(world.prompts).toHaveLength(3)
  expect(world.toasts.at(-1)).toBe('9000003: Claude started by itself: Draft a note for the reviewer')
  expect(flagsOf(world)).toEqual([true, true, true])
  await ui.unmount()
})

test('a hand-over the chat refuses drops the flag again, says why once, and leaves the step to g', async ($, on) => {
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), [PATH]: reviewOf(TASK, [NOTE]) })
  world.refusal = 'a dialog is open'
  await clock.advance(TICK)
  expect(world.prompts).toEqual([])
  expect(flagsOf(world)).toEqual([false])
  expect(world.toasts).toEqual([`${TASK}: Not handed over: a dialog is open`])

  // The next ticks do not try again, so the toast does not come back every 15 s.
  world.refusal = ''
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(world.prompts).toEqual([])
  expect(world.toasts).toHaveLength(1)

  // g on the Next step page still hands the step over.
  if (!(await ui.find({ key: 'key-m' }))) {
    await ui.press({ key: 'key-x' })
  }
  await ui.press({ key: 'key-m' })
  await toNextStep(ui)
  await ui.press({ key: 'review-g' })
  expect(world.prompts.map(one => one.text)).toEqual([plain(STEP_PROMPT)])
  expect(flagsOf(world)).toEqual([true])
  await ui.unmount()
})

for (const [what, next, prompt, key] of [
  ["a step of Claude's", [NOTE], STEP_PROMPT, `${PATH} claude:note`],
  ['a run step not ready to run', [RUN], PRACTICE_PROMPT, `${PATH} run:push`],
] as const) {
  test(`${what} that g handed over is not started again by the tick once its agent ended with the step unchanged`, async ($, on) => {
    const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), ...SCRIPTS, [PATH]: reviewOf(TASK, [...next]) })
    await openReview(ui)
    await toNextStep(ui)
    await ui.press({ key: 'review-g' })
    expect(world.prompts.map(one => one.text)).toEqual([plain(prompt)])
    expect(fileOf(world, TODOS).items[0].started.key).toBe(key)

    // The owner goes back to the list, where the tick looks at the row again.
    await ui.press({ key: 'review-b' })
    agentEnds(world)
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(world.prompts).toHaveLength(1)
    expect(world.toasts).toEqual([])
    await ui.unmount()
  })
}

for (const flag of [{ delegated: true }, { done: true }, { removed: true }, { kept: true }]) {
  test(`a row another session marks ${Object.keys(flag)[0]} during the tick is not handed over`, async ($, on) => {
    let world: World | undefined
    let isTaking = false
    // The tick asks for the panes after it read the todo file, and the other session writes its flag right then.
    on('ui.panes', () => {
      if (world && isTaking) {
        rewrite(world, TODOS, todos(row('a', 1, TASK, flag)))
      }
      return { value: [{ id: 'todos', title: 'Todos', isShown: true, isFocused: true, isPlaced: true }] }
    })
    const begun = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), [PATH]: reviewOf(TASK, [NOTE]) }, ['ui.panes'])
    world = begun.world
    isTaking = true
    await begun.clock.advance(TICK)
    expect(world.prompts).toEqual([])
    expect(world.toasts).toEqual([])
    expect(fileOf(world, TODOS).items).toEqual([row('a', 1, TASK, flag)])
    await begun.ui.unmount()
  })
}

test('a reload of this code starts nothing at once: only the 15 s tick starts a step', async ($, on) => {
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), [PATH]: reviewOf(TASK, [NOTE]) })
  // A hot reload runs the session start again while the pane stays shown.
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(world.prompts).toEqual([])
  await clock.advance(TICK)
  expect(world.prompts.map(one => one.text)).toEqual([STEP_PROMPT])
  await ui.unmount()
})

test("with AUTO_CLAUDE false no step of Claude's starts by itself", () => {
  const step = reviewOf(TASK, [NOTE, WAIT])
  const answers = reviewOf(TASK, [WAIT], [ASK])
  const practice = reviewOf(TASK, [RUN])
  expect(AUTO_CLAUDE).toBe(true)
  expect([step, answers, practice].map(data => claudeTurn(data, currentOf(data), PATH)?.label)).toEqual([
    'Draft a note for the reviewer',
    'your answers',
    'practice run for Upload the fix',
  ])
  expect([step, answers, practice].map(data => claudeTurn(data, currentOf(data), PATH, false))).toEqual([undefined, undefined, undefined])
})

test('the tick leaves the row whose review is open here, where g is one key away, and starts its step once the owner goes back to the list', async ($, on) => {
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), [PATH]: reviewOf(TASK, [NOTE]) })
  await openReview(ui)
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(world.prompts).toEqual([])

  await ui.press({ key: 'review-b' })
  await clock.advance(TICK)
  expect(world.prompts.map(one => one.text)).toEqual([STEP_PROMPT])
  await ui.unmount()
})

test('an answer that asks for work, then a note with c on the same review, hand Claude the note alone, even with ticks in between', async ($, on) => {
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), [PATH]: reviewOf(TASK, [WAIT], [{ ...ASK, answer: null }]) })
  await openReview(ui)
  await ui.press({ key: 'review-2' })
  await ui.press({ key: 'review-c' })
  // Four ticks take the answer past its minute, so only the open review holds the tick back.
  for (let at = 0; at < 4; at++) {
    await clock.advance(TICK)
  }
  expect(world.prompts).toEqual([])

  await ui.input({ key: 'change', text: 'Keep the old label.\n' })
  expect(world.prompts).toHaveLength(1)
  expect(world.prompts[0]?.text.split('\n')[0]).toMatch(new RegExp(`^From the todos pane: change something in task ${TASK}, .*: Keep the old label\\.$`))
  expect(flagsOf(world)).toEqual([true])
  await ui.unmount()
})

test('an answer given less than a minute ago, maybe in a review another session shows, waits until it is a minute old', async ($, on) => {
  const answer = { option: 'no', text: '', at: new Date(NOW - 10000).toISOString() }
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), [PATH]: reviewOf(TASK, [WAIT], [{ ...ASK, answer }]) })
  // These ticks come 25, 40 and 55 seconds after the answer.
  for (let at = 0; at < 3; at++) {
    await clock.advance(TICK)
  }
  expect(world.prompts).toEqual([])

  await clock.advance(TICK)
  expect(world.prompts.map(one => one.text)).toEqual([ANSWERS_PROMPT])
  await ui.unmount()
})

test('a step another session started is not started again here, since the key on the row in the file holds for every session', async ($, on) => {
  const data = reviewOf(TASK, [NOTE, WAIT])
  // That session's agent ended with the step unchanged and dropped its flag.
  const started = { key: claudeTurn(data, currentOf(data), PATH)?.key, by: 'other' }
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos(row('a', 1, TASK, { started })), [PATH]: data })
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect([world.prompts, world.toasts]).toEqual([[], []])
  expect(flagsOf(world)).toEqual([false])
  expect(fileOf(world, TODOS).items[0].started).toEqual(started)
  await ui.unmount()
})

test('of two sessions that claim a row at once, only the one whose mark the file holds last hands it over', async ($, on) => {
  let world: World | undefined
  // The other session writes its own claim right after this one, before this one reads the file again.
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    const items = e.path === TODOS ? JSON.parse(e.text).items : []
    world?.files.set(e.path, items[0]?.started ? JSON.stringify(todos({ ...items[0], started: { ...items[0].started, by: 'other' } })) : e.text)
    return { value: undefined }
  })
  const begun = await begin($, on, { [TODOS]: todos(row('a', 1, TASK)), [PATH]: reviewOf(TASK, [NOTE]) }, ['fs.write'])
  world = begun.world
  await begun.clock.advance(TICK)
  expect([world.prompts, world.toasts]).toEqual([[], []])
  expect(fileOf(world, TODOS).items[0]).toMatchObject({ delegated: true, started: { key: `${PATH} claude:note`, by: 'other' } })
  await begun.ui.unmount()
})

test('g on a row another session claims at that moment hands nothing over, and the page says so', async ($, on) => {
  // The kit's world is known only once the session started, and the files are read before that.
  const files = new Map<string, string>([
    [TODOS, JSON.stringify(todos(row('a', 1, TASK)))],
    [PATH, JSON.stringify(reviewOf(TASK, [NOTE]))],
  ])
  let world: World | undefined
  let isTaking = false
  // The other session writes its claim right after g read the todo file.
  on('fs.read', (_: unknown, e: { path: string; as?: string }) => {
    const text = (world?.files ?? files).get(e.path)
    if (world && isTaking && e.path === TODOS) {
      isTaking = false
      rewrite(world, TODOS, todos(row('a', 1, TASK, { delegated: true, started: { key: `${PATH} claude:note`, by: 'other' } })))
    }
    return text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: e.as === 'bytes' ? { base64: text } : text }
  })
  const begun = await begin($, on, Object.fromEntries(files), ['fs.read'])
  world = begun.world
  await openReview(begun.ui)
  await toNextStep(begun.ui)
  isTaking = true
  await begun.ui.press({ key: 'review-g' })
  expect(world.prompts).toEqual([])
  expect(await shows(begun.ui, '^Not handed to Claude: another session handed it over$')).toBe(true)
  expect(fileOf(world, TODOS).items[0]).toMatchObject({ delegated: true, started: { by: 'other' } })
  await begun.ui.unmount()
})
