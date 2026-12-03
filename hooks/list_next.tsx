import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderInput } from 'claude-code'

import type { CurrentStep, Review, RowStep, Todo, TodoFile } from '../types'
import { continuePrompt, practicePrompt } from './review_next'
import { settings } from './settings'
import { asksWork, currentAt } from './steps'

// The list side of the pane: row looks, the tick, the agents of delegated rows, and the drafts of a task.
// Every function that takes $ here is a function declaration, since $ crosses a file only into one.

// A row marks itself done once every step is done.
export const AUTO_DONE = true

// A step of Claude's starts by itself at the tick, so more agents work at once.
// False leaves each such step to g on the Next step page.
export const AUTO_CLAUDE = true

const PANE = 'todos'
// A file of a task's notes folder whose name starts with one of these is a draft the owner may want to see.
const DRAFT_STARTS = ['DRAFT', 'REPLY', 'PR_BODY', 'COMMIT_MSG', 'HANDOFF', 'push_', 'send_', 'check_']
const MOST_DRAFTS = 12
// An agent in one of these states still works, or can be woken to.
const ALIVE = ['pending', 'running', 'waiting', 'idle']
// Claude Code keeps a record of every workflow run that ended, a stopped one included, in its projects folder.
// The pane reads the records there and in the extra folders the transcriptDirs setting names.
// A job of another session is no agent of this one, so a row worked on by one names the job's transcript.
// The job counts as working while that file changed less than this long ago.
// A test run or a wait on a monitor can keep the transcript still for half an hour, and the session that started the job drops the flag when it ends.
const JOB_QUIET_MS = 60 * 60 * 1000

// A sibling cannot read an atom of register.tsx, so each one is declared again here by the same key and shares its value.
const list = atom({ plugin: 'todos', key: 'list' } as const, { items: [] } as TodoFile, { shape: 'list-2' })
const steps = atom({ plugin: 'todos', key: 'steps' } as const, {}, { shape: 'steps-1' })
const idle = atom({ plugin: 'todos', key: 'idle' } as const, [], { shape: 'idle-1' })

// MVP rows come first whatever their rank, since they have absolute priority.
export const openItems = (data: TodoFile) =>
  data.items.filter(item => !item.done && !item.removed).sort((a, b) => Number(!!b.mvp) - Number(!!a.mvp) || a.rank - b.rank)

// An item is named by its task numbers, which stay put while its place in the list moves.
export const ref = (item: Todo) => (item.tasks.length > 0 ? `${item.tasks.join(' ')} (${item.name})` : `"${item.name}"`)

export type RowLook = { tint: 'purple' | 'red' | 'yellow' | 'green' | ''; tail: string }

// Nothing closes a wait step when what it waits for goes wrong, such as tests that turn red.
// So a refresh that ran after the row began to wait, and says the row waits for the owner, is believed over the wait step.
// The same holds once every step is done, since news such as a new review comment comes after the last step.
// A refresh closes the steps that ended before it stamps the file, often in the same second, so that second counts as later.
export const isBack = (item: Todo, step: RowStep | undefined, checkedAt: string | undefined) =>
  !!item.waiting && (step?.kind === 'wait' || step?.kind === 'done') && Date.parse(checkedAt ?? '') >= (Date.parse(step.since ?? '') || 0)

// A row's color and tail: an agent on it first, then the current step of its review, then the flags of the todo file.
export const lookOf = (item: Todo, step: RowStep | undefined, checkedAt?: string): RowLook => {
  if (item.delegated) {
    return { tint: 'purple', tail: 'in progress, agent on it' }
  }
  if (step && step.kind !== 'none' && !isBack(item, step, checkedAt)) {
    return { tint: step.tint, tail: step.text }
  }
  const decisions = item.decisions ?? 0
  if (decisions > 0) {
    return { tint: 'red', tail: `${decisions} ${decisions === 1 ? 'decision' : 'decisions'}` }
  }
  if (item.ready) {
    return { tint: 'green', tail: 'ready to push' }
  }
  return item.waiting ? { tint: 'yellow', tail: 'waiting for you' } : { tint: '', tail: '' }
}

// The rows with nothing for the owner: every step of the review is done, or the review waits.
// Such a row need not be on the list, since the refresh brings it back when needed.
let finished: string[] = []

// The delegated rows whose workflow run was stopped before it wrote its output, each with that run, so no agent works on them any more.
let stopped: { id: string; run: string }[] = []
// The rows whose flag the tick dropped for a stopped run, so the notice says the run stopped and not that it finished.
const dropped = new Set<string>()

// The rows to drop the flag of, read from the last tick, while each still names the run that stopped.
export const stoppedOf = (data: TodoFile) => stopped.filter(one => openItems(data).some(item => item.id === one.id && item.delegated && item.run === one.run))

export const markDropped = (id: string) => {
  dropped.add(id)
}

// A stopped run never writes its output file, so only the record its session keeps tells it from a run still going.
// The output file sits at <tmp>/<project>/<session>/tasks/<task>.output, and the record names that task.
async function hasEnded($: EngineInterface, run: string): Promise<boolean> {
  const parts = /\/([^/]+)\/([^/]+)\/tasks\/([^/]+)\.output$/.exec(run)
  if (!parts) {
    return false
  }
  for (const runs of settings().transcriptDirs) {
    const folder = `${runs}/${parts[1]}/${parts[2]}/workflows`
    const files = (await $.fs.list(folder).catch(() => [])).filter(one => one.name.endsWith('.json'))
    for (const one of files) {
      const record = await $.fs
        .read(`${folder}/${one.name}`)
        .then(text => JSON.parse(text) as { taskId?: string; status?: string })
        .catch(() => undefined)
      if (record?.taskId === parts[3]) {
        return record.status !== 'running'
      }
    }
  }
  return false
}

// With AUTO_DONE off no row ever marks itself done.
// A row an agent works on stays, and so does one the owner brought back with u.
// That row carries kept in the todo file, so no other session and no restart settles it again.
export const autoDone = (data: TodoFile) =>
  AUTO_DONE
    ? openItems(data)
        .filter(item => !item.delegated && !item.kept && finished.includes(item.id))
        .map(item => item.id)
    : []

// The step of Claude's the review at this path is on: the prompt g sends for it, a key so the tick starts it once, and a label for the toast.
// A run step ready to run, a send, a wait and an open decision stay the owner's, and an optional step is never the current one.
export const claudeTurn = (data: Review, current: CurrentStep, path: string, isOn = AUTO_CLAUDE) => {
  if (!isOn) {
    return undefined
  }
  if (current.kind === 'claude') {
    // Answers are keyed with their times, so an answer the owner changes starts Claude again.
    const answers = (data.decisions ?? []).filter(asksWork).map(one => `${one.id}@${one.answer?.at ?? ''}`)
    return {
      key: current.step ? `${path} claude:${current.step.id}` : `${path} answers:${answers.join(' ')}`,
      label: current.step?.label ?? 'your answers',
      text: continuePrompt(data.task, path, current.why, current.step?.label ?? ''),
    }
  }
  // A push that only review.py refuses (proof, texts, a check that stops) waits for the owner's g, since its fix can be a rebase or a question.
  if (current.kind === 'run' && !current.isRunnable && !current.isGated) {
    return { key: `${path} run:${current.step.id}`, label: `practice run for ${current.step.label}`, text: practicePrompt(data.task, path, current.step, current.why) }
  }
  return undefined
}

// Reads the review file of each open row and keeps its current step for the row tail.
// The review code calls it right after each of its own writes, so the tail never waits for the tick.
export async function refreshSteps($: EngineInterface): Promise<void> {
  const data = await read($, list)
  const rows = openItems(data).filter(item => item.review)
  const found = await Promise.all(rows.map(async item => ({ item, at: await currentAt($, item.review ?? '') })))
  const known = found.flatMap(one => (one.at ? [{ item: one.item, at: one.at }] : []))
  const next: Record<string, RowStep> = Object.fromEntries(known.map(one => [one.item.id, one.at.row]))
  // A row leaves once every step is done, or while it waits, unless a later refresh says it waits for the owner.
  const leaves = (one: (typeof known)[number]) => (one.at.current.kind === 'done' || one.at.current.kind === 'wait') && !isBack(one.item, one.at.row, data.checkedAt)
  finished = known.filter(leaves).map(one => one.item.id)
  if (JSON.stringify(next) !== JSON.stringify(await read($, steps))) {
    await update($, steps, () => next)
  }
}

// A terminal that shows no notification still gets the line as a toast.
async function tell($: EngineInterface, text: string, key: string): Promise<void> {
  const sent = await $.ui.notify(text, { title: 'Todos', key }).catch(() => ({ isSent: false }))
  if (!sent.isSent) {
    $.ui.toast(text)
  }
}

// Each row's color and agent flag as the last tick saw them, so the next one tells what changed.
let before: Map<string, { tint: string; delegated: boolean }> | undefined
// The delegated rows for which the last tick saw no agent.
let unseenLast: string[] = []
let isWatching = false

// The tick: reads every row's current step, looks for the agents of delegated rows, and tells the owner what changed.
// The first load passes isFirst, since nothing changed yet.
export async function watchRows($: EngineInterface, isFirst: boolean): Promise<void> {
  if (isWatching) {
    return
  }
  isWatching = true
  try {
    await refreshSteps($)
    const data = await read($, list)
    const all = await read($, steps)
    const open = openItems(data)

    // A workflow's agents and another session's are not listed, so a missing agent is only a hint and the flag stays.
    const busy = open.filter(item => item.delegated && item.tasks.length > 0)
    const agents = busy.length > 0 ? await $.agent.list().catch(() => []) : []
    const alive = agents.filter(agent => ALIVE.includes(agent.status)).map(agent => agent.description ?? '')
    // A row worked on by a workflow names the run's output file, which the engine leaves empty until the run ends.
    // A stopped run leaves it empty for good, so its record decides.
    const running: string[] = []
    const ended: { id: string; run: string }[] = []
    for (const item of busy) {
      if (item.run?.endsWith('.jsonl')) {
        const stat = await $.fs.stat(item.run).catch(() => undefined)
        if (stat && (await $.clock.now()) - stat.mtimeMs < JOB_QUIET_MS) {
          running.push(item.id)
        }
      } else if (item.run && (await $.fs.read(item.run).catch(() => undefined)) === '') {
        if (await hasEnded($, item.run)) {
          ended.push({ id: item.id, run: item.run })
        } else {
          running.push(item.id)
        }
      }
    }
    stopped = ended
    // A row delegated again whose run goes on ends with the usual notice.
    for (const id of running) {
      dropped.delete(id)
    }
    const unseen = busy
      .filter(item => !running.includes(item.id) && !item.tasks.some(task => alive.some(text => text.includes(task))))
      .map(item => item.id)
    const twice = isFirst ? [] : unseen.filter(id => unseenLast.includes(id))
    unseenLast = isFirst ? [] : unseen
    if (JSON.stringify(twice) !== JSON.stringify(await read($, idle))) {
      await update($, idle, () => twice)
    }

    const now = new Map(data.items.map(item => [item.id, { tint: open.includes(item) ? lookOf(item, all[item.id], data.checkedAt).tint : '', delegated: !!item.delegated }]))
    // Every session runs this tick, so only one that shows the pane speaks, never one whose pane waits undrawn.
    const isShown = (await $.ui.panes().catch(() => [])).some(pane => pane.id === PANE && pane.isPlaced && pane.isShown)
    if (!isFirst && before && before.size > 0 && isShown) {
      for (const item of data.items) {
        const was = before.get(item.id)
        const is = now.get(item.id)
        if (is?.tint === 'red' && was?.tint !== 'red') {
          await tell($, `${ref(item)} needs your decision`, `todos-red-${item.id}`)
        } else if (was?.delegated && !is?.delegated) {
          const isDropped = dropped.delete(item.id)
          await tell($, isDropped ? `${ref(item)}: its run was stopped, so no agent works on it now` : `${ref(item)}: the agent finished`, `todos-agent-${item.id}`)
        }
      }
    }
    before = now
  } finally {
    isWatching = false
  }
}

// The files of each task's notes folder that look like drafts, newest first.
export async function draftsOf($: EngineInterface, tasks: string[]): Promise<string[]> {
  const found = await Promise.all(
    tasks.map(async task => {
      const dir = `${settings().notesDir}/task-${task}`
      const entries = await $.fs.list(dir).catch(() => [])
      return entries.filter(one => one.kind === 'file' && DRAFT_STARTS.some(start => one.name.startsWith(start))).map(one => ({ path: `${dir}/${one.name}`, at: one.mtimeMs }))
    }),
  )
  return found
    .flat()
    .sort((a, b) => b.at - a.at)
    .slice(0, MOST_DRAFTS)
    .map(one => one.path)
}

export type NoReviewPage = { item: Todo; drafts: string[]; hold: unknown; onWrite: () => void; onBack: () => void }

// The "no review yet" page, drawn in place of the list.
// The focus sits on b, so Enter can only go back.
export async function drawNoReview($: EngineInterface, e: RenderInput<'Pane'>, page: NoReviewPage) {
  const { Box, Text, Button } = $.ui.resolve(e)
  const { item, drafts } = page
  return (
    <Box flexDirection="column" gap={1}>
      {page.hold}
      <Text bold wrap="wrap">
        {item.tasks.length > 0 ? item.tasks.join(' ') : item.name} · no review page yet (older hand-over)
      </Text>
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        <Button key="noreview-g" hotkey="g" plain label="ask Claude to write the review from the notes" onPress={page.onWrite} />
        <Button key="noreview-b" hotkey="b" plain autoFocus label="back to the list" onPress={page.onBack} />
      </Box>
      <Box flexDirection="column">
        <Text bold wrap="wrap">{item.name}</Text>
        <Text wrap="wrap">{item.action}</Text>
        {item.details && <Text dimColor wrap="wrap">{item.details}</Text>}
      </Box>
      <Box flexDirection="column">
        <Text>{drafts.length === 0 ? 'Drafts found: none' : 'Drafts found:'}</Text>
        {drafts.map(path => (
          <Text key={`draft-${path}`} dimColor wrap="wrap">
            {path.startsWith(`${settings().notesDir}/`) ? path.slice(settings().notesDir.length + 1) : path}
          </Text>
        ))}
      </Box>
      <Text dimColor wrap="wrap">Claude only reads the notes: nothing is sent and the task is not reworked.</Text>
    </Box>
  )
}
