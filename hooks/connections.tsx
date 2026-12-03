import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderChildren, RenderInput } from 'claude-code'

import type { Connection, Connections } from '../types'
import { settings, tilde } from './settings'

// The five connections the kit needs: odoo.com, GitHub, the git remotes, the repos folder and Chrome.
// tools/connections.py checks them, and this file keeps its last answer and draws it.

const NO_CONNECTIONS: Connections = { rows: [], tested: '', full: false, error: '' }
const connections = atom({ plugin: 'todos', key: 'connections' } as const, NO_CONNECTIONS, { shape: 'connections-1' })
// Whether the connections view stands in place of the list.
const showConnections = atom({ plugin: 'todos', key: 'showConnections' } as const, false)
// Whether a check runs now, so t does not start a second one.
const testingConnections = atom({ plugin: 'todos', key: 'testingConnections' } as const, false)

// The one colour of what needs the person.
const ACCENT = 'claude'
// The local check reads files and runs version commands only, and the full one also calls odoo.com, GitHub and Chrome.
const LOCAL_MS = 20000
const FULL_MS = 120000

export const missingOf = (data: Connections) => data.rows.filter(one => one.status !== 'ok').length

const isConnection = (value: unknown): value is Connection => {
  const one = value as Connection
  return typeof one?.name === 'string' && typeof one.status === 'string' && typeof one.details === 'string' && typeof one.fix === 'string'
}

// Runs the check and keeps its answer; a check that fails keeps the rows of the last one and says why.
export async function checkConnections($: EngineInterface, full: boolean): Promise<void> {
  if (await read($, testingConnections)) {
    return
  }
  await update($, testingConnections, () => true)
  const argv = ['python3', '-I', '-B', `${settings().root}/tools/connections.py`, '--json', ...(full ? [] : ['--local'])]
  const result = await $.process
    .run(argv, { timeoutMs: full ? FULL_MS : LOCAL_MS })
    .catch((reason: unknown) => ({ exitCode: -1, stdout: '', stderr: String(reason) }))
  const answer = (() => {
    try {
      const data = JSON.parse(result.stdout) as { rows?: unknown[]; tested?: unknown }
      const rows = (data.rows ?? []).filter(isConnection)
      return rows.length > 0 ? { rows, tested: String(data.tested ?? ''), full, error: '' } : undefined
    } catch {
      return undefined
    }
  })()
  const why = (result.stderr.trim() || `exit ${result.exitCode}`).split('\n').slice(-1)[0] ?? ''
  await update($, connections, cur => answer ?? { ...cur, error: `The connection check did not answer: ${why}` })
  await update($, testingConnections, () => false)
}

export type ConnectionsPage = { hold: RenderChildren; onBack: () => void; onTest: () => void }

// The view: one row per connection, a fix line in the accent under each row that is not ok, and where the settings live.
// The focus sits on back, so Enter can only go back.
export async function drawConnections($: EngineInterface, e: RenderInput<'Pane'>, page: ConnectionsPage) {
  const { Box, Text, Button } = $.ui.resolve(e)
  const data = await read($, connections)
  const isTesting = await read($, testingConnections)
  const s = settings()
  const nameWidth = Math.max(...data.rows.map(one => one.name.length), 'repos folder'.length) + 2
  return (
    <Box flexDirection="column" width={Math.min(e.props.bodyColumns, 140)}>
      {page.hold}
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        <Text>
          {s.login !== '' && (
            <Text bold color={ACCENT}>
              {s.login}
            </Text>
          )}
          {s.login !== '' ? <Text dimColor> · todos · connections</Text> : <Text bold>todos · connections</Text>}
        </Text>
        {isTesting ? <Text dimColor>testing…</Text> : data.tested !== '' && <Text dimColor>tested {data.tested}</Text>}
        <Button key="key-t" hotkey="t" plain label="test again" onPress={page.onTest} />
        <Button key="connections-b" hotkey="b" plain autoFocus label="back" onPress={page.onBack} />
      </Box>
      {data.rows.length === 0 && <Text dimColor>{isTesting ? 'Checking the connections…' : 'No check yet: t runs it.'}</Text>}
      {data.rows.map(one => (
        <Box key={`conn-${one.name}`} flexDirection="column">
          <Box flexDirection="row">
            <Box width={nameWidth} flexShrink={0}>
              <Text>{one.name}</Text>
            </Box>
            <Box width={9} flexShrink={0}>
              {one.status === 'ok' ? <Text dimColor>ok</Text> : <Text color={ACCENT}>{one.status}</Text>}
            </Box>
            <Box flexGrow={1} flexShrink={1}>
              <Text dimColor wrap="wrap">
                {one.details}
              </Text>
            </Box>
          </Box>
          {one.status !== 'ok' && one.fix !== '' && (
            <Box paddingLeft={nameWidth}>
              <Text color={ACCENT} wrap="wrap">
                fix: {one.fix}
              </Text>
            </Box>
          )}
        </Box>
      ))}
      {data.error !== '' && <Text color={ACCENT}>{data.error}</Text>}
      {data.rows.length > 0 && !data.full && <Text dimColor>This check read files only; t also calls odoo.com, GitHub and Chrome.</Text>}
      <Text dimColor wrap="wrap">
        Settings: /config (login, repos folder, project) and {tilde(s.settingsFile)}, read at each start and copied for the scripts to {tilde(s.mirrorPath)}. The odoo.com key stays in ~/.config/odoo-tasks/credentials.json, never in the chat.
      </Text>
    </Box>
  )
}
