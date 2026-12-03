import { expect, test } from 'claude-code/testing'

import DEFAULTS from './config_defaults'
import { HOME, SETTINGS, start } from './kit'

// The settings as the mod computes them at each session start, and what it does with them once the engine names the plugin folder.
// The older tests leave process.hookEnv unanswered, so these tests answer it and see the link, the mirror and the variables made.

const ROOT = '/plugin/todos'
const KIT = `${HOME}/.local/share/todos-pane/kit`
const MIRROR = `${HOME}/.config/todos-pane/config.json`
const LINK = ['sh', '-c', 'mkdir -p "$(dirname "$2")" && ln -sfn "$1" "$2"', 'sh', ROOT, KIT]

const withRoot = (on: any) => {
  const sets: Record<string, string> = {}
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: ROOT } }))
  on('env.set', (_: unknown, e: { name: string; value?: string }) => {
    sets[e.name] = e.value ?? ''
    return { value: {} }
  })
  return sets
}

// The whole input of a prompt.compose call, which a test must give.
const COMPOSE = { model: 'test-model', promptModel: 'test-model', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] }

const mirrorOf = (world: { files: Map<string, string> }) => {
  const mirror = JSON.parse(world.files.get(MIRROR) ?? '{}')
  delete mirror.written
  return mirror
}

test('with no option the mirror holds the defaults the scripts compute, and a start that changes nothing writes nothing', async ($, on) => {
  const sets = withRoot(on)
  const world = await start($, on)
  expect(mirrorOf(world)).toEqual(DEFAULTS)
  expect(sets).toEqual({ TODOS_KIT: KIT, TODOS_CONFIG: MIRROR })
  expect(world.runs).toContainEqual(LINK)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(world.writes.filter(one => one.path === MIRROR).length).toBe(1)
})

test('a mirror written from other values is written again', async ($, on) => {
  withRoot(on)
  const world = await start($, on, { [MIRROR]: { ...DEFAULTS, login: 'someone', written: '2026-11-01T00:00:00.000Z' } })
  expect(world.writes.filter(one => one.path === MIRROR).length).toBe(1)
  expect(mirrorOf(world).login).toBe('')
})

test('a kit link that already names this plugin folder is left alone', async ($, on) => {
  withRoot(on)
  on('fs.stat', (_: unknown, e: { path: string }) => ({ value: { kind: 'dir', size: 1, mtimeMs: 0, isLink: e.path === KIT, realPath: ROOT } }))
  const world = await start($, on)
  expect(world.runs).not.toContainEqual(LINK)
})

test('the options and the settings file shape every derived value, and a model mix without a line is named in a toast', {
  options: { login: 'J.Doe', reposDir: '~/work/' },
}, async ($, on) => {
  withRoot(on)
  const world = await start($, on, {
    [SETTINGS]: { transcriptDirs: ['~/other/projects'], mixes: ['Only a label', 'Small | small: Sonnet only.'], editor: 'gedit' },
  })
  const mirror = mirrorOf(world)
  expect([mirror.login, mirror.prefix, mirror.reposDir, mirror.notesDir, mirror.worktrees]).toEqual(['J.Doe', 'j_doe_', `${HOME}/work`, `${HOME}/work/notes`, `${HOME}/work/worktrees`])
  expect(mirror.transcriptDirs).toEqual([`${HOME}/other/projects`, `${HOME}/.claude/projects`])
  expect(mirror.mixes).toEqual([{ label: 'Small', line: 'small: Sonnet only.', note: '' }])
  expect([mirror.opener, mirror.editor]).toEqual(['xdg-open', 'gedit'])
  expect(world.toasts).toContain('The model mix "Only a label" has no line after " | ", so it was left out.')
})

// An option /config sets to another value than its manifest default wins; a default one leaves the value of the settings file.
test('a /config value wins over the settings file only when it differs from its default', {
  options: { login: 'cfg', reposDir: '~/src', project: 0 },
}, async ($, on) => {
  withRoot(on)
  const world = await start($, on, { [SETTINGS]: { login: 'file', reposDir: '~/work', project: 4242 } })
  const mirror = mirrorOf(world)
  expect([mirror.login, mirror.reposDir, mirror.project]).toEqual(['cfg', `${HOME}/work`, 4242])
})

test('a settings file that is no JSON object is named in a toast and changes nothing', async ($, on) => {
  withRoot(on)
  const world = await start($, on, { [SETTINGS]: '{"editor": "gedit",' })
  expect(mirrorOf(world)).toEqual(DEFAULTS)
  expect(world.toasts.some(one => one.startsWith('The settings file ~/.config/todos-pane/settings.json is not valid JSON, so its values are left out:'))).toBe(true)
})

test('the keys of the settings file the pane does not know are named in a toast, and the known ones apply', async ($, on) => {
  withRoot(on)
  const world = await start($, on, { [SETTINGS]: { editor: 'gedit', colour: 'blue', names: { 'shared browser': 'Team browser', 'tools/other.py': 'x' } } })
  expect(mirrorOf(world).editor).toBe('gedit')
  expect(world.toasts).toContain('The settings file ~/.config/todos-pane/settings.json holds keys the pane does not know, left out: colour.')
  expect(world.toasts).toContain('The names of the settings file ~/.config/todos-pane/settings.json hold keys the pane does not know, left out: tools/other.py.')
})

test('without the plugin folder nothing is linked, mirrored or exported', async ($, on) => {
  const sets: Record<string, string> = {}
  on('env.set', (_: unknown, e: { name: string; value?: string }) => {
    sets[e.name] = e.value ?? ''
    return { value: {} }
  })
  const world = await start($, on)
  expect(world.files.has(MIRROR)).toBe(false)
  expect(world.runs).not.toContainEqual(LINK)
  expect(sets).toEqual({})
})

// The draw of the picture of the header for the login J.Doe, as a session start runs it, into the file of that login.
const PICTURE = '/home/dev/.config/todos-pane/logo-j_doe.png'
const DRAW = ['node', `${ROOT}/tools/logo.mjs`, 'J.Doe', PICTURE]
const drawsOf = (world: { runs: string[][] }) => world.runs.filter(argv => argv[1] === DRAW[1])

test('a login with no picture yet makes each start draw one, until the picture is there', { options: { login: 'J.Doe' } }, async ($, on) => {
  withRoot(on)
  const world = await start($, on)
  expect(drawsOf(world)).toEqual([DRAW])
  // The answer of the kit leaves no picture, so the next start draws again, and none does once the picture is there.
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(drawsOf(world)).toEqual([DRAW, DRAW])
  world.files.set(PICTURE, 'a picture')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(drawsOf(world)).toEqual([DRAW, DRAW])
})

test('without a login no picture is drawn', async ($, on) => {
  withRoot(on)
  const world = await start($, on)
  expect(drawsOf(world)).toEqual([])
})

test('the system prompt carries the workspace rules with the database prefix', { options: { login: 'jdoe' } }, async ($, on) => {
  on('prompt.compose', () => ({ sections: [] }))
  await start($, on)
  const rules = (await $.prompt.compose(COMPOSE as any)).sections.find((one: { id: string }) => one.id === 'todos:rules')
  expect(rules?.text).toContain('Scratch databases are named jdoe_<task>_<purpose>')
  expect(rules?.text).toContain(`${'~'}/.local/share/todos-pane/kit/docs/house_rules.md`)
})

test('with the guard setting off the system prompt carries no rules', async ($, on) => {
  on('prompt.compose', () => ({ sections: [] }))
  await start($, on, { [SETTINGS]: { guard: false } })
  expect((await $.prompt.compose(COMPOSE as any)).sections.map((one: { id: string }) => one.id)).not.toContain('todos:rules')
})

test('a value of the wrong kind in the settings file is named in a toast and left at its default', async ($, on) => {
  withRoot(on)
  const world = await start($, on, { [SETTINGS]: { guard: 'false', mixes: 'Small | small: Sonnet only.', editor: 'gedit' } })
  const mirror = mirrorOf(world)
  expect([mirror.guard, mirror.mixes, mirror.editor]).toEqual([true, DEFAULTS.mixes, 'gedit'])
  expect(world.toasts).toContain('The settings file ~/.config/todos-pane/settings.json holds values of the wrong kind, left out: guard (true or false), mixes (a list).')
})

// The review agent's prompt names the odoo.com reader and the browser, and the names setting may replace both.
// A name takes one hook only, so the kit leaves agent.register to the test.
const agentPrompts = (on: any) => {
  const prompts: string[] = []
  on('agent.register', (_: unknown, e: { prompt: string }) => {
    prompts.push(e.prompt)
    return { value: { agent: 'todos:review' } }
  })
  const rest = (name: string, ...more: unknown[]) => (name === 'agent.register' ? undefined : on(name, ...more))
  return { prompts, rest }
}

test('the review agent names the kit reader and the shared browser', async ($, on) => {
  const { prompts, rest } = agentPrompts(on)
  await start($, rest)
  expect(prompts.at(-1)).toContain('the odoo.com task with python3 ~/.local/share/todos-pane/kit/skills/odoo-com-tasks/driver.py get or log,')
  expect(prompts.at(-1)).toContain('You may open a page for the owner in the shared browser (odoo-browser tab new <url>)')
})

test('the names of the settings take the place of the kit reader and the shared browser', async ($, on) => {
  const { prompts, rest } = agentPrompts(on)
  await start($, rest, { [SETTINGS]: { names: { 'skills/odoo-com-tasks/driver.py': '/opt/tools/driver.py', 'shared browser': 'Team browser' } } })
  expect(prompts.at(-1)).toContain('the odoo.com task with python3 /opt/tools/driver.py get or log,')
  expect(prompts.at(-1)).toContain('You may open a page for the owner in the Team browser (odoo-browser tab new <url>)')
})
