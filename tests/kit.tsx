// The fake world for the test files of the review pages, the list and the steps.
// pane.test.tsx keeps its own helper, so this file never changes what the older tests see.
// The home folder is /home/dev, so every path of the default settings sits under it.
// A call takes one hook only, and none after the first call, so a test that brings its own answer keeps that name from start.

import { forgetGates } from '../hooks/steps'

export const HOME = '/home/dev'
export const TODOS = '/home/dev/src/notes/todos.json'
export const NOTES = '/home/dev/src/notes'
// The settings file a test writes the settings beyond the three of /config into.
export const SETTINGS = '/home/dev/.config/todos-pane/settings.json'
// The person's picture beside the settings file, and a clear PNG of 300 by 100 pixels to stand for it.
export const LOGO = '/home/dev/.config/todos-pane/logo-jdoe.png'
export const LOGO_PNG = 'iVBORw0KGgoAAAANSUhEUgAAASwAAABkCAYAAAA8AQ3AAAAAi0lEQVR42u3BMQEAAADCoPVPbQwfoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAeBvVMwABCedU1wAAAABJRU5ErkJggg=='

export const PANE = {
  plugin: 'todos',
  component: 'Pane',
  requestId: 'todos',
  props: { title: 'Todos', isFocused: true, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

export type World = {
  // Every file by its path, todos.json included, each holding its last write.
  files: Map<string, string>
  // The names in each folder, for the drafts a "no review yet" page lists.
  folders: Map<string, { name: string; kind: 'file' | 'dir'; mtimeMs: number }[]>
  // What the owner typed in the chat box before the pane filled it.
  box: string
  // False makes the chat box refuse a fill, as under a dialog.
  takesFill: boolean
  // False makes the clipboard refuse a copy.
  takesCopy: boolean
  // A reason makes the chat refuse every prompt.
  refusal: string
  agents: { id: string; description: string; type: string; status: string }[]
  now: number
  prompts: { text: string; asUser?: boolean }[]
  fills: { text: string; mode?: string }[]
  copies: string[]
  notices: { text: string; title?: string }[]
  toasts: string[]
  runs: string[][]
  // The review.py ready calls the pane makes for a run step, kept apart from the other runs.
  gates: string[][]
  // A reason makes review.py ready refuse every push, as when the browser proof is missing.
  gate: string
  opens: { id: string; columns?: number; focus?: boolean }[]
  writes: { path: string; text: string }[]
}

// Starts a session over the given files, with every call the pane makes answered from the world.
export const start = async ($: any, on: any, files: Record<string, string | object> = {}): Promise<World> => {
  forgetGates()
  const world: World = {
    files: new Map(Object.entries(files).map(([path, value]) => [path, typeof value === 'string' ? value : JSON.stringify(value)])),
    folders: new Map(),
    box: '',
    takesFill: true,
    takesCopy: true,
    refusal: '',
    agents: [],
    now: Date.UTC(2026, 10, 19, 12, 0, 0),
    prompts: [],
    fills: [],
    copies: [],
    notices: [],
    toasts: [],
    runs: [],
    gates: [],
    gate: '',
    opens: [],
    writes: [],
  }
  let isOpen = false
  on('command.register', () => ({ value: { command: 'todos' } }))
  on('agent.register', () => ({ value: { agent: 'todos:review' } }))
  on('agent.list', () => ({ value: world.agents }))
  on('ui.toast', (_: unknown, e: { text: string }) => {
    world.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.notify', (_: unknown, e: { text: string; title?: string }) => {
    world.notices.push({ text: e.text, title: e.title })
    return { value: { isSent: true, channel: 'terminal' } }
  })
  on('ui.copy', (_: unknown, e: { text: string }) => {
    if (!world.takesCopy) {
      return { value: { isCopied: false, reason: 'no-clipboard' } }
    }
    world.copies.push(e.text)
    return { value: { isCopied: true } }
  })
  on('ui.open', (_: unknown, e: { id: string; columns?: number; focus?: boolean }) => {
    world.opens.push({ id: e.id, columns: e.columns, focus: e.focus })
    isOpen = isOpen || e.id === 'todos'
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_: unknown, e: { id: string }) => {
    isOpen = isOpen && e.id !== 'todos'
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: isOpen ? [{ id: 'todos', title: 'Todos', isShown: true, isFocused: true, isPlaced: true }] : [] }))
  on('ui.focus', () => ({}))
  on('ui.scroll', () => ({}))
  on('ui.blit', () => ({ value: {} }))
  on('clock.every', () => ({ value: () => {} }))
  on('clock.now', () => ({ value: world.now }))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    if (e.argv[3]?.endsWith('/review.py') && e.argv[4] === 'ready') {
      world.gates.push([...e.argv])
      return { value: world.gate === '' ? { exitCode: 0, stdout: 'ready\n', stderr: '' } : { exitCode: 1, stdout: '', stderr: `${world.gate}\n` } }
    }
    world.runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  on('fs.read', (_: unknown, e: { path: string; as?: string }) => {
    const text = world.files.get(e.path)
    return text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: e.as === 'bytes' ? { base64: text } : text }
  })
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: world.files.has(e.path) || world.folders.has(e.path) }))
  on('fs.list', (_: unknown, e: { path?: string }) => {
    const names = world.folders.get(e.path ?? '')
    return names === undefined ? { deny: `ENOENT: ${e.path}` } : { value: names.map(one => ({ ...one, size: 1, isLink: false })) }
  })
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    world.files.set(e.path, e.text)
    world.writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('prompt.read', () => ({ value: { text: world.box, cursor: world.box.length } }))
  on('prompt.fill', (_: unknown, e: { text: string; mode?: string }) => {
    if (!world.takesFill) {
      return { isFilled: false }
    }
    world.fills.push({ text: e.text, mode: e.mode })
    world.box = e.mode === 'append' ? world.box + e.text : e.text
    return { isFilled: true }
  })
  on('prompt.submit', (_: unknown, e: { text: string; asUser?: boolean }) => {
    if (world.refusal !== '') {
      return { drop: world.refusal }
    }
    world.prompts.push({ text: e.text, asUser: e.asUser })
    return { text: e.text }
  })
  // The pane reads the home folder once per session start, and every path of these tests sits under it.
  on('env.get', (_: unknown, e: { name: string }) => ({ value: e.name === 'HOME' ? HOME : undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  return world
}

// The pane as the owner sees it once /todos opened it.
export const mount = ($: any) => $.ui.mount({ ...PANE, surface: 'terminal' })

export const shows = async (ui: any, text: string | RegExp) => (await ui.find({ type: 'Text', text: typeof text === 'string' ? new RegExp(text) : text })) !== undefined

export const showsMd = async (ui: any, text: string | RegExp) => (await ui.find({ type: 'Markdown', text: typeof text === 'string' ? new RegExp(text) : text })) !== undefined

// The file as last written, parsed.
export const fileOf = (world: World, path: string) => JSON.parse(world.files.get(path) ?? 'null')

// j walks to the last page, Next step, since g no longer jumps there from other pages.
export const toNextStep = async (ui: any) => {
  for (let at = 0; at < 20; at++) {
    const dots = await ui.find({ type: 'Text', text: /^[○●]+$/ })
    if (dots?.text?.endsWith('●')) {
      return
    }
    await ui.press({ key: 'review-n' })
  }
}
