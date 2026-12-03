import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderChildren, RenderInput } from 'claude-code'

import type { Connection, Connections } from '../types'
import { settings } from './settings'

// The connections the kit needs: odoo.com, GitHub, each Odoo checkout with its push remote, and the programs it runs that a plain Linux lacks.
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

// A rule across a table of the given width, with the junction where a column line crosses it, so the rows read as a table.
export const tableRule = (width: number, columns: number[], junction: string) =>
  Array.from({ length: Math.max(width, 1) }, (_, at) => (columns.includes(at) ? junction : '─')).join('')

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

// The view: a table of the connections, like the list, with a fix line in the accent under the details of each that is not ok, and where the settings live.
// The focus sits on back, so Enter can only go back.
export async function drawConnections($: EngineInterface, e: RenderInput<'Pane'>, page: ConnectionsPage) {
  const { Box, Text, Button } = $.ui.resolve(e)
  const data = await read($, connections)
  const isTesting = await read($, testingConnections)
  const width = Math.min(e.props.bodyColumns, 140)
  // Each column is as wide as its header or its widest value, and a gap sits on each side of a column line.
  const nameWidth = Math.max(...data.rows.map(one => one.name.length), 'connection'.length)
  const statusWidth = Math.max(...data.rows.map(one => one.status.length), 'status'.length)
  const bars = [nameWidth + 1, nameWidth + 3 + statusWidth + 1]
  const header = `${'connection'.padEnd(nameWidth)}   ${'status'.padEnd(statusWidth)}   details`
  return (
    <Box flexDirection="column" width={width}>
      {page.hold}
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        {isTesting ? <Text dimColor>testing…</Text> : data.tested !== '' && <Text dimColor>tested {data.tested}</Text>}
        <Button key="key-t" hotkey="t" plain label="test again" onPress={page.onTest} />
        <Button key="connections-b" hotkey="b" plain autoFocus label="back" onPress={page.onBack} />
      </Box>
      {data.rows.length === 0 && <Text dimColor>{isTesting ? 'Checking the connections…' : 'No check yet: t runs it.'}</Text>}
      {data.rows.length > 0 && (
        <Box flexDirection="column">
          <Text dimColor wrap="clip">
            {header}
          </Text>
          <Text dimColor wrap="clip">
            {tableRule(width, bars, '┬')}
          </Text>
          {data.rows.flatMap((one, at) => {
            const hasFix = one.status !== 'ok' && one.fix !== ''
            // A column line runs down the details and the fix line, as far as neither wraps.
            const bar = () => <Text dimColor>{hasFix ? '│\n│' : '│'}</Text>
            return [
              <Box key={`conn-${one.name}`} flexDirection="row" gap={1}>
                <Box width={nameWidth} flexShrink={0}>
                  <Text>{one.name}</Text>
                </Box>
                {bar()}
                <Box width={statusWidth} flexShrink={0}>
                  {one.status === 'ok' ? <Text dimColor>ok</Text> : <Text color={ACCENT}>{one.status}</Text>}
                </Box>
                {bar()}
                <Box flexDirection="column" flexGrow={1} flexShrink={1}>
                  <Text dimColor wrap="wrap">
                    {one.details}
                  </Text>
                  {hasFix && (
                    <Text color={ACCENT} wrap="wrap">
                      fix: {one.fix}
                    </Text>
                  )}
                </Box>
              </Box>,
              <Text key={`conn-rule-${one.name}`} dimColor wrap="clip">
                {tableRule(width, bars, at === data.rows.length - 1 ? '┴' : '┼')}
              </Text>,
            ]
          })}
        </Box>
      )}
      {data.error !== '' && <Text color={ACCENT}>{data.error}</Text>}
    </Box>
  )
}
