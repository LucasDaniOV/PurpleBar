import { expect, mock, test } from 'claude-code/testing'

const FILE = {
  checked: '18 Nov 2026',
  items: [
    { id: 'a', rank: 1, effort: '1 min', tasks: ['9000002'], name: 'Close two merged PRs', prs: ['ent#900001'], action: 'Close both PRs.' },
    { id: 'b', rank: 2, effort: '1 h', tasks: ['9000005'], name: 'Sample report', prs: [], action: 'Pick one of two options.' },
    { id: 'c', rank: 3, effort: '1 day', tasks: ['9000003'], name: 'Sample allowance task', prs: [], action: 'Answer the threads.' },
  ],
}

// The settings file, read at each session start, holds every setting beyond the three of /config.
const SETTINGS = '/home/dev/.config/todos-pane/settings.json'

// j walks to the last page, Next step, since g no longer jumps there from other pages.
const toNextStep = async (ui: any) => {
  for (let at = 0; at < 20; at++) {
    const dots = await ui.find({ type: 'Text', text: /^[○●]+$/ })
    if (dots?.text?.endsWith('●')) {
      return
    }
    await ui.press({ key: 'review-n' })
  }
}

const PANE = {
  plugin: 'todos',
  component: 'Pane',
  requestId: 'todos',
  props: { title: 'Todos', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const CANDS = {
  checked: '18 Nov 2026 14:00',
  checkedAt: '2026-11-18T14:00:00Z',
  items: [
    { id: '9000006', name: 'Sample matrix', priority: 'Urgent', rank: 3, created: '2026-11-17', tags: ['Contoso'], difficulty: null, estimatedAt: null },
    { id: '9000004', name: 'Sample umbrella task', priority: 'Medium', rank: 1, created: '2026-10-30', tags: [], difficulty: 'M', estimate: 'Groups smaller tasks.', estimatedAt: '2026-11-03T13:00:00Z' },
  ],
}

// Three tasks need an estimate: e skips the estimated, the removed and the one asked half an hour ago, and asks again for the one asked two hours ago.
const MORE = {
  ...CANDS,
  items: [
    ...CANDS.items,
    { id: '9000009', name: 'Overtime rate fix', priority: 'High', rank: 2, created: '2026-11-16', tags: [] },
    { id: '9000010', name: 'Old removed ask', priority: 'Medium', rank: 1, created: '2026-11-10', tags: [], removed: true },
    { id: '9000011', name: 'Already asked', priority: 'Medium', rank: 1, created: '2026-11-09', tags: [], estimating: '2026-11-18T14:30:00.000Z' },
    { id: '9000012', name: 'Stale ask', priority: 'Medium', rank: 1, created: '2026-11-08', tags: [], estimating: '2026-11-18T13:00:00.000Z' },
  ],
}

// One task for each value of the agent ready column.
const READY = {
  checked: '18 Nov 2026 14:00',
  items: [
    { id: '9000006', name: 'Sample matrix', priority: 'Urgent', rank: 3, created: '2026-11-17', tags: [], difficulty: 'L', estimatedAt: '2026-11-18T15:00:00Z', readiness: 'ready' },
    { id: '9000004', name: 'Sample umbrella task', priority: 'Medium', rank: 1, created: '2026-10-30', tags: [], difficulty: 'M', estimatedAt: '2026-11-03T13:00:00Z', readiness: 'needs-clarification' },
    { id: '9000009', name: 'Overtime rate fix', priority: 'High', rank: 2, created: '2026-11-16', tags: [], difficulty: 'XL', estimatedAt: '2026-11-17T09:00:00Z', readiness: 'human-first' },
    { id: '9000010', name: 'Fresh task', priority: 'Medium', rank: 1, created: '2026-11-18', tags: [], difficulty: null, estimatedAt: null, readiness: null },
  ],
}

type Saved = { id: string; done?: boolean; removed?: boolean; delegated?: boolean; estimating?: string; decisions?: number }

// The fake disk keeps the last write of each file, as the real files do.
let disk = ''
let candDisk = ''
let candFiles: string[] = []
let runs: string[][] = []
let toasts: string[] = []
let paneIsOpen = false
// Every other file by its path: a review, its drafts and its frames, a picture as its base64.
let others = new Map<string, string>()
let opened: string[] = []
let blits: string[] = []
let isRefusingBlits = false
// The error output of a refresh script that fails, empty while it succeeds.
let runError = ''

// A test that plays frames brings its own clock, so the stubbed one stays out.
const start = async ($: any, on: any, possible: object = { items: [] }, { more = {}, clock = true }: { more?: Record<string, string>; clock?: boolean } = {}) => {
  const files: string[] = []
  disk = JSON.stringify(FILE)
  candDisk = JSON.stringify(possible)
  candFiles = []
  runs = []
  toasts = []
  paneIsOpen = false
  others = new Map(Object.entries(more))
  opened = []
  blits = []
  isRefusingBlits = false
  runError = ''
  on('ui.toast', (_: unknown, e: { text: string }) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  // The refresh script writes a new stamp, as the real one does after a query.
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    runs.push([...e.argv])
    if (runError) {
      return { value: { exitCode: 1, stdout: '', stderr: runError } }
    }
    candDisk = JSON.stringify({ ...JSON.parse(candDisk), checked: '18 Nov 2026 16:30', checkedAt: '2026-11-18T15:30:00Z' })
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('command.register', () => ({ value: { command: 'todos' } }))
  on('agent.register', () => ({ value: { agent: 'todos:review' } }))
  on('ui.open', (_: unknown, e: { id: string }) => {
    opened.push(e.id)
    paneIsOpen = paneIsOpen || e.id === 'todos'
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_: unknown, e: { id: string }) => {
    paneIsOpen = paneIsOpen && e.id !== 'todos'
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: paneIsOpen ? [{ id: 'todos' }] : [] }))
  on('ui.focus', () => ({}))
  on('ui.scroll', () => ({}))
  on('ui.blit', (_: unknown, e: { source: { png: string } }) => {
    if (isRefusingBlits) {
      return { value: { deny: 'The terminal draws the alt here.' } }
    }
    blits.push(e.source.png)
    return { value: {} }
  })
  if (clock) {
    on('clock.every', () => ({ value: () => {} }))
    on('clock.now', () => ({ value: Date.UTC(2026, 10, 18, 15, 0, 0) }))
  }
  on('fs.read', (_: unknown, e: { path: string; as: string }) => {
    if (e.path.endsWith('candidates.json')) {
      return { value: candDisk }
    }
    if (e.path.endsWith('todos.json')) {
      return { value: disk }
    }
    const text = others.get(e.path)
    return text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: e.as === 'bytes' ? { base64: text } : text }
  })
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: others.has(e.path) }))
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    if (e.path.endsWith('candidates.json')) {
      candDisk = e.text
      candFiles.push(e.text)
    } else if (e.path.endsWith('todos.json')) {
      disk = e.text
      files.push(e.text)
    } else {
      others.set(e.path, e.text)
    }
    return { value: undefined }
  })
  // The pane reads the home folder once per session start, and every path of these tests sits under it.
  on('env.get', (_: unknown, e: { name: string }) => ({ value: e.name === 'HOME' ? '/home/dev' : undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  return files
}

const shows = async (ui: any, name: string) => (await ui.find({ type: 'Text', text: new RegExp(name) })) !== undefined

// The review pane draws free text, such as a decision's context, a reply or Claude's answer, as markdown.
const showsMd = async (ui: any, name: string) => (await ui.find({ type: 'Markdown', text: new RegExp(name) })) !== undefined

const saved = (files: string[], id: string) => (JSON.parse(files.at(-1) ?? '{"items": []}').items as Saved[]).find(item => item.id === id)

// The widths a possible task's row gives its task, size and agent ready columns.
const widths = (row: any) => (row.children[0].children as any[]).filter(child => child.type === 'Box' && child.props.width !== undefined).map(child => child.props.width)

test('in the list every digit or letter no button takes is held by a button that does nothing', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ key: 'swallow-q' }))?.props.hotkey).toBe('q')
  await ui.press({ key: 'swallow-q' })
  await ui.press({ key: 'key-x' })
  expect(await ui.find({ key: 'key-1' })).toBeDefined()
  await ui.press({ key: 'key-1' })
  expect(saved(files, 'a')?.done).toBe(true)
  expect(prompts).toEqual([])
  await ui.unmount()
})

test('keyboard only: j moves, x then 1 marks done, u undoes in order', async ($, on) => {
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await shows(ui, '3 to do')).toBe(true)
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-1' })
  expect(await shows(ui, 'Sample report')).toBe(false)
  expect(await shows(ui, 'Close two merged PRs')).toBe(true)

  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-1' })
  expect(await shows(ui, 'Sample allowance task')).toBe(false)
  expect(await shows(ui, '1 to do')).toBe(true)
  expect(saved(files, 'b')?.done).toBe(true)
  expect(saved(files, 'c')?.done).toBe(true)

  await ui.press({ key: 'key-u' })
  expect(await shows(ui, 'Sample allowance task')).toBe(true)
  await ui.press({ key: 'key-u' })
  expect(await shows(ui, 'Sample report')).toBe(true)
  expect(await shows(ui, '3 to do')).toBe(true)
  await ui.unmount()
})

test('Enter on a row shows its details and never marks it done', async ($, on) => {
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await shows(ui, 'Close both PRs')).toBe(false)
  await ui.press({ key: 'a' })
  expect(await shows(ui, 'Close both PRs')).toBe(true)
  expect(await shows(ui, '3 to do')).toBe(true)
  expect(files).toHaveLength(0)

  await ui.press({ key: 'a' })
  expect(await shows(ui, 'Close both PRs')).toBe(false)
  await ui.unmount()
})

test('a second x closes the choices without touching the file', async ($, on) => {
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ key: 'key-1' })).toBeUndefined()
  await ui.press({ key: 'key-x' })
  expect(await ui.find({ key: 'key-1' })).toBeDefined()
  await ui.press({ key: 'key-x' })
  expect(await ui.find({ key: 'key-1' })).toBeUndefined()
  expect(await shows(ui, '3 to do')).toBe(true)
  expect(files).toHaveLength(0)
  await ui.unmount()
})

test('x then 3 removes a row, and u brings it back', async ($, on) => {
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-3' })
  expect(await shows(ui, 'Close two merged PRs')).toBe(false)
  expect(await shows(ui, '2 to do')).toBe(true)
  expect(await shows(ui, '1 removed')).toBe(true)
  expect(saved(files, 'a')?.removed).toBe(true)
  expect(saved(files, 'a')?.done).toBeUndefined()

  await ui.press({ key: 'key-u' })
  expect(await shows(ui, 'Close two merged PRs')).toBe(true)
  expect(await shows(ui, '3 to do')).toBe(true)
  expect(saved(files, 'a')?.removed).toBe(false)
  await ui.unmount()
})

test('x then 2 asks for the models, and x cancels without touching the file', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-2' })
  expect(await ui.find({ key: 'key-1' })).toBeUndefined()
  for (const [key, label] of [['key-m1', 'Opus only'], ['key-m2', 'Opus lead, mixed helpers'], ['key-m3', 'Sonnet only']]) {
    expect((await ui.find({ key }))?.props.label).toBe(label)
  }
  expect(await ui.find({ key: 'key-m4' })).toBeUndefined()
  expect(prompts).toHaveLength(0)
  expect(files).toHaveLength(0)
  expect(await shows(ui, 'agent on it')).toBe(false)

  await ui.press({ key: 'key-x' })
  expect(await ui.find({ key: 'key-m1' })).toBeUndefined()
  expect(await ui.find({ key: 'key-1' })).toBeUndefined()
  expect(prompts).toHaveLength(0)
  expect(files).toHaveLength(0)
  await ui.unmount()
})

// A mix of the setting is label | line, or label | line | note, and the note follows the line in the brief.
const MIXES = ['Small | small: the lead and every helper run on Sonnet.', 'Big mix | big: the lead on the big model, helpers mixed. | Needs the big model: ask before you start.']

test('each model choice names its models in the hand-over', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  await start($, on, { items: [] }, { more: { [SETTINGS]: JSON.stringify({ mixes: MIXES }) } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  for (const key of ['key-m1', 'key-m2']) {
    await ui.press({ key: 'key-j' })
    await ui.press({ key: 'key-x' })
    await ui.press({ key: 'key-2' })
    await ui.press({ key })
  }
  expect(await ui.find({ key: 'key-m3' })).toBeUndefined()
  expect(prompts).toHaveLength(2)
  expect(prompts[0]).toContain('do todo 9000005 (Sample report) yourself')
  expect(prompts[0]).toContain('Models: small: the lead and every helper run on Sonnet.\nItem b: Sample report.')
  expect(prompts[0]).not.toContain('Needs the big model')
  expect(prompts[1]).toContain('do todo 9000003 (Sample allowance task) yourself')
  expect(prompts[1]).toContain('Models: big: the lead on the big model, helpers mixed.\nNeeds the big model: ask before you start.\nItem c: Sample allowance task.')
  for (const prompt of prompts) {
    const lines = prompt.split('\n')
    expect(lines).toContain("How: run the todos:handover workflow with the args the todos:pane skill lists; without the Workflow tool, run its phases as plain background agents, as the skill's fallback says.")
    expect(lines.at(-1)).toBe('Follow the todos:pane skill.')
  }
  await ui.unmount()
})

test('with the skillLine and handoverWorkflow settings off the hand-over names neither the workflow nor the skill', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  await start($, on, { items: [] }, { more: { [SETTINGS]: JSON.stringify({ skillLine: false, handoverWorkflow: false }) } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-2' })
  await ui.press({ key: 'key-m1' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('do todo 9000002 (Close two merged PRs) yourself in a background subagent')
  expect(prompts[0]).not.toContain('todos:handover')
  expect(prompts[0]).not.toContain('todos:pane')
  expect(prompts[0]?.split('\n').at(-1)).toMatch(/^When it ends, drop delegated on this item/)
  await ui.unmount()
})

test('x, 2, then a model hands the row to Claude and keeps it listed', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-2' })
  await ui.press({ key: 'key-m1' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('do todo 9000002 (Close two merged PRs) yourself in a background subagent')
  expect(prompts[0]).toContain('Models: Opus only: the lead agent and every helper agent run on Opus.')
  expect(await ui.find({ key: 'key-m1' })).toBeUndefined()
  expect(prompts[0]).toContain('Item a: Close two merged PRs.')
  expect(prompts[0]).toContain('Action: Close both PRs.')
  expect(saved(files, 'a')?.delegated).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^ · in progress, agent on it$/ }))?.props.color).toBe('merged')
  expect((await ui.find({ type: 'Text', text: /^Close two merged PRs$/ }))?.props.color).toBe('merged')
  expect((await ui.find({ type: 'Text', text: /^9000002$/ }))?.props.color).toBe('merged')
  expect((await ui.find({ type: 'Text', text: /^1m$/ }))?.props.color).toBe('merged')
  expect((await ui.find({ type: 'Text', text: /^9000005$/ }))?.props.color).toBeUndefined()
  expect(await shows(ui, '1 in progress with an agent')).toBe(true)
  expect(await shows(ui, '3 to do')).toBe(true)
  await ui.unmount()
})

test('x then 4 asks Claude about the row and changes nothing', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-4' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('wtf is todo 9000002 (Close two merged PRs)? TLDR')
  expect(prompts[0]).toContain('Action: Close both PRs.')
  expect(files).toHaveLength(0)
  expect(await ui.find({ key: 'key-4' })).toBeUndefined()
  expect(await shows(ui, 'agent on it')).toBe(false)
  expect(await shows(ui, '3 to do')).toBe(true)
  await ui.unmount()
})

test('x then 5 sends my own message about the row to Claude', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ key: 'message' })).toBeUndefined()
  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-5' })
  expect(await ui.find({ key: 'message' })).toBeDefined()
  await ui.input({ key: 'message', text: 'is this still blocked?' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('About todo 9000002 (Close two merged PRs), from the todos pane: is this still blocked?')
  expect(prompts[0]).toContain('Action: Close both PRs.')
  expect(await ui.find({ key: 'message' })).toBeUndefined()
  expect(files).toHaveLength(0)
  await ui.unmount()
})

test('each row starts with its task number', async ($, on) => {
  await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /^9000002$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ 9000002$/ })).toBeUndefined()
  expect(await ui.findAll({ type: 'Text', text: /^│$/ })).toHaveLength(6)
  expect(await ui.find({ type: 'Text', text: /^─{10}┬─{4}┬─{44}$/ })).toBeDefined()
  expect(await ui.findAll({ type: 'Text', text: /^─{10}┼─{4}┼─{44}$/ })).toHaveLength(2)
  expect(await ui.find({ type: 'Text', text: /^─{10}┴─{4}┴─{44}$/ })).toBeDefined()
  await ui.unmount()
})

test('closing the pane empties the undo list', async ($, on) => {
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-1' })
  expect(saved(files, 'a')?.done).toBe(true)
  expect(paneIsOpen).toBe(true)
  const run: any = { command: 'todos', args: '', origin: { kind: 'user' }, presentation: {} }
  await $.command.run(run)
  expect(paneIsOpen).toBe(false)
  await $.command.run(run)
  await ui.press({ key: 'key-u' })
  expect(await shows(ui, 'Close two merged PRs')).toBe(false)
  expect(saved(files, 'a')?.done).toBe(true)
  await ui.unmount()
})

test('r asks Claude to refresh and says so until the file carries a new stamp', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await shows(ui, 'refreshing')).toBe(false)
  await ui.press({ key: 'key-r' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('refresh the todo list')
  expect(prompts[0]).toContain('todos_refresh.py')
  expect(await shows(ui, 'refreshing')).toBe(true)

  disk = JSON.stringify({ ...FILE, checked: '18 Nov 2026 11:30', checkedAt: '2026-11-18T10:30:00Z' })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(await shows(ui, 'refreshing')).toBe(false)
  expect(await shows(ui, 'checked 18 Nov 2026 11:30')).toBe(true)
  await ui.unmount()
})

test('a refresh the chat refuses does not stay pending', async ($, on) => {
  on('prompt.submit', () => ({ drop: 'A Stop stands.' }))
  await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-r' })
  expect(await shows(ui, 'refreshing')).toBe(false)
  await ui.unmount()
})

test('a flag keeps what Claude wrote to the file since the last poll', async ($, on) => {
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  disk = JSON.stringify({ ...FILE, items: FILE.items.map(item => (item.id === 'a' ? { ...item, done: true } : item)) })
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-1' })
  expect(saved(files, 'b')?.done).toBe(true)
  expect(saved(files, 'a')?.done).toBe(true)
  await ui.unmount()
})

test('a hand-over the chat refuses clears the flag again', async ($, on) => {
  on('prompt.submit', () => ({ drop: 'A Stop stands.' }))
  const files = await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-2' })
  await ui.press({ key: 'key-m2' })
  expect(saved(files, 'a')?.delegated).toBe(false)
  expect(await shows(ui, 'agent on it')).toBe(false)
  await ui.unmount()
})

test('possible tasks show under the todos with their difficulty', async ($, on) => {
  await start($, on, CANDS)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await shows(ui, '3 to do')).toBe(true)
  expect(await shows(ui, '2 possibly to do')).toBe(true)
  expect(await ui.find({ type: 'Text', text: /^9000006$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\?$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^M$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Sample matrix$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ urgent$/ })).toBeDefined()
  await ui.unmount()
})

test('no possible task says so, and r runs the script that looks for them', { options: { project: 123 } }, async ($, on) => {
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  await start($, on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await shows(ui, '0 possibly to do')).toBe(true)
  expect(await shows(ui, 'r looks for approved RD Spec tasks without an assignee')).toBe(true)
  await ui.press({ key: 'key-r' })
  expect(runs).toHaveLength(1)
  expect(runs[0]).toEqual(['python3', '-I', '-B', '/home/dev/.local/share/todos-pane/kit/tools/candidates_refresh.py'])
  expect(await shows(ui, 'checked 18 Nov 2026 16:30')).toBe(true)
  expect(await shows(ui, 'No approved RD Spec task without an assignee')).toBe(true)
  await ui.unmount()
})

test('a failed look for possible tasks toasts the cause at the end of the odoo.com traceback', async ($, on) => {
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  await start($, on)
  runError = `Traceback (most recent call last):\nxmlrpc.client.Fault: <Fault 1: 'Traceback (most recent call last):\\n  File "demo.py", line 1, in run\\nValueError: demo failure\\n'>\n`
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-r' })
  expect(toasts).toContain('Possible tasks not refreshed: ValueError: demo failure')
  await ui.unmount()
})

test('j walks from the last todo into the possible tasks, where x offers only an estimate or a removal', async ($, on) => {
  await start($, on, CANDS)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  for (const _ of [1, 2, 3]) {
    await ui.press({ key: 'key-j' })
  }
  await ui.press({ key: 'key-x' })
  expect(await ui.find({ key: 'key-1' })).toBeUndefined()
  const choices = (await ui.findAll({ type: 'Button' })).filter(button => /^key-c\d$/.test(button.key ?? ''))
  expect(choices.map(button => [button.key, button.props.hotkey, button.props.label])).toEqual([
    ['key-c1', '1', 'estimate difficulty'],
    ['key-c2', '2', 'not interested, remove'],
  ])
  expect(await ui.find({ type: 'Button', text: /wtf|message Claude/ })).toBeUndefined()
  expect(await shows(ui, '^x: cancel$')).toBe(true)
  await ui.press({ key: 'key-x' })
  expect(await ui.find({ key: 'key-c1' })).toBeUndefined()
  expect(candFiles).toHaveLength(0)
  await ui.unmount()
})

test('x then 1 on a possible task asks Claude for an estimate and marks the row', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const files = await start($, on, CANDS)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  for (const _ of [1, 2, 3]) {
    await ui.press({ key: 'key-j' })
  }
  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-c1' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('estimate possible task 9000006 (Sample matrix) with the todos:estimate-task skill')
  expect(prompts[0]).toContain('candidates_refresh.py --local')
  expect(prompts[0]).toContain('Link: https://www.odoo.com/odoo/project.task/9000006')
  expect(prompts[0]).toContain('answer here in 2 or 3 lines: the difficulty and why, whether an agent can do it, and any open question for the PO.')
  expect(saved(candFiles, '9000006')?.estimating).toBe('2026-11-18T15:00:00.000Z')
  expect(files).toHaveLength(0)
  expect((await ui.find({ type: 'Text', text: /^ · estimating…$/ }))?.props.color).toBe('merged')
  expect((await ui.find({ type: 'Text', text: /^9000006$/ }))?.props.color).toBe('merged')
  expect(await shows(ui, '1 being estimated')).toBe(true)
  await ui.unmount()
})

test('an estimate the chat refuses clears the mark again', async ($, on) => {
  on('prompt.submit', () => ({ drop: 'A Stop stands.' }))
  await start($, on, CANDS)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  for (const _ of [1, 2, 3]) {
    await ui.press({ key: 'key-j' })
  }
  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-c1' })
  expect(saved(candFiles, '9000006')?.estimating).toBeUndefined()
  expect(await shows(ui, 'estimating')).toBe(false)
  await ui.unmount()
})

test('x then 2 on a possible task removes it for good, counts it in the header, and u brings it back', async ($, on) => {
  // The file still remembers a task removed before it left the list.
  const files = await start($, on, { ...CANDS, removedIds: ['9000001'] })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await shows(ui, 'removed')).toBe(false)
  for (const _ of [1, 2, 3, 4]) {
    await ui.press({ key: 'key-j' })
  }
  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-c2' })
  expect(saved(candFiles, '9000004')?.removed).toBe(true)
  expect(JSON.parse(candDisk).removedIds).toEqual(['9000001', '9000004'])
  expect(await shows(ui, 'Sample umbrella task')).toBe(false)
  expect(await shows(ui, '^1 possibly to do · 1 removed · checked 18 Nov 2026 14:00$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^ · 1 removed$/ }))?.props.dimColor).toBe(true)
  expect(await ui.find({ key: 'row-c:9000004' })).toBeUndefined()
  expect(files).toHaveLength(0)

  await ui.press({ key: 'key-u' })
  expect(saved(candFiles, '9000004')?.removed).toBe(false)
  expect(JSON.parse(candDisk).removedIds).toEqual(['9000001'])
  expect(await shows(ui, 'Sample umbrella task')).toBe(true)
  expect(await shows(ui, '^2 possibly to do · checked')).toBe(true)
  expect(await shows(ui, 'removed')).toBe(false)
  await ui.unmount()
})

test('a task the file keeps removed stays out after a refresh, counted in the header', async ($, on) => {
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  await start($, on, { ...CANDS, removedIds: ['9000001', '9000004'], items: CANDS.items.map(cand => (cand.id === '9000004' ? { ...cand, removed: true } : cand)) })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await shows(ui, '^1 possibly to do · 1 removed')).toBe(true)
  await ui.press({ key: 'key-r' })
  expect(runs).toHaveLength(1)
  expect(await shows(ui, '^1 possibly to do · 1 removed · checked 18 Nov 2026 16:30$')).toBe(true)
  expect(await shows(ui, 'Sample umbrella task')).toBe(false)
  await ui.unmount()
})

test('e estimates the possible tasks without an estimate in one prompt', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const files = await start($, on, CANDS)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect((await ui.find({ key: 'key-e' }))?.props.label).toBe('estimate all')
  await ui.press({ key: 'key-e' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]?.split('\n')).toEqual([
    'From the todos pane: estimate this possible task with the todos:estimate-task skill, one quick inline pass each: minutes per task, no workflow, no extra agents.',
    'Task 9000006: Sample matrix.',
    'Priority Urgent, created 2026-11-17, tags Contoso.',
    'Not estimated yet.',
    'Link: https://www.odoo.com/odoo/project.task/9000006',
    'Then run python3 ~/.local/share/todos-pane/kit/tools/candidates_refresh.py --local so the pane shows the difficulties, and answer here with one line per task: the difficulty and why, whether an agent can do it, and any open question for the PO.',
    'Follow the todos:pane skill.',
  ])
  expect(candFiles).toHaveLength(1)
  expect(saved(candFiles, '9000006')?.estimating).toBe('2026-11-18T15:00:00.000Z')
  expect(saved(candFiles, '9000004')?.estimating).toBeUndefined()
  expect(files).toHaveLength(0)
  expect((await ui.find({ type: 'Text', text: /^Sample matrix$/ }))?.props.color).toBe('merged')
  expect((await ui.find({ type: 'Text', text: /^Sample umbrella task$/ }))?.props.color).toBeUndefined()
  expect(await shows(ui, '1 being estimated')).toBe(true)
  await ui.unmount()
})

test('a name of the settings takes the place of the kit name in a prompt, word for word', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const names = { 'todos:estimate-task': 'my-estimates', 'tools/candidates_refresh.py': '~/bin/candidates.py' }
  await start($, on, CANDS, { more: { [SETTINGS]: JSON.stringify({ names, skillLine: false }) } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-e' })
  expect(prompts).toHaveLength(1)
  const lines = prompts[0]?.split('\n') ?? []
  expect(lines[0]).toBe('From the todos pane: estimate this possible task with the my-estimates skill, one quick inline pass each: minutes per task, no workflow, no extra agents.')
  expect(lines.at(-1)).toBe('Then run python3 ~/bin/candidates.py --local so the pane shows the difficulties, and answer here with one line per task: the difficulty and why, whether an agent can do it, and any open question for the PO.')
  await ui.unmount()
})

test('e skips the estimated, removed and already asked tasks, and marks the rest in one write', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  await start($, on, MORE)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await shows(ui, '1 being estimated')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Stale ask$/ }))?.props.color).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^Already asked$/ }))?.props.color).toBe('merged')
  await ui.press({ key: 'key-e' })
  expect(prompts).toHaveLength(1)
  const lines = prompts[0]?.split('\n') ?? []
  expect(lines[0]).toBe('From the todos pane: estimate these 3 possible tasks with the todos:estimate-task skill, one quick inline pass each: minutes per task, no workflow, no extra agents.')
  expect(lines).toContain('Task 9000006: Sample matrix.')
  expect(lines).toContain('Task 9000009: Overtime rate fix.')
  expect(lines).toContain('Link: https://www.odoo.com/odoo/project.task/9000009')
  expect(lines).toContain('Task 9000012: Stale ask.')
  for (const id of ['9000004', '9000010', '9000011']) {
    expect(prompts[0]).not.toContain(id)
  }
  expect(lines.at(-2)).toBe('Then run python3 ~/.local/share/todos-pane/kit/tools/candidates_refresh.py --local so the pane shows the difficulties, and answer here with one line per task: the difficulty and why, whether an agent can do it, and any open question for the PO.')
  expect(lines.at(-1)).toBe('Follow the todos:pane skill.')
  expect(candFiles).toHaveLength(1)
  expect(saved(candFiles, '9000006')?.estimating).toBe('2026-11-18T15:00:00.000Z')
  expect(saved(candFiles, '9000009')?.estimating).toBe('2026-11-18T15:00:00.000Z')
  expect(saved(candFiles, '9000011')?.estimating).toBe('2026-11-18T14:30:00.000Z')
  expect(saved(candFiles, '9000012')?.estimating).toBe('2026-11-18T15:00:00.000Z')
  expect(saved(candFiles, '9000004')?.estimating).toBeUndefined()
  expect(saved(candFiles, '9000010')?.estimating).toBeUndefined()
  expect(await shows(ui, '4 being estimated')).toBe(true)
  await ui.unmount()
})

test('e with every possible task estimated or asked says so and asks nothing', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  await start($, on, { ...CANDS, items: CANDS.items.map(cand => (cand.estimatedAt ? cand : { ...cand, estimating: '2026-11-18T14:30:00.000Z' })) })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-e' })
  expect(prompts).toHaveLength(0)
  expect(candFiles).toHaveLength(0)
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/^Every possible task has an estimate/)
  await ui.unmount()
})

test('an estimate of all the chat refuses clears the marks e set and keeps the older ask', async ($, on) => {
  on('prompt.submit', () => ({ drop: 'A Stop stands.' }))
  await start($, on, MORE)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'key-e' })
  expect(candFiles).toHaveLength(2)
  expect(saved(candFiles, '9000006')?.estimating).toBeUndefined()
  expect(saved(candFiles, '9000009')?.estimating).toBeUndefined()
  expect(saved(candFiles, '9000011')?.estimating).toBe('2026-11-18T14:30:00.000Z')
  expect(saved(candFiles, '9000012')?.estimating).toBeUndefined()
  expect(toasts).toEqual(['Not asked: A Stop stands.'])
  expect(await shows(ui, '1 being estimated')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Sample matrix$/ }))?.props.color).toBeUndefined()
  await ui.unmount()
})

test('the agent column follows the size column under a header row', async ($, on) => {
  await start($, on, READY)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  const rows = [
    ['9000006', '▸9000006│L│yes│Sample matrix urgent'],
    ['9000004', '▸9000004│M│after PO│Sample umbrella task medium'],
    ['9000009', '▸9000009│XL│no│Overtime rate fix high'],
    ['9000010', '▸9000010│?│?│Fresh task medium'],
  ]
  for (const [id, text] of rows) {
    const row = await ui.find({ key: `row-c:${id}` })
    expect(row?.text).toBe(text)
    expect(widths(row)).toEqual([7, 4, 8])
  }
  const header = (await ui.find({ type: 'Text', text: /^ {2}task/ }))?.text ?? ''
  expect(header).toBe('  task      size   agent      name')
  expect((await ui.find({ type: 'Text', text: /^ {2}task/ }))?.props.dimColor).toBe(true)
  const top = (await ui.find({ type: 'Text', text: /^─{10}┬─{6}┬─{10}┬─{31}$/ }))?.text ?? ''
  expect(await ui.findAll({ type: 'Text', text: /^─{10}┼─{6}┼─{10}┼─{31}$/ })).toHaveLength(3)
  expect(await ui.find({ type: 'Text', text: /^─{10}┴─{6}┴─{10}┴─{31}$/ })).toBeDefined()
  // Each column starts two places after its column line, and the first one after the toggle and a gap.
  const junctions = [...top].flatMap((glyph, at) => (glyph === '┬' ? [at] : []))
  expect(junctions).toEqual([10, 17, 28])
  expect(['task', 'size', 'agent', 'name'].map(name => header.indexOf(name))).toEqual([2, ...junctions.map(at => at + 2)])
  await ui.unmount()
})

test('a row where only my push is left is green, and an agent on it keeps it purple', async ($, on) => {
  await start($, on, { items: [] })
  disk = JSON.stringify({ ...FILE, items: FILE.items.map(item => (item.id === 'a' ? { ...item, ready: true } : item.id === 'b' ? { ...item, ready: true, delegated: true } : item)) })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  for (const text of [/^9000002$/, /^1m$/, /^Close two merged PRs$/, /^ · ready to push$/]) {
    expect((await ui.find({ type: 'Text', text }))?.props.color).toBe('success')
  }
  expect((await ui.find({ type: 'Text', text: /^Sample report$/ }))?.props.color).toBe('merged')
  expect(await ui.findAll({ type: 'Text', text: /^ · ready to push$/ })).toHaveLength(1)
  expect((await ui.find({ type: 'Text', text: /^ · 1 ready to push$/ }))?.props.color).toBe('success')
  expect(await shows(ui, '1 in progress with an agent')).toBe(true)
  await ui.unmount()
})

test('a finished row that needs more than my push is yellow, and an agent on it keeps it purple', async ($, on) => {
  await start($, on, { items: [] })
  disk = JSON.stringify({ ...FILE, items: FILE.items.map(item => (item.id === 'a' ? { ...item, waiting: true } : item.id === 'b' ? { ...item, waiting: true, delegated: true } : item)) })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  for (const text of [/^9000002$/, /^1m$/, /^Close two merged PRs$/, /^ · waiting for you$/]) {
    expect((await ui.find({ type: 'Text', text }))?.props.color).toBe('warning')
  }
  expect((await ui.find({ type: 'Text', text: /^Sample report$/ }))?.props.color).toBe('merged')
  expect(await ui.findAll({ type: 'Text', text: /^ · waiting for you$/ })).toHaveLength(1)
  expect((await ui.find({ type: 'Text', text: /^ · 1 waiting for you$/ }))?.props.color).toBe('warning')
  expect(await shows(ui, 'ready to push')).toBe(false)
  await ui.unmount()
})

const NOTES = '/home/dev/src/notes/task-9000007'
const REVIEW_PATH = `${NOTES}/review.json`
const AT = '2026-11-18T15:00:00.000Z'

// Real PNGs of 64 by 48 pixels in one color each, so they pass the terminal's checks and each frame differs.
const PNG = {
  one: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAQ0lEQVR42u3PQQkAAAgEsItz/VMYywp+hcEKLNO+FgEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQGBqwWPoCDEkZcDMwAAAABJRU5ErkJggg==',
  two: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAQ0lEQVR42u3PQQkAAAgEsItz/VMYywp+hcEKLJ2+FgEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQGBqwUPNyDEePJwbgAAAABJRU5ErkJggg==',
  three: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAQ0lEQVR42u3PQQkAAAgEsItz/VMYywp+hcEKLO28FgEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQGBqwWOvyDETPaqlAAAAABJRU5ErkJggg==',
  after: 'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAQElEQVR42u3PMQ0AAAwDoPpXWwm1sHcJOCB9LgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICVwPuM8HwTMFDfAAAAABJRU5ErkJggg==',
}

const REVIEW = {
  task: '9000007',
  updated: '2026-11-19T08:00:00Z',
  summary: 'A help text on the field and an info line on the form.',
  context: ['~/src/notes/task-9000007/HANDOFF.md'],
  decisions: [
    {
      id: 'target',
      question: 'Push to 20.0 as a fix instead of master?',
      context: 'The spec says master.\nThe wrong label is in 20.0 too.',
      media: [{ title: 'Before', frames: '~/src/notes/task-9000007/before/', caption: 'the label says Old name' }],
      options: [
        { id: 'yes', label: 'Yes, 20.0', effect: 'The fix goes to 20.0 and forward-ports.' },
        { id: 'no', label: 'No, master', effect: 'It stays a master change.' },
      ],
      recommended: 'yes',
      answer: null,
    },
    { id: 'texts', question: "Keep jdoe's three texts as they are?", options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }], answer: null },
  ],
  proof: {
    tests: [{ name: '/demo_module on 20.0', result: '0 failed, 0 errors of 240', note: 'the one error also fails on plain 20.0' }],
    media: [{ title: 'After: one box per type', image: '~/src/notes/task-9000007/after.png', caption: 'one box per type' }],
    commit: '~/src/notes/task-9000007/commit.txt',
    pr_body: '~/src/notes/task-9000007/pr.md',
    replies: [{ where: 'my_rule.py:12, reviewer: why this field?', file: '~/src/notes/task-9000007/reply-1.md', posted: false }],
    command: '! bash ~/src/notes/task-9000007/push_fix.sh',
  },
  verdict: null,
}

const REVIEW_FILES = {
  [REVIEW_PATH]: JSON.stringify(REVIEW),
  [`${NOTES}/HANDOFF.md`]: 'The handoff: the help field is on demo.rule.',
  [`${NOTES}/commit.txt`]: '[FIX] demo: show the right label on a form\n',
  [`${NOTES}/pr.md`]: 'The PR body.\n',
  [`${NOTES}/reply-1.md`]: 'A help field reads where the rule is set.\n',
  [`${NOTES}/before/frames.json`]: JSON.stringify({ fps: 4, width: 640, height: 480, count: 3 }),
  [`${NOTES}/before/frame-0001.png`]: PNG.one,
  [`${NOTES}/before/frame-0002.png`]: PNG.two,
  [`${NOTES}/before/frame-0003.png`]: PNG.three,
  [`${NOTES}/before/video.mp4`]: 'video',
  [`${NOTES}/after.png`]: PNG.after,
}

// The first todo carries the review, and its two open decisions.
const withReview = (items: object[] = FILE.items) => JSON.stringify({ ...FILE, items: items.map((item, at) => (at === 0 ? { ...item, review: '~/src/notes/task-9000007/review.json', decisions: 2 } : item)) })

const reviewOnDisk = () => JSON.parse(others.get(REVIEW_PATH) ?? '{}')

// x then m on the first todo shows its review in place of the list, in the pane that holds the keys.
const openReview = async ($: any, on: any, options: { clock?: boolean; more?: Record<string, string> } = {}) => {
  const files = await start($, on, { items: [] }, { ...options, more: { ...REVIEW_FILES, ...options.more } })
  disk = withReview()
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-m' })
  return { files, ui }
}

const pageOn = async (ui: any, steps: number) => {
  for (const _ of Array.from({ length: Math.abs(steps) })) {
    await ui.press({ key: steps > 0 ? 'review-n' : 'review-p' })
  }
}

test('a row whose review has open decisions is red with their count, over green and yellow, and an agent on it keeps it purple', async ($, on) => {
  await start($, on, { items: [] })
  disk = JSON.stringify({
    ...FILE,
    items: FILE.items.map(item =>
      item.id === 'a' ? { ...item, decisions: 2, ready: true } : item.id === 'b' ? { ...item, decisions: 1, waiting: true } : { ...item, decisions: 3, delegated: true },
    ),
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  for (const text of [/^9000002$/, /^1m$/, /^Close two merged PRs$/, /^ · 2 decisions$/, /^Sample report$/, /^ · 1 decision$/]) {
    expect((await ui.find({ type: 'Text', text }))?.props.color).toBe('error')
  }
  expect(await shows(ui, 'ready to push')).toBe(false)
  expect(await shows(ui, 'waiting for you')).toBe(false)
  expect((await ui.find({ type: 'Text', text: /^Sample allowance task$/ }))?.props.color).toBe('merged')
  expect(await shows(ui, '3 decisions')).toBe(false)
  await ui.unmount()
})

test('the header counts the rows that need a decision in red, apart from the ready and waiting ones', async ($, on) => {
  await start($, on, { items: [] })
  disk = JSON.stringify({
    ...FILE,
    items: FILE.items.map(item => (item.id === 'a' ? { ...item, decisions: 2, ready: true } : item.id === 'b' ? { ...item, ready: true } : { ...item, decisions: 1, waiting: true })),
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await shows(ui, '^3 to do · 2 need a decision · 1 ready to push · checked 18 Nov 2026$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^ · 2 need a decision$/ }))?.props.color).toBe('error')
  await ui.unmount()
})

test('m sits in the key row and opens the review with no x first, and the x choices no longer hold it', async ($, on) => {
  await start($, on, { items: [] })
  disk = JSON.stringify({ ...FILE, items: FILE.items.map(item => (item.id === 'b' ? { ...item, review: '~/src/notes/task-9000005/review.json', decisions: 1 } : item)) })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  const key = await ui.find({ key: 'key-m' })
  expect([key?.props.hotkey, key?.props.label]).toEqual(['m', 'review'])
  await ui.press({ key: 'key-j' })
  await ui.press({ key: 'key-x' })
  expect(await ui.find({ key: 'key-5' })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /^review: decide/ })).toBeUndefined()
  await ui.press({ key: 'key-x' })
  expect(await ui.find({ key: 'review-b' })).toBeUndefined()
  await ui.press({ key: 'key-m' })
  expect(await ui.find({ key: 'review-b' })).toBeDefined()
  await ui.unmount()
})

test('m shows the review in place of the list on its first decision, where an answer stays, another digit changes it, and b goes back', async ($, on) => {
  const { files, ui } = await openReview($, on)

  expect(opened.filter(id => id !== 'todos')).toEqual([])
  expect(await ui.find({ key: 'key-x' })).toBeUndefined()
  expect(await shows(ui, '^9000007 · Decide 0 of 2 · Check · Next step$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Decide 0 of 2$/ }))?.props.bold).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Next step$/ }))?.props.bold).toBe(false)
  expect(await shows(ui, '^Push to 20.0 as a fix instead of master\\?$')).toBe(true)
  expect(await showsMd(ui, '^- The spec says master.\\n- The wrong label is in 20.0 too.$')).toBe(true)
  expect((await ui.find({ key: 'review-1' }))?.props.label).toBe('Yes, 20.0 · recommended')
  expect((await ui.find({ key: 'review-2' }))?.props.label).toBe('No, master')
  expect(await ui.find({ type: 'Text', text: /^The fix goes to 20.0 and forward-ports.$/ })).toBeDefined()
  expect([(await ui.find({ key: 'review-other' }))?.props.hotkey, (await ui.find({ key: 'review-other' }))?.props.label]).toEqual(['3', 'other answer'])

  // A digit pressed twice answers the one decision shown, and another digit changes that answer.
  await ui.press({ key: 'review-1' })
  await ui.press({ key: 'review-1' })
  expect(reviewOnDisk().decisions[0].answer).toEqual({ option: 'yes', text: '', at: AT })
  expect(reviewOnDisk().decisions[1].answer).toBeNull()
  expect(saved(files, 'a')?.decisions).toBe(1)
  expect(await shows(ui, '^9000007 · Decide 1 of 2 · Check · Next step$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Answered: Yes, 20.0. Another digit changes it, j goes on.$/ }))?.props.color).toBe('success')
  await ui.press({ key: 'review-2' })
  expect(reviewOnDisk().decisions[0].answer.option).toBe('no')
  expect(await shows(ui, '^Answered: No, master.')).toBe(true)
  expect(saved(files, 'a')?.decisions).toBe(1)

  await ui.press({ key: 'review-n' })
  expect(await shows(ui, "^Keep jdoe's three texts as they are\\?$")).toBe(true)
  expect(await ui.find({ key: 'other' })).toBeUndefined()
  await ui.press({ key: 'review-other' })
  await ui.input({ key: 'other', text: 'Keep two, drop the third.\n' })
  expect(reviewOnDisk().decisions[1].answer).toEqual({ option: 'other', text: 'Keep two, drop the third.', at: AT })
  expect(saved(files, 'a')?.decisions).toBe(0)
  expect(await ui.find({ key: 'other' })).toBeUndefined()
  expect(await shows(ui, '^Answered: other: Keep two, drop the third.')).toBe(true)

  // b brings the list back on the row, which has no open decision left.
  await ui.press({ key: 'review-b' })
  expect(await ui.find({ key: 'review-n' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^Close two merged PRs$/ }))?.props.color).toBe('warning')
  expect(await shows(ui, '^ · Claude continues$')).toBe(true)
  expect(await shows(ui, 'decision')).toBe(false)

  // With every decision answered the review opens on the next step, and the answers stay on their pages.
  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-m' })
  expect(await shows(ui, '^9000007 · Decide 2 of 2 · Check · Next step$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Next step$/ }))?.props.bold).toBe(true)
  await pageOn(ui, -7)
  expect(await shows(ui, '^Answered: other: Keep two, drop the third.')).toBe(true)
  await ui.unmount()
})

test('e on a reply opens its file in the desktop text editor', async ($, on) => {
  on('ui.focus', { plugin: '*' }, () => ({}))
  const { ui } = await openReview($, on)

  await pageOn(ui, 7)
  expect((await ui.find({ type: 'Text', text: /^Check$/ }))?.props.bold).toBe(true)
  expect(await shows(ui, '^my_rule.py:12, reviewer: why this field\\? · not posted$')).toBe(true)
  expect(await showsMd(ui, '^A help field reads where the rule is set.')).toBe(true)
  expect((await ui.find({ key: 'review-w' }))?.props.label).toBe('edit in the text editor')
  await ui.press({ key: 'review-w' })
  expect(runs.at(-1)).toEqual(['sh', '-c', 'xdg-open "$1" </dev/null >/dev/null 2>&1 &', 'sh', `${NOTES}/reply-1.md`])
  expect(await shows(ui, '^Opened in the text editor')).toBe(true)
  expect(await ui.find({ key: 'edit' })).toBeUndefined()
  await ui.unmount()
})

test('e on a reply opens its file in the editor the settings name', async ($, on) => {
  on('ui.focus', { plugin: '*' }, () => ({}))
  const { ui } = await openReview($, on, { more: { [SETTINGS]: JSON.stringify({ editor: 'gedit' }) } })

  await pageOn(ui, 7)
  expect((await ui.find({ type: 'Text', text: /^Check$/ }))?.props.bold).toBe(true)
  expect(await shows(ui, '^my_rule.py:12, reviewer: why this field\\? · not posted$')).toBe(true)
  expect(await showsMd(ui, '^A help field reads where the rule is set.')).toBe(true)
  expect((await ui.find({ key: 'review-w' }))?.props.label).toBe('edit in the text editor')
  await ui.press({ key: 'review-w' })
  expect(runs.at(-1)).toEqual(['sh', '-c', 'gedit "$1" </dev/null >/dev/null 2>&1 &', 'sh', `${NOTES}/reply-1.md`])
  expect(await shows(ui, '^Opened in the text editor')).toBe(true)
  expect(await ui.find({ key: 'edit' })).toBeUndefined()
  await ui.unmount()
})

test('in a review j and k turn pages, a digit answers, and every other digit or letter is held by a button that does nothing', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const { ui } = await openReview($, on)

  expect((await ui.find({ key: 'review-n' }))?.props.hotkey).toBe('j')
  expect((await ui.find({ key: 'review-p' }))?.props.hotkey).toBe('k')
  expect((await ui.find({ key: 'swallow-z' }))?.props.hotkey).toBe('z')
  await ui.press({ key: 'swallow-z' })
  expect(await shows(ui, '^Push to 20.0 as a fix instead of master\\?$')).toBe(true)
  await ui.press({ key: 'review-n' })
  expect(await shows(ui, "^Keep jdoe's three texts as they are\\?$")).toBe(true)
  await ui.press({ key: 'review-p' })
  expect(await shows(ui, '^Push to 20.0 as a fix instead of master\\?$')).toBe(true)
  await ui.press({ key: 'review-1' })
  expect(await shows(ui, '^Answered: Yes, 20.0.')).toBe(true)
  expect(prompts).toEqual([])
  await ui.unmount()
})

test('the last page of an older review is its next step: the open decisions, then no step of its own, and g asks Claude to write the steps', async ($, on) => {
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const { files, ui } = await openReview($, on)

  // Only the next step page has g, and j walks there.
  // There, g sends the owner back to the first open decision.
  await ui.press({ key: 'review-1' })
  expect(await ui.find({ key: 'review-g' })).toBeUndefined()
  await toNextStep(ui)
  expect((await ui.find({ type: 'Text', text: /^Next step$/ }))?.props.bold).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^1 decision still open.$/ }))?.props.color).toBe('error')
  expect(await shows(ui, 'push_fix.sh')).toBe(false)
  expect((await ui.find({ key: 'review-g' }))?.props.label).toBe('go to the first open decision')
  await ui.press({ key: 'review-g' })
  expect(await shows(ui, "^Keep jdoe's three texts as they are\\?$")).toBe(true)
  await ui.press({ key: 'review-1' })

  // An older file has no list of steps, and the pane makes none up: no reply to post first, no script to run.
  await toNextStep(ui)
  expect(await shows(ui, '^This older review lists no next steps, so nothing can be run from here.$')).toBe(true)
  expect(await shows(ui, 'Post this reply')).toBe(false)
  expect(await shows(ui, 'push_fix.sh')).toBe(false)
  expect(await shows(ui, '^tests: 1 run, all pass · 1 picture$')).toBe(true)
  expect(await ui.find({ key: 'review-d' })).toBeUndefined()
  expect(await ui.find({ key: 'review-y' })).toBeUndefined()
  expect((await ui.find({ key: 'review-g' }))?.props.label).toBe('ask Claude to write the next steps')
  expect(prompts).toEqual([])
  await ui.press({ key: 'review-g' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('From the todos pane: task 9000007 has an older review that lists no next steps.')
  expect(await shows(ui, '^Claude has it in the chat.$')).toBe(true)
  expect(saved(files, 'a')?.delegated).toBe(true)
  expect(reviewOnDisk().proof.replies[0].posted).toBe(false)
  expect(reviewOnDisk().next).toBeUndefined()

  // The reply stays a page of its own, where y copies it.
  await ui.press({ key: 'review-p' })
  expect(await shows(ui, '^REPLY TO POST$')).toBe(true)
  expect((await ui.find({ key: 'review-y' }))?.props.label).toBe('copy the text')
  await ui.unmount()
})

test('a frames folder plays at its rate in a box of its proportions, s pauses it, and o opens its video in the desktop player', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 10, 18, 15, 0, 0) })
  const { ui } = await openReview($, on, { clock: false })

  // The 64 by 48 frames held to 16 rows keep their 4 to 3 in 43 columns.
  const image = await ui.find({ key: 'media' })
  expect(image?.type).toBe('Image')
  expect([image?.props.source.png, image?.props.alt, image?.props.columns, image?.props.rows]).toEqual([PNG.one, 'the label says Old name', 43, 16])
  expect(await shows(ui, '^Before: the label says Old name$')).toBe(true)
  expect(blits).toEqual([])
  await clock.advance(250)
  expect(blits).toEqual([PNG.two])
  await clock.advance(500)
  expect(blits).toEqual([PNG.two, PNG.three, PNG.one])

  await ui.press({ key: 'review-s' })
  expect((await ui.find({ key: 'review-s' }))?.props.label).toBe('play')
  await clock.advance(1000)
  expect(blits).toHaveLength(3)
  await ui.press({ key: 'review-s' })
  expect((await ui.find({ key: 'review-s' }))?.props.label).toBe('pause')
  await clock.advance(250)
  expect(blits.at(-1)).toBe(PNG.two)

  // Three refused swaps stop the frames, the button then offers to play, and s starts them again.
  isRefusingBlits = true
  await clock.advance(750)
  isRefusingBlits = false
  await clock.advance(500)
  expect(blits).toHaveLength(4)
  expect((await ui.find({ key: 'review-s' }))?.props.label).toBe('play')
  await ui.press({ key: 'review-s' })
  expect((await ui.find({ key: 'review-s' }))?.props.label).toBe('pause')
  await clock.advance(250)
  expect(blits).toEqual([PNG.two, PNG.three, PNG.one, PNG.two, PNG.two])

  // The player gets no pipe of the call's, so the call ends as soon as xdg-open does.
  await ui.press({ key: 'review-o' })
  expect(runs.at(-1)).toEqual(['sh', '-c', 'xdg-open "$1" </dev/null >/dev/null 2>&1', 'sh', `${NOTES}/before/video.mp4`])
  expect(await shows(ui, `^Opened ${NOTES}/before/video.mp4.$`)).toBe(true)

  // A page without frames stops the player.
  await ui.press({ key: 'review-n' })
  await clock.advance(1000)
  expect(blits).toHaveLength(5)
  await ui.unmount()
})

type Spawn = { prompt: string; description: string; subagent_type: string }

// The kit starts no agent, so the test answers each spawn, lists the agent it stands for and ends its turn.
const agents = (on: any) => {
  const spawns: Spawn[] = []
  on('agent.spawn', (_: unknown, e: Spawn) => {
    spawns.push(e)
    return { model: 'opus' }
  })
  on('agent.list', () => ({ value: spawns.map((spawn, at) => ({ id: `agent-${at + 1}`, description: spawn.description, type: 'todos:review', status: 'completed', kind: 'local_agent' })) }))
  on('turn.complete', (_: unknown, e: { answer: string }) => ({ text: e.answer }))
  return spawns
}

const answer = ($: any, agentId: string, text: string, reason = 'answer') => $.turn.complete({ agentId, answer: text, reason, durationMs: 1, isAborted: false, turnId: `turn-${agentId}` })

test('a question asked on a page is saved there with the answer Claude gives, and a follow-up carries the thread', async ($, on) => {
  const spawns = agents(on)
  const prompts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const { ui } = await openReview($, on)

  await ui.input({ key: 'ask-0', text: 'Why 20.0 and not master?' })
  expect(reviewOnDisk().chat).toEqual({ 'decision:target': [{ role: 'user', text: 'Why 20.0 and not master?', at: AT }] })
  expect(spawns.map(spawn => spawn.subagent_type)).toEqual(['todos:review'])
  expect(spawns.map(spawn => (spawn as any).model)).toEqual(['opus'])
  for (const line of [
    'Task 9000007, page decision:target of its review.',
    'Summary of the work: A help text on the field and an info line on the form.',
    'Decision: Push to 20.0 as a fix instead of master?',
    'Option yes: Yes, 20.0 (recommended). Then: The fix goes to 20.0 and forward-ports.',
    'Not answered yet.',
    '--- ~/src/notes/task-9000007/HANDOFF.md ---\nThe handoff: the help field is on demo.rule.',
    'Owner: Why 20.0 and not master?',
  ]) {
    expect(spawns[0]?.prompt).toContain(line)
  }
  expect(await shows(ui, '^Claude is thinking…$')).toBe(true)
  expect(await shows(ui, '^you: Why 20.0 and not master\\?$')).toBe(true)
  expect(await ui.find({ key: 'ask-0' })).toBeUndefined()
  expect(await ui.find({ key: 'ask-1' })).toBeDefined()

  // An agent of someone else's ends first, and changes nothing here.
  await answer($, 'agent-9', 'Unrelated.')
  expect(reviewOnDisk().chat['decision:target']).toHaveLength(1)
  await answer($, 'agent-1', 'The wrong label is in 20.0 too.')
  expect(reviewOnDisk().chat['decision:target'][1]).toEqual({ role: 'claude', text: 'The wrong label is in 20.0 too.', at: AT })
  expect(await shows(ui, 'Claude is thinking')).toBe(false)
  expect(await shows(ui, '^Claude:$')).toBe(true)
  expect(await showsMd(ui, '^The wrong label is in 20.0 too.$')).toBe(true)
  expect(await ui.find({ key: 'ask-1' })).toBeDefined()

  await ui.input({ key: 'ask-1', text: 'And the forward-port?' })
  expect(spawns[1]?.prompt).toContain('Owner: Why 20.0 and not master?\nClaude: The wrong label is in 20.0 too.\nOwner: And the forward-port?')

  // The main chat never hears that the agent of a review question ended.
  const notice = await $.prompt.submit({ text: `<task-notification><summary>Agent "${spawns[0]?.description}" completed</summary></task-notification>`, origin: { kind: 'task-notification' }, wait: false } as any)
  expect(notice.drop).toBe('Answered in the todos review pane.')
  const other = await $.prompt.submit({ text: '<task-notification><summary>Agent "fix the build" completed</summary></task-notification>', origin: { kind: 'task-notification' }, wait: false } as any)
  expect(other.drop).toBeUndefined()
  expect(prompts).toHaveLength(1)

  // An agent that stops without an answer says so in red in place of the thinking line.
  await answer($, 'agent-2', '', 'error')
  expect((await ui.find({ type: 'Text', text: /^Claude did not answer: it stopped \(error\).$/ }))?.props.color).toBe('error')
  expect(await shows(ui, 'Claude is thinking')).toBe(false)

  // An answered decision keeps its thread a page back.
  await ui.press({ key: 'review-1' })
  await ui.press({ key: 'review-n' })
  expect(await shows(ui, 'Why 20.0')).toBe(false)
  expect(await ui.find({ key: 'ask-0' })).toBeDefined()
  await ui.press({ key: 'review-p' })
  expect(await shows(ui, '^you: Why 20.0 and not master\\?$')).toBe(true)
  expect(await shows(ui, '^Claude:$')).toBe(true)
  expect(await showsMd(ui, '^The wrong label is in 20.0 too.$')).toBe(true)
  await ui.unmount()
})

test('a question Claude leaves unanswered turns red after 15 minutes', async ($, on) => {
  // The pane reads the time the test holds in now, so a quarter of an hour passes in one step instead of thousands of frames and ticks.
  // Each advance of the mock clock then runs the tick once, at the time now holds.
  let now = Date.UTC(2026, 10, 18, 15, 0, 0)
  on('clock.now', () => ({ value: now }))
  const clock = mock.clock((name: string, ...rest: unknown[]) => (name === 'clock.now' ? undefined : on(name, ...rest)), { now })
  agents(on)
  const { ui } = await openReview($, on, { clock: false })

  await ui.input({ key: 'ask-0', text: 'Why 20.0?' })
  now += 14 * 60 * 1000
  await clock.advance(15000)
  expect(await shows(ui, '^Claude is thinking…$')).toBe(true)
  now += 90 * 1000
  await clock.advance(15000)
  expect(await shows(ui, 'Claude is thinking')).toBe(false)
  expect((await ui.find({ type: 'Text', text: /^Claude did not answer within 15 minutes.$/ }))?.props.color).toBe('error')
  await ui.unmount()
})

test('the answer to an early question still lands after twenty more questions', async ($, on) => {
  agents(on)
  const { ui } = await openReview($, on)

  for (const at of Array.from({ length: 21 }, (_, one) => one)) {
    await ui.input({ key: `ask-${at}`, text: `Question ${at + 1}?` })
  }
  await answer($, 'agent-1', 'The first answer.')
  expect(reviewOnDisk().chat['decision:target'].at(-1)).toEqual({ role: 'claude', text: 'The first answer.', at: AT })
  await ui.unmount()
})

test('with no agent to run, one completion answers, and a question nobody answers leaves a red line', async ($, on) => {
  const completions: { model: string; system?: string; prompt: string }[] = []
  on('agent.spawn', () => ({ deny: 'No agent here.' }))
  on('model.complete', (_: unknown, e: { model: string; system?: string; prompt: string }) => {
    completions.push(e)
    return completions.length === 1
      ? { value: { isAnswered: true, text: 'Master would leave 20.0 users with the wrong label.', usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }
      : { value: { isAnswered: false, reason: 'api-error', status: 529, error: 'overloaded', usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }
  })
  const { ui } = await openReview($, on)

  await ui.input({ key: 'ask-0', text: 'Why 20.0?' })
  expect(completions[0]?.system).toContain('one page of a task review')
  expect(completions[0]?.prompt).toContain('Owner: Why 20.0?')
  expect(reviewOnDisk().chat['decision:target'][1].text).toBe('Master would leave 20.0 users with the wrong label.')

  await ui.input({ key: 'ask-1', text: 'Sure?' })
  // The field hands the question over without waiting for the completion, so the red line comes a little later.
  for (let tries = 0; tries < 100 && !(await shows(ui, '^Claude did not answer: api-error.$')); tries++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  expect((await ui.find({ type: 'Text', text: /^Claude did not answer: api-error.$/ }))?.props.color).toBe('error')
  expect(reviewOnDisk().chat['decision:target']).toHaveLength(3)
  await ui.press({ key: 'review-1' })
  expect(reviewOnDisk().decisions[0].answer.option).toBe('yes')
  await ui.unmount()
})

test("Claude's rewrite of the draft its page shows lands in that file, and only there", async ($, on) => {
  const spawns = agents(on)
  const { ui } = await openReview($, on)

  await pageOn(ui, 5)
  expect(await shows(ui, '^COMMIT MESSAGE$')).toBe(true)
  await ui.input({ key: 'ask-0', text: 'A shorter subject, please.' })
  expect(spawns[0]?.prompt).toContain('~/src/notes/task-9000007/commit.txt:\n[FIX] demo: show the right label on a form\n')
  const text = [
    'Shorter:',
    '<file path="~/src/notes/task-9000007/commit.txt">',
    '[FIX] demo: old name or new name',
    '</file>',
    '<file path="~/src/notes/task-9000007/pr.md">',
    'Not this one.',
    '</file>',
  ].join('\n')
  await answer($, 'agent-1', text)
  expect(others.get(`${NOTES}/commit.txt`)).toBe('[FIX] demo: old name or new name\n')
  expect(others.get(`${NOTES}/pr.md`)).toBe('The PR body.\n')
  expect(reviewOnDisk().chat['proof:commit'][1].text).toBe('Shorter:\n(rewrote ~/src/notes/task-9000007/commit.txt)\n<file path="~/src/notes/task-9000007/pr.md">\nNot this one.\n</file>')
  expect(await shows(ui, '^\\[FIX\\] demo: old name or new name')).toBe(true)
  await ui.unmount()
})

test('a review another agent rewrites is drawn again at the next poll, and so is the draft on the page', async ($, on) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 10, 18, 15, 0, 0) })
  const { ui } = await openReview($, on, { clock: false })

  others.set(REVIEW_PATH, JSON.stringify({ ...REVIEW, decisions: [{ ...REVIEW.decisions[0], question: 'Push to 20.0 or to 19.0?' }, REVIEW.decisions[1]] }))
  expect(await shows(ui, '^Push to 20.0 or to 19.0\\?$')).toBe(false)
  await clock.advance(15000)
  expect(await shows(ui, '^Push to 20.0 or to 19.0\\?$')).toBe(true)

  await pageOn(ui, 5)
  others.set(`${NOTES}/commit.txt`, '[FIX] demo: say old name or new name\n')
  await clock.advance(15000)
  expect(await shows(ui, '^\\[FIX\\] demo: say old name or new name')).toBe(true)
  await ui.unmount()
})

test('a review file that cannot be read says why in a dim line, and b goes back to the list', async ($, on) => {
  await start($, on, { items: [] })
  disk = withReview()
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'key-x' })
  await ui.press({ key: 'key-m' })

  const line = await ui.find({ type: 'Text', text: /^Cannot read \/home\/dev\/src\/notes\/task-9000007\/review.json/ })
  expect(line?.props.dimColor).toBe(true)
  await ui.press({ key: 'review-b' })
  expect(await shows(ui, '^Close two merged PRs$')).toBe(true)
  await ui.unmount()
})

// Fields an agent may write in a shape the pane does not read, each with the field its dim line names.
const MISSHAPEN: [string, string, object][] = [
  ['decisions', 'a decision context given as lines', { decisions: [{ ...REVIEW.decisions[0], context: ['The spec says master.', 'The wrong label is in 20.0 too.'] }] }],
  ['decisions', 'decisions keyed by id', { decisions: { target: REVIEW.decisions[0] } }],
  ['chat', 'a thread given as one line', { chat: { 'decision:target': 'Why 20.0?' } }],
  ['next', 'a step of a kind the pane does not know', { next: [{ id: 'ship', kind: 'deploy', label: 'Deploy it' }] }],
  ['proof', 'tests given as a sentence', { proof: { ...REVIEW.proof, tests: 'all green' } }],
]

for (const [field, what, change] of MISSHAPEN) {
  test(`a review with ${what} names the field ${field} in a dim line and draws none of it`, async ($, on) => {
    await start($, on, { items: [] }, { more: { ...REVIEW_FILES, [REVIEW_PATH]: JSON.stringify({ ...REVIEW, ...change }) } })
    disk = withReview()
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    await ui.press({ key: 'key-x' })
    await ui.press({ key: 'key-m' })

    const line = await ui.find({ type: 'Text', text: new RegExp(`^Cannot show ${REVIEW_PATH}: the field ${field} is not in the review format`) })
    expect(line?.props.dimColor).toBe(true)
    expect(await ui.find({ key: 'review-n' })).toBeUndefined()
    await ui.press({ key: 'review-b' })
    expect(await shows(ui, '^Close two merged PRs$')).toBe(true)
    await ui.unmount()
  })
}
