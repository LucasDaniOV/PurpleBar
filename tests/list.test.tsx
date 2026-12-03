import { expect, mock, test } from 'claude-code/testing'

import { LOGO, LOGO_PNG, NOTES, SETTINGS, TODOS, fileOf, mount, shows, start } from './kit'
import type { World } from './kit'

const NOW = Date.UTC(2026, 10, 19, 12, 0, 0)
const TICK = 15000

const ITEMS = [
  { id: 'a', rank: 1, effort: '1 min', tasks: ['9000002'], name: 'Close two merged PRs', prs: ['ent#900001'], action: 'Close both PRs.', details: 'Both landed on 20.0.' },
  { id: 'b', rank: 2, effort: '1 h', tasks: ['9000005'], name: 'Sample report', prs: [], action: 'Pick one of two options.' },
  { id: 'c', rank: 3, effort: '1 day', tasks: ['9000003'], name: 'Sample allowance task', prs: [], action: 'Answer the threads.' },
]

const CANDS = { items: [{ id: '9000006', name: 'Sample matrix', priority: 'Urgent', rank: 3, created: '2026-11-17', tags: [] }] }

const reviewPath = (task: string) => `${NOTES}/task-${task}/review.json`

// The first three todos, each with what the test adds to it by id.
const todos = (more: Record<string, object> = {}) => ({ checked: '19 Nov 2026', items: ITEMS.map(item => ({ ...item, ...(more[item.id] ?? {}) })) })

const withReview = (task: string) => ({ review: `~/src/notes/task-${task}/review.json` })

// The check script and the send script of a run step, and the hash review.py practice gives them.
const CHECK = '#!/bin/bash\necho check\n'
const SEND = '#!/bin/bash\nbash check.sh\n'
const HASH = '17b813b5f42827f68d13439b8b09a8fd34f13fbcfec0ffb63a0206c082c576f6'
const SCRIPTS = { '/n/check.sh': CHECK, '/n/send.sh': SEND }

const RUN = { id: 'push', kind: 'run', label: 'Upload the fix', send: '/n/send.sh', check: '/n/check.sh', practice: { at: '2026-11-19T10:41:00Z', ok: true, hash: HASH }, done: null }
const SENDS = { id: 'tester', kind: 'send', label: 'Tell tester it is ready', to: 'tester', where: 'chat', draft: '/n/DRAFT.md', done: null }
const WAIT = { id: 'green', kind: 'wait', label: 'Tests on the pull request', when: 'the tests to go green', done: null }
const DO = { id: 'rebuild', kind: 'do', label: 'Rebuild the tests on runbot', how: 'Open the runbot page and click Rebuild.', done: null }
const DONE = { at: '2026-11-19T11:00:00Z', by: 'script' }
const DECISION = { id: 'target', question: 'Push to 20.0?', options: [{ id: 'yes', label: 'Yes', then: 'go' }], answer: null }

const reviewOf = (task: string, next: object[], decisions: object[] = []) => ({ task, updated: '2026-11-19T10:00:00Z', decisions, next })

// A call is answered by one hook only, and the kit is frozen, so the answers a test brings itself are kept from the kit.
const without = (on: any, names: string[]) => (name: string, ...rest: unknown[]) => (names.includes(name) ? undefined : on(name, ...rest))

// The kit's clock never moves, so the tick runs on a clock the test advances.
// A test that brings its own clock.now keeps it from the mock clock too, which then only runs the timers.
const begin = async ($: any, on: any, files: Record<string, string | object>, own: string[] = []) => {
  const clock = mock.clock(without(on, own), { now: NOW })
  const world = await start($, without(on, ['clock.every', 'clock.now', ...own]), { [`${NOTES}/candidates.json`]: { items: [] }, ...files })
  return { world, clock, ui: await mount($) }
}

// /todos closes the open pane, and opens it again.
const TOGGLE: any = { command: 'todos', args: '', origin: { kind: 'user' }, presentation: {} }

const colorOf = async (ui: any, text: RegExp) => (await ui.find({ type: 'Text', text }))?.props.color

const rewrite = (world: World, path: string, value: object) => world.files.set(path, JSON.stringify(value))

test('m on a row with no review shows the no review yet page with the drafts found, and b goes back to that row', async ($, on) => {
  const { world, ui } = await begin($, on, { [TODOS]: todos(), [`${NOTES}/candidates.json`]: CANDS })
  world.folders.set(`${NOTES}/task-9000005`, [
    { name: 'HANDOFF.md', kind: 'file', mtimeMs: 10 },
    { name: 'DRAFT_tester.md', kind: 'file', mtimeMs: 30 },
    { name: 'push_demo.sh', kind: 'file', mtimeMs: 20 },
    { name: 'notes.txt', kind: 'file', mtimeMs: 40 },
    { name: 'REPLY_old', kind: 'dir', mtimeMs: 50 },
    ...Array.from({ length: 11 }, (_, at) => ({ name: `check_${at}.sh`, kind: 'file' as const, mtimeMs: at === 0 ? 1 : 25 })),
  ])

  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-m' })
  expect(await shows(ui, '^9000005 · no review page yet \\(older hand-over\\)$')).toBe(true)
  expect(await shows(ui, '^Pick one of two options.$')).toBe(true)
  expect(await ui.find({ key: 'key-x' })).toBeUndefined()
  expect(await ui.find({ key: 'swallow-q' })).toBeDefined()
  const go = await ui.find({ key: 'noreview-g' })
  expect([go?.props.hotkey, go?.props.label]).toEqual(['g', 'ask Claude to write the review from the notes'])
  expect((await ui.find({ key: 'noreview-b' }))?.props.autoFocus).toBe(true)
  expect(world.opens.every(one => one.columns === 400)).toBe(true)

  // Files only, by the start of their name, the newest first and twelve at most.
  expect(await shows(ui, '^Drafts found:$')).toBe(true)
  const drafts = (await ui.findAll({ type: 'Text', text: /^task-9000005\// })).map((one: any) => one.text)
  expect(drafts).toHaveLength(12)
  expect(drafts[0]).toBe('task-9000005/DRAFT_tester.md')
  expect(drafts.at(-1)).toBe('task-9000005/push_demo.sh')
  expect(await shows(ui, 'notes.txt')).toBe(false)
  expect(await shows(ui, 'REPLY_old')).toBe(false)

  await ui.press({ key: 'noreview-b' })
  expect(await ui.find({ key: 'noreview-g' })).toBeUndefined()
  expect((await ui.find({ key: 'b' }))?.props.autoFocus).toBe(true)
  expect(world.prompts).toEqual([])

  // A row with no notes folder says so, and a possible task has no review at all.
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-m' })
  expect(await shows(ui, '^Drafts found: none$')).toBe(true)
  await ui.press({ key: 'noreview-b' })
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-m' })
  expect(await ui.find({ key: 'noreview-g' })).toBeUndefined()
  expect(await ui.find({ key: 'key-x' })).toBeDefined()
  await ui.unmount()
})

test('g on the no review yet page asks Claude for the review in the agreed words, marks the row and goes back', async ($, on) => {
  const { world, ui } = await begin($, on, { [TODOS]: todos() })
  world.folders.set(`${NOTES}/task-9000002`, [
    { name: 'HANDOFF.md', kind: 'file', mtimeMs: 10 },
    { name: 'send_0105.sh', kind: 'file', mtimeMs: 30 },
  ])

  await ui.press({ key: 'key-m' })
  await ui.press({ key: 'noreview-g' })
  expect(world.prompts).toEqual([
    {
      text: [
        'From the todos pane: write the review page for todo 9000002 (Close two merged PRs) from the notes that exist, with one small agent and no rework of the task.',
        'Item a: Close two merged PRs.',
        'Tasks: 9000002.',
        'PRs: ent#900001.',
        'Action: Close both PRs.',
        'Details: Both landed on 20.0.',
        `Draft files found: ${NOTES}/task-9000002/send_0105.sh ${NOTES}/task-9000002/HANDOFF.md`,
        'Read ~/.local/share/todos-pane/kit/docs/review_schema.md, run python3 ~/.local/share/todos-pane/kit/tools/review/review.py new 9000002, fill the file from the HANDOFF, the drafts and the scripts in ~/src/notes/task-9000002/, then run review.py check and review.py sync.',
        'An old push script counts as not practised: write a check script that sends nothing, run python3 ~/.local/share/todos-pane/kit/tools/review/review.py scan <check script> and go on only when it says ok, run only that script, and record it with review.py practice.',
        'Nothing gets sent, posted or pushed, and no push or send script is run, not even with DRY=1: such steps stay drafts for me.',
        'When it ends, drop delegated on this item in /home/dev/src/notes/todos.json.',
        'Follow the todos:pane skill.',
      ].join('\n'),
      asUser: undefined,
    },
  ])
  expect(world.runs).toEqual([])
  expect(fileOf(world, TODOS).items[0].delegated).toBe(true)
  expect(await ui.find({ key: 'noreview-g' })).toBeUndefined()
  expect(await colorOf(ui, /^ · in progress, agent on it$/)).toBe('merged')

  // With no draft the line is left out, and a chat that refuses leaves the row as it was.
  world.refusal = 'a dialog is open'
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-m' })
  await ui.press({ key: 'noreview-g' })
  expect(world.prompts).toHaveLength(1)
  expect(fileOf(world, TODOS).items[1].delegated).toBe(false)
  expect(world.toasts).toEqual(['Not handed over: a dialog is open'])
  world.refusal = ''
  await ui.press({ key: 'key-m' })
  await ui.press({ key: 'noreview-g' })
  expect(world.prompts[1]?.text).not.toContain('Draft files found')
  await ui.unmount()
})

test('closing the pane forgets the no review yet page', async ($, on) => {
  const { ui } = await begin($, on, { [TODOS]: todos() })
  await ui.press({ key: 'key-m' })
  expect(await ui.find({ key: 'noreview-g' })).toBeDefined()
  await $.command.run(TOGGLE)
  expect(await ui.find({ key: 'noreview-g' })).toBeUndefined()
  expect(await ui.find({ key: 'key-x' })).toBeDefined()
  await ui.unmount()
})

test('a row tail names the current step of its review in its color, and the header counts follow', async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos({ a: { ...withReview('9000002'), ready: true }, b: { ...withReview('9000005'), decisions: 3 }, c: { ...withReview('9000003'), waiting: true } }),
    ...SCRIPTS,
    [reviewPath('9000002')]: reviewOf('9000002', [RUN, WAIT]),
    [reviewPath('9000005')]: reviewOf('9000005', [RUN, SENDS]),
    [reviewPath('9000003')]: reviewOf('9000003', [{ ...RUN, done: DONE }, WAIT]),
  })

  // Only a run is left for the owner: green. A message follows the run: yellow. Only a wait: no color, and the flag of the file no longer speaks.
  expect(await colorOf(ui, /^ · run push$/)).toBe('success')
  expect(await colorOf(ui, /^Close two merged PRs$/)).toBe('success')
  expect(await shows(ui, '^ · ready to push$')).toBe(false)
  expect(await shows(ui, '3 decisions')).toBe(false)
  expect(await colorOf(ui, /^Sample report$/)).toBe('warning')
  const wait = await ui.find({ type: 'Text', text: /^ · waits for the tests to go g…$/ })
  expect([wait?.props.color, wait?.props.dimColor]).toEqual([undefined, true])
  expect(await colorOf(ui, /^Sample allowance task$/)).toBeUndefined()
  expect(await shows(ui, '^ · waiting for you$')).toBe(false)
  expect(await shows(ui, '^3 to do · 1 ready to push · 1 waiting for you · checked 19 Nov 2026$')).toBe(true)

  // The next tick reads the files again: an open decision, a script changed after its practice run, a message to send.
  // The chat refuses the practice run the tick hands to Claude, so that row keeps its tail.
  rewrite(world, reviewPath('9000002'), reviewOf('9000002', [RUN, WAIT], [DECISION, { ...DECISION, id: 'second' }]))
  world.files.set('/n/send.sh', `${SEND}echo more\n`)
  rewrite(world, reviewPath('9000003'), reviewOf('9000003', [{ ...RUN, done: DONE }, SENDS]))
  world.refusal = 'a dialog is open'
  await clock.advance(TICK)
  world.refusal = ''
  expect(world.toasts).toEqual(['9000005: Not handed over: a dialog is open'])
  expect(await colorOf(ui, /^ · 2 decisions$/)).toBe('error')
  expect(await colorOf(ui, /^9000002$/)).toBe('error')
  expect(await colorOf(ui, /^ · needs a practice run$/)).toBe('warning')
  expect(await colorOf(ui, /^ · send tester$/)).toBe('warning')
  expect(await shows(ui, '^3 to do · 1 need a decision · 2 waiting for you · checked 19 Nov 2026$')).toBe(true)

  // An agent on the row keeps it purple, and a review with no step list leaves the row to the flags of the file.
  rewrite(world, TODOS, todos({ a: { ...withReview('9000002'), delegated: true }, b: { ...withReview('9000005'), decisions: 3 }, c: { ...withReview('9000003'), waiting: true } }))
  rewrite(world, reviewPath('9000005'), { task: '9000005', updated: '2026-11-19T10:00:00Z', next: [] })
  rewrite(world, reviewPath('9000003'), { task: '9000003', updated: '2026-11-19T10:00:00Z', next: [] })
  await clock.advance(TICK)
  expect(await colorOf(ui, /^ · in progress, agent on it$/)).toBe('merged')
  expect(await shows(ui, '2 decisions')).toBe(false)
  expect(await colorOf(ui, /^ · 3 decisions$/)).toBe('error')
  expect(await colorOf(ui, /^ · waiting for you$/)).toBe('warning')
  await ui.unmount()
})

test('a row whose steps are all done marks itself done at the next tick, u brings it back, and it then stays', async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos({ a: withReview('9000002'), b: withReview('9000005'), c: withReview('9000003') }),
    ...SCRIPTS,
    [reviewPath('9000002')]: reviewOf('9000002', [RUN, SENDS]),
    // A message still to send: not done.
    [reviewPath('9000005')]: reviewOf('9000005', [{ ...RUN, done: DONE }, SENDS]),
    // An older review with its one reply posted has no step list, so it never counts as done.
    [reviewPath('9000003')]: { task: '9000003', updated: '2026-11-19T10:00:00Z', proof: { replies: [{ where: 'the pull request', file: '/n/DRAFT.md', posted: true }] } },
  })

  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-j' })
  rewrite(world, reviewPath('9000002'), reviewOf('9000002', [{ ...RUN, done: DONE }, { ...SENDS, done: { ...DONE, by: 'owner' } }]))
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items.map((item: any) => !!item.done)).toEqual([true, false, false])
  expect(await shows(ui, '^Close two merged PRs$')).toBe(false)
  expect(world.toasts).toEqual(['9000002 (Close two merged PRs): every step is done, so it left the list. u brings it back.'])
  // The cursor stays on the row the owner was on.
  expect((await ui.find({ key: 'c' }))?.props.autoFocus).toBe(true)
  expect(await shows(ui, '^ · all steps done$')).toBe(false)

  await ui.press({ key: 'key-u' })
  expect(fileOf(world, TODOS).items[0].done).toBe(false)
  expect(fileOf(world, TODOS).items[0].kept).toBe(true)
  expect(await shows(ui, '^Close two merged PRs$')).toBe(true)
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items[0].done).toBe(false)
  expect(world.toasts).toHaveLength(1)
  await ui.unmount()
})

test('a row an agent works on does not mark itself done', async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos({ a: { ...withReview('9000002'), delegated: true } }),
    [reviewPath('9000002')]: reviewOf('9000002', [{ ...SENDS, done: DONE }]),
  })
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items[0].done).toBeUndefined()
  expect(world.toasts).toEqual([])
  await ui.unmount()
})

test('a delegated row with no agent seen on two ticks in a row says so and keeps its flag', async ($, on) => {
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos({ a: { delegated: true }, b: { delegated: true }, c: { delegated: true } }) })
  const hints = async () => (await ui.findAll({ type: 'Text', text: /^ · no agent seen here$/ })).length
  world.agents = [
    { id: '1', description: 'todo 9000002 rebase', type: 'general-purpose', status: 'running' },
    { id: '2', description: 'todo 9000005 review', type: 'general-purpose', status: 'completed' },
  ]

  await clock.advance(TICK)
  expect(await hints()).toBe(0)
  await clock.advance(TICK)
  expect(await hints()).toBe(2)
  expect((await ui.find({ type: 'Text', text: /^ · no agent seen here$/ }))?.props.dimColor).toBe(true)
  expect(await colorOf(ui, /^Sample report$/)).toBe('merged')
  expect(fileOf(world, TODOS).items.map((item: any) => item.delegated)).toEqual([true, true, true])
  expect(world.writes).toEqual([])

  // An agent that names the task and can still work takes the hint away.
  world.agents = [...world.agents, { id: '3', description: 'fix 9000003', type: 'general-purpose', status: 'idle' }]
  await clock.advance(TICK)
  expect(await hints()).toBe(1)
  await ui.unmount()
})

test('an MVP row comes first whatever its rank and wears a bold MVP badge', async ($, on) => {
  const { ui } = await begin($, on, { [TODOS]: todos({ c: { mvp: true } }) })
  const badge = await ui.find({ type: 'Text', text: /^ MVP $/ })
  expect(badge?.props.bold).toBe(true)
  expect(badge?.props.inverse).toBe(true)
  // Each name shows in other places too, so the order is that of the first time each one shows.
  const names = [...new Set((await ui.findAll({ type: 'Text', text: /^(Close two merged PRs|Sample report|Sample allowance task)$/ })).map((one: any) => one.text))]
  expect(names).toEqual(['Sample allowance task', 'Close two merged PRs', 'Sample report'])
  await ui.unmount()
})

test('the list starts with the login in the accent, then todos in dim', { options: { login: 'jdoe' } }, async ($, on) => {
  const { ui } = await begin($, on, { [TODOS]: todos() })
  const login = await ui.find({ type: 'Text', text: /^jdoe$/ })
  expect([login?.props.bold, login?.props.color]).toEqual([true, 'claude'])
  expect((await ui.find({ type: 'Text', text: /^ · todos$/ }))?.props.dimColor).toBe(true)
  expect(await shows(ui, 'set your login')).toBe(false)
  expect(await shows(ui, 'connections missing')).toBe(false)
  await ui.unmount()
})

test('without a login the list starts with todos and asks for the login in the accent', async ($, on) => {
  const { ui } = await begin($, on, { [TODOS]: todos() })
  expect((await ui.find({ type: 'Text', text: /^todos$/ }))?.props.bold).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^ · set your login in \/config$/ }))?.props.color).toBe('claude')
  await ui.unmount()
})

test('a picture beside the settings file heads the list in place of the login, three rows high at its proportions', { options: { login: 'jdoe' } }, async ($, on) => {
  const { ui } = await begin($, on, { [TODOS]: todos(), [LOGO]: LOGO_PNG })
  const logo = await ui.find({ key: 'logo' })
  expect([logo?.type, logo?.props.source.png, logo?.props.columns, logo?.props.rows, logo?.props.alt]).toEqual(['Image', LOGO_PNG, 18, 3, 'jdoe · todos'])
  expect(await shows(ui, '^jdoe$')).toBe(false)
  await ui.unmount()
})

test('a file there that is no PNG leaves the login as the header', { options: { login: 'jdoe' } }, async ($, on) => {
  const { ui } = await begin($, on, { [TODOS]: todos(), [LOGO]: btoa('not a picture') })
  expect(await ui.find({ key: 'logo' })).toBeUndefined()
  expect(await shows(ui, '^jdoe$')).toBe(true)
  await ui.unmount()
})

test('the picture a start draws heads the list once the draw ends, with no key pressed', { options: { login: 'jdoe' } }, async ($, on) => {
  let end = () => {}
  const ended = new Promise<void>(resolve => {
    end = resolve
  })
  let world: World | undefined
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/plugin/todos' } }))
  on('env.set', () => ({ value: {} }))
  // The draw holds until the test ends it, and then leaves the picture where tools/logo.mjs writes it.
  on('process.run', async (_: unknown, e: { argv: readonly string[] }) => {
    if (e.argv[1] === '/plugin/todos/tools/logo.mjs') {
      await ended
      world?.files.set(LOGO, LOGO_PNG)
    }
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const begun = await begin($, on, { [TODOS]: todos() }, ['process.run'])
  world = begun.world
  expect(await begun.ui.find({ key: 'logo' })).toBeUndefined()
  // The draw ends outside any act of the test, so the test lets the work under way run before it looks.
  end()
  await begun.clock.settle()
  expect((await begun.ui.find({ key: 'logo' }))?.type).toBe('Image')
  await begun.ui.unmount()
})

test('a delegated row whose job in another session wrote its transcript in the last hour counts as seen', async ($, on) => {
  const JOB = '/tmp/test-runs/projects/-home-dev-src/j1.jsonl'
  // The pane reads the time the test holds in now, so each wait passes in one step instead of hundreds of ticks.
  let now = NOW
  let mtimeMs = NOW
  on('clock.now', () => ({ value: now }))
  on('fs.stat', (_: unknown, e: { path: string }) => (e.path === JOB ? { value: { kind: 'file', size: 1, mtimeMs, isLink: false } } : { deny: `ENOENT: ${e.path}` }))
  const { clock, ui } = await begin($, on, { [TODOS]: todos({ a: { delegated: true, run: JOB } }) }, ['fs.stat', 'clock.now'])
  const hints = async () => (await ui.findAll({ type: 'Text', text: /^ · no agent seen here$/ })).length
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(await hints()).toBe(0)

  // The job keeps writing, so fifty minutes later the row still counts as seen.
  now += 50 * 60 * 1000
  mtimeMs = NOW + 50 * 60 * 1000
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(await hints()).toBe(0)

  // Half an hour on one test run writes nothing, and the row still counts as seen.
  now += 30 * 60 * 1000
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(await hints()).toBe(0)

  // The job stopped writing over an hour ago, so the hint is back.
  now += 31 * 60 * 1000
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(await hints()).toBe(1)
  await ui.unmount()
})

test('a delegated row whose workflow run still goes on counts as seen until the run writes its output', async ($, on) => {
  const RUN = '/tmp/test-runs/tasks/w1.output'
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos({ a: { delegated: true, run: RUN } }), [RUN]: '' })
  const hints = async () => (await ui.findAll({ type: 'Text', text: /^ · no agent seen here$/ })).length
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(await hints()).toBe(0)

  // The run ended: its output is written, and no listed agent names the task.
  world.files.set(RUN, '{"summary": "done"}')
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(await hints()).toBe(1)
  await ui.unmount()
})

test('a delegated row whose workflow run was stopped drops the flag and the run, says so once, and starts nothing by itself', async ($, on) => {
  const RUN = '/tmp/test-runs/-home-dev-src/s1/tasks/w1.output'
  const RECORDS = '/home/dev/.claude/projects/-home-dev-src/s1/workflows'
  const NOTE = { id: 'note', kind: 'claude', label: 'Draft a note for the reviewer', why: 'The reviewer asked why the field moved.', done: null }
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos({ a: { ...withReview('9000002'), delegated: true, run: RUN } }),
    [reviewPath('9000002')]: reviewOf('9000002', [NOTE]),
    [RUN]: '',
  })
  // No record yet: the run goes on.
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items[0].delegated).toBe(true)

  // The session stopped the run: its record says so, and the output file stays empty.
  world.folders.set(RECORDS, [
    { name: 'wf_2.json', kind: 'file', mtimeMs: 0 },
    { name: 'wf_1.json', kind: 'file', mtimeMs: 0 },
  ])
  world.files.set(`${RECORDS}/wf_2.json`, JSON.stringify({ taskId: 'w2', status: 'completed' }))
  world.files.set(`${RECORDS}/wf_1.json`, JSON.stringify({ taskId: 'w1', status: 'killed' }))
  await clock.advance(TICK)
  const row = fileOf(world, TODOS).items[0]
  expect([row.delegated, row.run, row.started?.key]).toEqual([false, undefined, `${NOTES}/task-9000002/review.json claude:note`])
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(world.notices.map((one: { text: string }) => one.text)).toEqual(['9000002 (Close two merged PRs): its run was stopped, so no agent works on it now'])
  expect(world.prompts).toEqual([])
  expect(await shows(ui, '^ · in progress, agent on it$')).toBe(false)
  await ui.unmount()
})

// The settings may name extra folders to read workflow records from.
test('a stopped run recorded in an extra folder of the settings drops the flag too', async ($, on) => {
  const RUN = '/tmp/test-runs/-home-dev-src/s1/tasks/w1.output'
  const RECORDS = '/data/other/projects/-home-dev-src/s1/workflows'
  const { world, clock, ui } = await begin($, on, { [TODOS]: todos({ a: { delegated: true, run: RUN } }), [RUN]: '', [SETTINGS]: { transcriptDirs: ['/data/other/projects'] } })
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items[0].delegated).toBe(true)

  world.folders.set(RECORDS, [{ name: 'wf_1.json', kind: 'file', mtimeMs: 0 }])
  world.files.set(`${RECORDS}/wf_1.json`, JSON.stringify({ taskId: 'w1', status: 'killed' }))
  await clock.advance(TICK)
  const row = fileOf(world, TODOS).items[0]
  expect([row.delegated, row.run]).toEqual([false, undefined])
  await ui.unmount()
})

test('a row that turns red, or whose agent finished, notifies the owner once, and never on the first load', async ($, on) => {
  // Where no notification can be shown the line comes as a toast.
  let canNotify = true
  const notices: { text: string; title?: string }[] = []
  on('ui.notify', (_: unknown, e: { text: string; title?: string }) => {
    if (!canNotify) {
      return { value: { isSent: false, reason: 'no-channel' } }
    }
    notices.push({ text: e.text, title: e.title })
    return { value: { isSent: true, channel: 'terminal' } }
  })
  const { world, clock, ui } = await begin(
    $,
    on,
    {
      [TODOS]: todos({ a: { ...withReview('9000002'), delegated: true }, b: { delegated: true }, c: { decisions: 1 } }),
      [reviewPath('9000002')]: reviewOf('9000002', [SENDS], [DECISION]),
    },
    ['ui.notify'],
  )
  await clock.advance(TICK)
  expect(notices).toEqual([])

  // The agents end: one row has an open decision, the other only lost its flag.
  rewrite(world, TODOS, todos({ a: withReview('9000002'), c: { decisions: 1 } }))
  await clock.advance(TICK)
  expect(notices).toEqual([
    { text: '9000002 (Close two merged PRs) needs your decision', title: 'Todos' },
    { text: '9000005 (Sample report): the agent finished', title: 'Todos' },
  ])
  expect(world.toasts).toEqual([])
  await clock.advance(TICK)
  expect(notices).toHaveLength(2)

  canNotify = false
  rewrite(world, TODOS, todos({ a: withReview('9000002'), b: { decisions: 2 }, c: { decisions: 1 } }))
  await clock.advance(TICK)
  expect(world.toasts).toEqual(['9000005 (Sample report) needs your decision'])

  // A session with the pane closed stays quiet, since each session runs the same tick.
  await $.command.run(TOGGLE)
  rewrite(world, TODOS, todos({ a: withReview('9000002'), b: { decisions: 2 }, c: {} }))
  await clock.advance(TICK)
  rewrite(world, TODOS, todos({ a: withReview('9000002'), b: { decisions: 2 }, c: { decisions: 4 } }))
  await clock.advance(TICK)
  expect(world.toasts).toHaveLength(1)
  await ui.unmount()
})

test('the hand-over asks for the task number in each agent description, and /todos names m and opens the list at 64 columns', async ($, on) => {
  const { world, ui } = await begin($, on, { [TODOS]: todos() })
  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-2' })
  await ui.press({ key: 'key-m1' })
  const lines = world.prompts[0]?.text.split('\n') ?? []
  expect(lines[lines.indexOf('Nothing gets sent, posted or pushed: such steps stay drafts for me.') - 1]).toBe("Put the task number in each agent's description.")

  await $.command.run(TOGGLE)
  const opened = await $.command.run(TOGGLE)
  expect(JSON.stringify(opened)).toContain('j/k move, Enter details, m review, x do(ne), u undo')
  expect(world.opens.at(-1)).toEqual({ id: 'todos', columns: 400, focus: true })
  await ui.unmount()
})

test('a row the owner once brought back is never marked done again, by this session or another', async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos({ a: { ...withReview('9000002'), kept: true } }),
    [reviewPath('9000002')]: reviewOf('9000002', [{ ...SENDS, done: DONE }]),
  })
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items[0].done).toBeUndefined()
  expect(world.writes).toEqual([])
  expect(await shows(ui, '^ · all steps done$')).toBe(true)
  await ui.unmount()
})

test('a session with the pane closed marks no row done, since the owner could not bring it back there', async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos({ a: withReview('9000002') }),
    [reviewPath('9000002')]: reviewOf('9000002', [{ ...SENDS, done: DONE }]),
  })
  await $.command.run(TOGGLE)
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items[0].done).toBeUndefined()
  expect(world.toasts).toEqual([])
  await $.command.run(TOGGLE)
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items[0].done).toBe(true)
  await ui.unmount()
})

test('a refresh that came after a row began to wait, and says the row waits for the owner, is believed over the wait step', async ($, on) => {
  const waits = { ...withReview('9000003'), waiting: true, action: 'The tests went red: look at the failure.' }
  const { world, clock, ui } = await begin($, on, {
    // This refresh is older than the upload, so its flag says nothing about the wait.
    [TODOS]: { ...todos({ c: waits }), checkedAt: '2026-11-19T10:30:00Z' },
    [reviewPath('9000003')]: reviewOf('9000003', [{ ...RUN, done: DONE }, WAIT]),
  })
  expect(await shows(ui, '^ · waits for the tests to go g…$')).toBe(true)
  expect(await shows(ui, '^ · waiting for you$')).toBe(false)

  rewrite(world, TODOS, { ...todos({ c: waits }), checkedAt: '2026-11-19T11:30:00Z' })
  await clock.advance(TICK)
  expect(await colorOf(ui, /^ · waiting for you$/)).toBe('warning')
  expect(await colorOf(ui, /^Sample allowance task$/)).toBe('warning')

  // The page of that row says the same, under what it waits for.
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-m' })
  expect(await shows(ui, '^Nothing for you now: waits for the tests to go green.$')).toBe(true)
  expect(await colorOf(ui, /^The todo list says this row now waits for you: The tests went red: look at the failure.$/)).toBe('warning')
  await ui.unmount()
})

test('a finished review on a row a refresh brought back says why it is back, and g asks Claude to plan the next step', async ($, on) => {
  const back = { ...withReview('9000003'), waiting: true, action: 'the reviewer asked for two changes.' }
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: { ...todos({ c: back }), checkedAt: '2026-11-19T11:30:00Z' },
    [reviewPath('9000003')]: reviewOf('9000003', [{ ...RUN, done: DONE }, { ...WAIT, done: DONE }]),
  })
  await clock.advance(TICK)
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-m' })
  expect(await colorOf(ui, /^Every step is done, but the todo list says this row waits for you again: the reviewer asked for two changes\.$/)).toBe('warning')
  expect(await shows(ui, '^Nothing left on this task.$')).toBe(false)
  await ui.press({ key: 'review-g' })
  expect(world.prompts.some((one: { text: string }) => one.text.includes('Start a new round') && one.text.includes('the reviewer asked for two changes.'))).toBe(true)
  await ui.unmount()
})

test('an open wait on a row a refresh brought back offers g, which hands the news and the wait to Claude, and no h that would drop the row', async ($, on) => {
  const back = { ...withReview('9000003'), waiting: true, action: 'The tests went red: look at the failure.' }
  const { world, ui } = await begin($, on, {
    [TODOS]: { ...todos({ c: back }), checkedAt: '2026-11-19T11:30:00Z' },
    [reviewPath('9000003')]: reviewOf('9000003', [{ ...RUN, done: DONE }, WAIT]),
  })
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-m' })
  expect(await ui.find({ key: 'review-h' })).toBeUndefined()
  expect((await ui.find({ key: 'review-g' }))?.props.label).toBe('ask Claude to plan the next step')
  await ui.press({ key: 'review-g' })
  const lines = world.prompts[0]?.text.split('\n') ?? []
  expect(lines[0]).toBe('From the todos pane: task 9000003 waits for the tests to go green, but the todo list says it now waits for me: The tests went red: look at the failure.')
  expect(lines[2]).toBe('The wait step "Tests on the pull request" is still open: close it with review.py done 9000003 green if what it waits for happened, else put the new steps before it.')
  await ui.unmount()
})

test('a row that only waits leaves the list at the next tick, unless a later refresh says it waits for the owner or u brought it back', async ($, on) => {
  const waits = (task: string) => reviewOf(task, [{ ...RUN, done: DONE }, WAIT])
  const { world, clock, ui } = await begin($, on, {
    // The refresh came after the upload that began each wait.
    [TODOS]: { ...todos({ a: withReview('9000002'), b: { ...withReview('9000005'), waiting: true }, c: { ...withReview('9000003'), kept: true } }), checkedAt: '2026-11-19T11:30:00Z' },
    [reviewPath('9000002')]: waits('9000002'),
    [reviewPath('9000005')]: waits('9000005'),
    [reviewPath('9000003')]: waits('9000003'),
  })
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items.map((item: any) => !!item.done)).toEqual([true, false, false])
  expect(world.toasts).toEqual(['9000002 (Close two merged PRs): nothing for you now, so it left the list. u brings it back.'])
  expect(await shows(ui, '^Close two merged PRs$')).toBe(false)
  expect(await colorOf(ui, /^Sample report$/)).toBe('warning')
  expect(await colorOf(ui, /^ · waiting for you$/)).toBe('warning')
  expect(await shows(ui, '^ · waits for the tests to go g…$')).toBe(true)

  // The rows that stay start nothing and stay at the next tick too.
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items.map((item: any) => !!item.done)).toEqual([true, false, false])
  expect([world.toasts.length, world.prompts]).toEqual([1, []])
  await ui.unmount()
})

test('a row whose steps are all done stays on the list in yellow while a later refresh says it waits for the owner', async ($, on) => {
  // The refresh closed the last step and stamped the file in the same second, and brought b back for news its steps do not hold.
  const all = (task: string) => reviewOf(task, [{ ...RUN, done: DONE }, { ...WAIT, done: { at: '2026-11-19T11:30:00Z', by: 'script' } }])
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: { ...todos({ a: withReview('9000002'), b: { ...withReview('9000005'), waiting: true } }), checkedAt: '2026-11-19T11:30:00Z' },
    [reviewPath('9000002')]: all('9000002'),
    [reviewPath('9000005')]: all('9000005'),
  })
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items.map((item: any) => !!item.done)).toEqual([true, false, false])
  expect(await colorOf(ui, /^Sample report$/)).toBe('warning')
  expect(await colorOf(ui, /^ · waiting for you$/)).toBe('warning')

  // A step done after that refresh settles the row again, since the refresh knew less than the steps.
  rewrite(world, reviewPath('9000005'), reviewOf('9000005', [{ ...RUN, done: DONE }, { ...WAIT, done: { at: '2026-11-19T11:45:00Z', by: 'owner' } }]))
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items.map((item: any) => !!item.done)).toEqual([true, true, false])
  await ui.unmount()
})

test('a step the owner does by hand keeps its row on the list in yellow, named by its tail or a short label, and nothing starts for it', async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos({ a: withReview('9000002'), b: withReview('9000005') }),
    [reviewPath('9000002')]: reviewOf('9000002', [{ ...RUN, done: DONE }, DO, WAIT]),
    [reviewPath('9000005')]: reviewOf('9000005', [{ ...DO, tail: 'set task state' }]),
  })
  await clock.advance(TICK)
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items.map((item: any) => !!item.done)).toEqual([false, false, false])
  expect([world.toasts, world.prompts]).toEqual([[], []])
  expect(await colorOf(ui, /^ · Rebuild the tests on ru…$/)).toBe('warning')
  expect(await colorOf(ui, /^Close two merged PRs$/)).toBe('warning')
  expect(await colorOf(ui, /^ · set task state$/)).toBe('warning')
  expect(await shows(ui, '^3 to do · 2 waiting for you · checked 19 Nov 2026$')).toBe(true)
  await ui.unmount()
})

test('a review with a step of a kind the pane does not know names no step on the row and never settles it', async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos({ a: { ...withReview('9000002'), waiting: true } }),
    [reviewPath('9000002')]: reviewOf('9000002', [{ ...SENDS, done: DONE }, { ...WAIT, kind: 'waiting' }]),
  })
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items[0].done).toBeUndefined()
  expect(await colorOf(ui, /^ · waiting for you$/)).toBe('warning')
  await ui.unmount()
})

test('the refresh is told to close a wait step that happened, and to keep run lines out of an action', async ($, on) => {
  const { world, ui } = await begin($, on, { [TODOS]: todos() })
  await ui.press({ key: 'key-r' })
  const lines = world.prompts[0]?.text.split('\n') ?? []
  expect(lines).toContain('When what the review of a row waits for has happened (the tests are green, the pull request is merged, the reviewer answered), close that step with python3 ~/.local/share/todos-pane/kit/tools/review/review.py done <task> <id of the wait step>.')
  expect(lines).toContain('An action says the step in words and never holds a line to run.')
  await ui.unmount()
})

test('a session whose pane waits undrawn marks no row done and stays quiet, since the owner does not see it there', async ($, on) => {
  on('ui.panes', () => ({ value: [{ id: 'todos', title: 'Todos', isShown: false, isFocused: false, isPlaced: false }] }))
  const { world, clock, ui } = await begin(
    $,
    on,
    {
      [TODOS]: todos({ a: withReview('9000002'), b: { delegated: true } }),
      [reviewPath('9000002')]: reviewOf('9000002', [{ ...SENDS, done: DONE }]),
    },
    ['ui.panes'],
  )
  await clock.advance(TICK)
  rewrite(world, TODOS, todos({ a: withReview('9000002'), b: { decisions: 2 } }))
  await clock.advance(TICK)
  expect(fileOf(world, TODOS).items[0].done).toBeUndefined()
  expect(world.toasts).toEqual([])
  expect(world.notices).toEqual([])
  await ui.unmount()
})

test('the effort column shows every effort in one short form', async ($, on) => {
  const { ui } = await begin($, on, { [TODOS]: todos({ a: { effort: '1 day' }, b: { effort: '3 days' }, c: { effort: '1 - 2 hours' } }) })
  expect(await shows(ui, '^1d$')).toBe(true)
  expect(await shows(ui, '^3d$')).toBe(true)
  expect(await shows(ui, '^1-2h$')).toBe(true)
  expect(await shows(ui, '^1 day$')).toBe(false)
  await ui.unmount()
})

test('a push that review.py refuses is yellow "push blocked" and starts no Claude by itself, and its answer is asked once per ten minutes', async ($, on) => {
  const { world, clock, ui } = await begin($, on, {
    [TODOS]: todos({ a: { ...withReview('9000002'), ready: true } }),
    ...SCRIPTS,
    [reviewPath('9000002')]: reviewOf('9000002', [RUN, WAIT]),
  })
  // review.py says ready, so the row is green and the gate was asked once, with the check script.
  expect(await colorOf(ui, /^ · run push$/)).toBe('success')
  expect(world.gates).toEqual([['python3', '-I', '-B', '/home/dev/.local/share/todos-pane/kit/tools/review/review.py', 'ready', '9000002', 'push', '--check']])
  // Its answer is kept, so the next ticks ask again only after ten minutes.
  world.gate = 'STOP: master changed l10n_be_hr_payroll since the tests ran'
  await clock.advance(TICK)
  expect(world.gates).toHaveLength(1)
  expect(await colorOf(ui, /^ · run push$/)).toBe('success')
  await clock.advance(600000)
  expect(await colorOf(ui, /^ · push blocked$/)).toBe('warning')
  expect(await shows(ui, '^ · run push$')).toBe(false)
  expect(await shows(ui, 'ready to push')).toBe(false)
  // A push blocked by review.py waits for the owner's g: no prompt goes to Claude by itself.
  await clock.advance(TICK)
  expect(world.prompts).toEqual([])
  // A new practice run changes the review file, so the gate is asked again at once.
  world.gate = ''
  rewrite(world, reviewPath('9000002'), { ...reviewOf('9000002', [RUN, WAIT]), updated: '2026-11-19T11:30:00Z' })
  await clock.advance(TICK)
  expect(await colorOf(ui, /^ · run push$/)).toBe('success')
  await ui.unmount()
})
