import { expect, test } from 'claude-code/testing'

import { mount, shows, start } from './kit'

// Leaves out the hooks a test answers itself, since a name takes one hook only.
const without = (on: any, names: string[]) => (name: string, ...rest: unknown[]) => (names.includes(name) ? undefined : on(name, ...rest))

// The pane on a machine that has nothing yet: no todo list, no candidates, no project and no login.
// Each empty place says what fills it, and none of them stops the pane.

test('a fresh machine: the list says how to build it, and the candidates say where the project id goes', async ($, on) => {
  await start($, on)
  const ui = await mount($)
  expect((await ui.find({ type: 'Text', text: /^todos$/ }))?.props.bold).toBe(true)
  expect(await shows(ui, '^ · set your login in /config$')).toBe(true)
  expect(await shows(ui, '^No todo list yet. r builds it from your open pull requests and odoo.com tasks.$')).toBe(true)
  expect(await shows(ui, '^0 possibly to do$')).toBe(true)
  expect(await shows(ui, '^Set your odoo.com project id in /config to list the tasks nobody took yet.$')).toBe(true)
  await ui.unmount()
})

test('with a project id the empty candidates say that r looks for them', { options: { project: 7, login: 'jdoe' } }, async ($, on) => {
  await start($, on)
  const ui = await mount($)
  expect(await shows(ui, '^r looks for approved RD Spec tasks without an assignee.$')).toBe(true)
  expect(await shows(ui, 'project id')).toBe(false)
  await ui.unmount()
})

test('the header counts every connection the check found missing or failed', async ($, on) => {
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/plugin/todos' } }))
  on('env.set', () => ({ value: {} }))
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => {
    const rows = [
      { name: 'odoo.com', status: 'missing', details: '', fix: 'a' },
      { name: 'GitHub', status: 'failed', details: '', fix: 'b' },
      { name: 'Chrome', status: 'ok', details: '', fix: '' },
    ]
    const answer = e.argv[3]?.endsWith('/tools/connections.py') ? JSON.stringify({ tested: '10:00', full: false, rows }) : ''
    return { value: { exitCode: 0, stdout: answer, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await start($, without(on, ['process.run']))
  const ui = await mount($)
  expect(await shows(ui, '^ · 2 connections missing \\(c\\)$')).toBe(true)
  await ui.unmount()
})
