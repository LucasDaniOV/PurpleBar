import { expect, test } from 'claude-code/testing'

import { TODOS, mount, shows, start } from './kit'

// The connections view: c opens it, t checks again with the network, b goes back to the list.
// The engine names the plugin folder here, so the session start runs the local check.

const FIX = 'python3 ~/.local/share/todos-pane/kit/skills/odoo-com-tasks/refresh_api_key.py --set - --login <your odoo.com email>'
const ROWS = [
  { name: 'odoo.com', status: 'missing', details: 'no key file and no ODOO_API_KEY', fix: FIX },
  { name: 'GitHub', status: 'ok', details: 'gh signed in as jdoe', fix: '' },
  { name: 'Chrome', status: 'ok', details: 'google-chrome 131 · ffmpeg 6.1 · node 22', fix: '' },
]

// Leaves out the hooks a test answers itself, since a name takes one hook only.
const without = (on: any, names: string[]) => (name: string, ...rest: unknown[]) => (names.includes(name) ? undefined : on(name, ...rest))

// Answers the connection check with the given rows, or with a crash while broken is set.
const begin = async ($: any, on: any, rows = ROWS) => {
  const checks: string[][] = []
  const state = { broken: false }
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/plugin/todos' } }))
  on('env.set', () => ({ value: {} }))
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => {
    if (!e.argv[3]?.endsWith('/tools/connections.py')) {
      return { value: { exitCode: 0, stdout: '', stderr: '' } }
    }
    checks.push([...e.argv])
    if (state.broken) {
      return { value: { exitCode: 1, stdout: '', stderr: 'Traceback\nKeyError: rows\n' } }
    }
    return { value: { exitCode: 0, stdout: JSON.stringify({ tested: '10:00', full: !e.argv.includes('--local'), rows }), stderr: '' } }
  })
  const world = await start($, without(on, ['process.run']), { [TODOS]: { items: [] } })
  const ui = await mount($)
  return { world, ui, checks, state }
}

test('the session start checks the connections without the network, and the header counts the missing one', { options: { login: 'jdoe' } }, async ($, on) => {
  const { ui, checks } = await begin($, on)
  expect(checks).toEqual([['python3', '-I', '-B', '/plugin/todos/tools/connections.py', '--json', '--local']])
  expect((await ui.find({ type: 'Text', text: /^ · 1 connection missing \(c\)$/ }))?.props.color).toBe('claude')
  await ui.unmount()
})

test('c shows one row per connection with the fix of each that is not ok, t checks again in full, and b goes back', async ($, on) => {
  const { ui, checks } = await begin($, on)
  await ui.press({ key: 'key-c' })
  expect(await shows(ui, '^todos · connections$')).toBe(true)
  expect(await shows(ui, '^tested 10:00$')).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^missing$/ }))?.props.color).toBe('claude')
  expect((await ui.findAll({ type: 'Text', text: /^ok$/ })).length).toBe(2)
  expect((await ui.find({ type: 'Text', text: new RegExp(`^fix: ${FIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }))?.props.color).toBe('claude')
  expect(await shows(ui, 'This check read files only')).toBe(true)
  expect(await shows(ui, 'never in the chat')).toBe(true)

  await ui.press({ key: 'key-t' })
  expect(checks.map(argv => argv.includes('--local'))).toEqual([true, false])
  expect(await shows(ui, 'This check read files only')).toBe(false)

  await ui.press({ key: 'connections-b' })
  expect(await ui.find({ key: 'connections-b' })).toBeUndefined()
  expect(await shows(ui, '^No todo list yet|^Nothing left')).toBe(true)
  await ui.unmount()
})

test('a check that does not answer keeps the last rows and says why', async ($, on) => {
  const { ui, state } = await begin($, on)
  await ui.press({ key: 'key-c' })
  state.broken = true
  await ui.press({ key: 'key-t' })
  expect(await shows(ui, '^The connection check did not answer: KeyError: rows$')).toBe(true)
  expect(await shows(ui, '^gh signed in as jdoe$')).toBe(true)
  await ui.unmount()
})

test('with every connection ok the header names none', { options: { login: 'jdoe' } }, async ($, on) => {
  const { ui } = await begin($, on, ROWS.map(one => ({ ...one, status: 'ok', fix: '' })))
  expect(await shows(ui, 'missing \\(c\\)')).toBe(false)
  await ui.unmount()
})
