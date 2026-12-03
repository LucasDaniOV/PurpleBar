import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput, Timer } from 'claude-code'

import { checkConnections, drawConnections, missingOf, tableRule } from './connections'
import { AUTO_CLAUDE, autoDone, claudeTurn, draftsOf, drawNoReview, isBack, lookOf, markDropped, openItems, ref, refreshSteps, stoppedOf, watchRows } from './list_next'
import type { Candidate, CandidateFile, CurrentStep, Review, ReviewAsk, ReviewChat, ReviewDecision, ReviewMedia, ReviewStep, ReviewView, RowStep, RunProof, RunStep, SendStep, Todo, TodoFile } from '../types'
import { WIDE, answerOf, changePrompt, continuePrompt, copyText, drawNext, offerLine, practicePrompt, roundPrompt, runLine, skillLines, stepKey, stepsPrompt, withMark } from './review_next'
import type { Mix } from './settings'
import { expandPath, loadSettings, named, rulesSection, settings, taskUrl, tilde, useOptions } from './settings'
import { asksWork, blockOf, countSends, currentAt, currentOf, isFallback, laterOf, practiceHash, proofOf, sendLine, stepsOf, tailOf, workOf } from './steps'

const PANE = 'todos'
// The todo list, in the notes folder of the settings.
const todoFile = () => `${settings().notesDir}/todos.json`
const EMPTY: TodoFile = { items: [] }
// Tasks nobody took yet, listed under the todos by tools/candidates_refresh.py of the kit.
const candFile = () => `${settings().notesDir}/candidates.json`
const candScript = () => `${settings().root}/tools/candidates_refresh.py`
const CAND_EMPTY: CandidateFile = { items: [] }
const NO_REVIEW: ReviewView = { item: '', path: '', task: '', page: '', mode: '', media: 0, paused: false, note: '', stamp: 0 }
// A possible task's key in the cursor and the menus starts with this, so it never meets a todo id.
const C = 'c:'
// The theme's merged color is purple in every theme, so a row an agent works on stands out.
const PURPLE = 'merged'
// A row where only the owner's push is left is green, unless an agent still works on it.
const GREEN = 'success'
// A row the agents finished that needs more from the owner than a push, such as a decision or a message, is yellow.
const YELLOW = 'warning'
// A row whose review still has open decisions is stuck on the owner, so it is red over green and yellow.
const RED = 'error'
// The review pane heads its sections in the theme's blue, and what the owner runs or Claude says in its orange.
// A row's look names its color, and this gives the theme key for it.
const TINTS: Record<string, string | undefined> = { purple: PURPLE, red: RED, yellow: YELLOW, green: GREEN }
const BLUE = 'suggestion'
const ORANGE = 'claude'
// The one colour of what needs the person, such as a missing connection, and of the login in the header.
const ACCENT = ORANGE
// An estimate asked over an hour ago never landed, so its row stops being purple and e asks for it again.
const ESTIMATE_TIMEOUT_MS = 60 * 60 * 1000
// The estimate's agent readiness in the words of the agent column, which shows ? before an estimate.
const READY = new Map([
  ['ready', 'yes'],
  ['needs-clarification', 'after PO'],
  ['human-first', 'no'],
])

// Change a tag when the fields of its value change.
const list = atom({ plugin: 'todos', key: 'list' } as const, EMPTY, { shape: 'list-2' })
const cands = atom({ plugin: 'todos', key: 'cands' } as const, CAND_EMPTY, { shape: 'cands-2' })
const history = atom({ plugin: 'todos', key: 'history' } as const, [], { shape: 'history-1' })
const error = atom({ plugin: 'todos', key: 'error' } as const, '')
const cursor = atom({ plugin: 'todos', key: 'cursor' } as const, '')
const expanded = atom({ plugin: 'todos', key: 'expanded' } as const, '')
const choosing = atom({ plugin: 'todos', key: 'choosing' } as const, '')
const picking = atom({ plugin: 'todos', key: 'picking' } as const, '')
const writing = atom({ plugin: 'todos', key: 'writing' } as const, '')
const refreshing = atom({ plugin: 'todos', key: 'refreshing' } as const, '')
const candRefreshing = atom({ plugin: 'todos', key: 'candRefreshing' } as const, '')
const reviewing = atom({ plugin: 'todos', key: 'review' } as const, NO_REVIEW, { shape: 'review-3' })
const asks = atom({ plugin: 'todos', key: 'asks' } as const, {}, { shape: 'asks-2' })
const noReview = atom({ plugin: 'todos', key: 'noReview' } as const, '')
const steps = atom({ plugin: 'todos', key: 'steps' } as const, {}, { shape: 'steps-1' })
const idle = atom({ plugin: 'todos', key: 'idle' } as const, [], { shape: 'idle-1' })
const drawingLogo = atom({ plugin: 'todos', key: 'drawingLogo' } as const, false)
// The same two atoms as in connections.tsx, since a file reads only the atoms it declares.
const connections = atom({ plugin: 'todos', key: 'connections' } as const, { rows: [], tested: '', full: false, error: '' }, { shape: 'connections-1' })
const showConnections = atom({ plugin: 'todos', key: 'showConnections' } as const, false)

// The models a hand-over can run on, picked after choice 2, come from the mixes setting: the lead first, then its helper agents.
// A mix may carry a note, which the brief gives right under its line.

const refreshPrompt = () =>
  [
    'From the todos pane: refresh the todo list: recheck every item and look for new ones.',
    `Run python3 ${named('tools/todos_refresh.py')}, edit ${tilde(settings().notesDir)}/todos_next.json, then write it with ${named('tools/todos_merge.py')}.`,
    `When what the review of a row waits for has happened (the tests are green, the pull request is merged, the reviewer answered), close that step with python3 ${named('tools/review/review.py')} done <task> <id of the wait step>.`,
    'An action says the step in words and never holds a line to run.',
    'A row the pane took off the list while it waited comes back when its wait ended or its news needs the owner: set done to false, and waiting to true when it needs the owner.',
    ...skillLines(),
  ].join('\n')

// Each refresh stamps the file, so a new stamp means the refresh landed.
const stamp = (data: TodoFile) => data.checkedAt ?? data.checked ?? 'none'

type Flags = Pick<Todo, 'done' | 'removed' | 'delegated' | 'decisions' | 'kept' | 'started' | 'run'>
type CandFlags = Pick<Candidate, 'removed' | 'estimating'>

const isEstimating = (cand: Candidate, now: number) => !!cand.estimating && now - Date.parse(cand.estimating) < ESTIMATE_TIMEOUT_MS

const parse = (text: string): TodoFile | undefined => {
  try {
    const data = JSON.parse(text)
    return Array.isArray(data?.items) ? (data as TodoFile) : undefined
  } catch {
    return undefined
  }
}

const parseCands = (text: string): CandidateFile | undefined => {
  try {
    const data = JSON.parse(text)
    return Array.isArray(data?.items) ? (data as CandidateFile) : undefined
  } catch {
    return undefined
  }
}

// The script already lists the most urgent first.
const openCands = (data: CandidateFile) => data.items.filter(cand => !cand.removed)

// One cursor walks the todos, then the possible tasks under them.
const keysOf = (data: TodoFile, candData: CandidateFile) => [...openItems(data).map(item => item.id), ...openCands(candData).map(cand => C + cand.id)]

// The selected row falls back to the first one once its own has left the list.
const current = (keys: string[], key: string) => (keys.includes(key) ? key : (keys[0] ?? ''))

const allKeys = async ($: EngineInterface) => keysOf(await read($, list), await read($, cands))

let seenText = ''
let seenCandText = ''
// Whether the todo file was there at the last read, so a fresh install says how to make it.
let hasFile = false
// The draft files found for the row whose "no review yet" page is shown.
let drafts: string[] = []

// The file is the source of truth, so a new sweep only rewrites it.
const load = async ($: EngineInterface) => {
  const text = await $.fs.read(todoFile()).catch(() => undefined)
  hasFile = text !== undefined
  if (text === undefined || text === seenText) {
    return
  }
  seenText = text
  const data = parse(text)
  await update($, error, () => (data ? '' : `Cannot read ${todoFile()}.`))
  if (data) {
    await update($, list, () => data)
  }
}

const loadCands = async ($: EngineInterface) => {
  const text = await $.fs.read(candFile()).catch(() => undefined)
  if (text === undefined || text === seenCandText) {
    return
  }
  seenCandText = text
  const data = parseCands(text)
  if (data) {
    await update($, cands, () => data)
  }
}

// Claude edits the file too, so a flag lands on the file as it is now, not on the last poll.
// isFree, when given, checks the row as the file holds it now, and a row that is missing or not free leaves the file as it is.
const setFlags = async ($: EngineInterface, id: string, flags: Flags, isFree?: (item: Todo) => boolean) => {
  const text = await $.fs.read(todoFile()).catch(() => undefined)
  const disk = text === undefined ? await read($, list) : parse(text)
  if (!disk) {
    await update($, error, () => `Cannot read ${todoFile()}, so nothing was saved.`)
    return false
  }
  if (isFree && !disk.items.some(item => item.id === id && isFree(item))) {
    return false
  }
  const saved = { ...disk, items: disk.items.map(item => (item.id === id ? { ...item, ...flags } : item)) }
  seenText = JSON.stringify(saved, null, 1) + '\n'
  await $.fs.write(todoFile(), seenText)
  await update($, error, () => '')
  await update($, list, () => saved)
  // An answer given in the review changes the row's current step, so the tail is read again at once.
  if (flags.decisions !== undefined) {
    await refreshSteps($)
  }
  return true
}

// The refresh script keeps these flags, so they survive the next refresh.
// A removed id also goes to removedIds, which the script keeps after the task left the list.
const setCandFlags = async ($: EngineInterface, ids: string[], flags: CandFlags) => {
  const text = await $.fs.read(candFile()).catch(() => undefined)
  const disk = text === undefined ? await read($, cands) : parseCands(text)
  if (!disk) {
    $.ui.toast(`Cannot read ${candFile()}, so nothing was saved.`)
    return false
  }
  const kept = (disk.removedIds ?? []).filter(one => !ids.includes(one))
  const saved = {
    ...disk,
    ...(flags.removed === undefined ? {} : { removedIds: flags.removed ? [...kept, ...ids] : kept }),
    items: disk.items.map(cand => (ids.includes(cand.id) ? { ...cand, ...flags } : cand)),
  }
  seenCandText = JSON.stringify(saved, null, 1) + '\n'
  await $.fs.write(candFile(), seenCandText)
  await update($, cands, () => saved)
  return true
}

// Brings the whole row into view, or at least its button when the row cannot be targeted.
const reveal = async ($: EngineInterface, id: string) => {
  const moved = await $.ui.scroll({ to: { key: `row-${id}` }, in: PANE }).catch(() => undefined)
  if (!moved || 'deny' in moved) {
    await $.ui.scroll({ to: { key: id }, in: PANE }).catch(() => undefined)
  }
}

const select = async ($: EngineInterface, id: string) => {
  if (!id) {
    return
  }
  await update($, cursor, () => id)
  await $.ui.focus({ requestId: PANE, key: id }).catch(() => undefined)
  await reveal($, id)
}

const move = async ($: EngineInterface, step: number) => {
  await update($, choosing, () => '')
  await update($, picking, () => '')
  await update($, writing, () => '')
  const keys = await allKeys($)
  if (keys.length === 0) {
    return
  }
  const at = keys.indexOf(current(keys, await read($, cursor)))
  const to = Math.min(keys.length - 1, Math.max(0, at + step))
  await select($, keys[to] ?? '')
}

// x opens the choices under the selected row, and a second x closes them or the model choice.
const choose = async ($: EngineInterface) => {
  const id = current(await allKeys($), await read($, cursor))
  if (!id) {
    return
  }
  await update($, writing, () => '')
  if ((await read($, picking)) !== '') {
    await update($, picking, () => '')
    return
  }
  await update($, choosing, cur => (cur === id ? '' : id))
  await reveal($, id)
}

// Undo covers what was settled since the pane opened, so closing the pane forgets it, and the review shown in it.
const forget = async ($: EngineInterface) => {
  stopFrames()
  await update($, history, () => [])
  await update($, choosing, () => '')
  await update($, picking, () => '')
  await update($, writing, () => '')
  await update($, refreshing, () => '')
  await update($, reviewing, () => NO_REVIEW)
  await update($, noReview, () => '')
}

// The pane runs the script itself, so the possible tasks refresh even while the chat is busy.
const refreshCands = async ($: EngineInterface) => {
  await update($, candRefreshing, () => 'running')
  const result = await $.process
    .run(['python3', '-I', '-B', candScript()], { timeoutMs: 120000 })
    .catch((reason: unknown) => ({ exitCode: -1, stdout: '', stderr: String(reason) }))
  await loadCands($)
  await update($, candRefreshing, () => '')
  if (result.exitCode !== 0) {
    // An odoo.com fault prints the server's whole traceback on one line with escaped newlines.
    // Its cause is the last part of that line.
    const last =
      (result.stderr || result.stdout)
        .split(/\n|\\n/)
        .map(line => line.replace(/'>$/, '').trim())
        .filter(Boolean)
        .pop() ?? ''
    $.ui.toast(`Possible tasks not refreshed: ${last}`)
  }
}

// r refreshes both lists: Claude the todos, the script the possible tasks.
// The header says so until the todo file carries a new stamp.
const refresh = async ($: EngineInterface) => {
  void refreshCands($)
  await load($)
  const mark = stamp(await read($, list))
  await update($, refreshing, () => mark)
  const result = await $.prompt.submit({ text: refreshPrompt() }).catch((reason: unknown) => ({ drop: String(reason) }))
  if (result.drop !== undefined) {
    await update($, refreshing, () => '')
    $.ui.toast(`Not refreshed: ${result.drop}`)
  }
}

// The row after this one keeps the cursor once this one leaves the list.
const nextKey = (keys: string[], key: string) => {
  const at = keys.indexOf(key)
  return keys[at + 1] ?? keys[at - 1] ?? ''
}

// Done or not needed: the row leaves the list, and u brings it back.
// A row that marks itself done may not be the selected one, and then the cursor and the open choices stay where they are.
const settle = async ($: EngineInterface, id: string, flags: Flags) => {
  await update($, choosing, cur => (cur === id ? '' : cur))
  const keys = await allKeys($)
  if (!keys.includes(id)) {
    return false
  }
  const at = current(keys, await read($, cursor))
  if (!(await setFlags($, id, flags))) {
    return false
  }
  await update($, history, ids => [...ids.filter(one => one !== id), id].slice(-50))
  if (at === id) {
    await select($, nextKey(keys, id))
  }
  return true
}

// A pane opened unasked on a narrow terminal is listed too, but waits undrawn, so it must be placed and shown.
const isShownHere = async ($: EngineInterface) => (await $.ui.panes().catch(() => [])).some(pane => pane.id === PANE && pane.isPlaced && pane.isShown)

// A row with nothing for the owner marks itself done, through the same path as x then 1.
// Every session runs the tick, so only one that shows the pane settles a row, and its u can bring the row back.
const settleFinished = async ($: EngineInterface) => {
  if (!(await isShownHere($))) {
    return
  }
  const kinds = await read($, steps)
  for (const id of autoDone(await read($, list))) {
    const item = (await read($, list)).items.find(one => one.id === id)
    if (item && (await settle($, id, { done: true }))) {
      $.ui.toast(`${ref(item)}: ${kinds[id]?.kind === 'wait' ? 'nothing for you now' : 'every step is done'}, so it left the list. u brings it back.`)
    }
  }
}

// A row whose workflow run was stopped has no agent on it, so it drops the flag and the run.
// The step the run was on counts as started, so only g starts it again.
const dropStopped = async ($: EngineInterface) => {
  for (const { id, run } of stoppedOf(await read($, list))) {
    const item = (await read($, list)).items.find(one => one.id === id)
    if (!item) {
      continue
    }
    const path = item.review ? expandPath(item.review) : ''
    const data = path !== '' ? (await loadReview($, path)).data : undefined
    const turn = data ? claudeTurn(data, (await stepNow($, data)).now, path) : undefined
    const started = turn ? { key: turn.key, by: 'stopped run' } : item.started
    if (await setFlags($, id, { delegated: false, run: undefined, started }, one => !!one.delegated && one.run === run)) {
      markDropped(id)
    }
  }
}

// The file first, so the steps, the agents and the notifications are read for the rows as they are now.
const tick = async ($: EngineInterface, isFirst: boolean) => {
  await load($)
  await watchRows($, isFirst)
  await dropStopped($)
  await settleFinished($)
  // A hot reload runs the first tick with the pane already shown, so steps of Claude's start on the 15 s tick only.
  if (!isFirst) {
    await startClaude($)
  }
  const shown = await read($, noReview)
  if (shown !== '' && !openItems(await read($, list)).some(item => item.id === shown)) {
    await update($, noReview, () => '')
  }
}

// Not interested: the possible task leaves the list until u brings it back.
const dismiss = async ($: EngineInterface, key: string) => {
  await update($, choosing, () => '')
  const keys = await allKeys($)
  if (!keys.includes(key)) {
    return
  }
  if (!(await setCandFlags($, [key.slice(C.length)], { removed: true }))) {
    return
  }
  await update($, history, ids => [...ids.filter(one => one !== key), key].slice(-50))
  await select($, nextKey(keys, key))
}

// The item as Claude reads it in the chat.
const describe = (item: Todo) => [
  `Item ${item.id}: ${item.name}.`,
  item.tasks.length > 0 ? `Tasks: ${item.tasks.join(' ')}.` : '',
  item.prs.length > 0 ? `PRs: ${item.prs.join(' ')}.` : '',
  `Action: ${item.action}`,
  item.details ? `Details: ${item.details}` : '',
  (item.links ?? []).length > 0 ? `Links: ${(item.links ?? []).join(' ')}` : '',
]

// A possible task as Claude reads it in the chat.
const describeCand = (cand: Candidate) => [
  `Task ${cand.id}: ${cand.name}.`,
  `Priority ${cand.priority}, created ${cand.created}${cand.tags.length > 0 ? `, tags ${cand.tags.join(', ')}` : ''}.`,
  cand.estimatedAt ? `Estimate of ${cand.estimatedAt}: difficulty ${cand.difficulty ?? 'none'}. ${cand.estimate ?? ''}`.trim() : 'Not estimated yet.',
  `Link: ${taskUrl(cand.id)}`,
]

const candRef = (cand: Candidate) => `${cand.id} (${cand.name})`

// Claude reads this in the chat and hands the item to a background subagent on the models picked.
// The press of x then 2 is the person's ask for this one hand-over, which the workflow line names.
const HOW_LINE = 'How: run the todos:handover workflow with the args the todos:pane skill lists; without the Workflow tool, run its phases as plain background agents, as the skill\'s fallback says.'
const brief = (item: Todo, model: Mix) =>
  [
    `From the todos pane: do todo ${ref(item)} yourself in a background subagent, then report here.`,
    `Models: ${model.line}`,
    model.note,
    ...describe(item),
    ...(settings().handoverWorkflow ? [HOW_LINE] : []),
    "Put the task number in each agent's description.",
    'Nothing gets sent, posted or pushed: such steps stay drafts for me.',
    `When it ends, drop delegated on this item in ${todoFile()}, and set done: true only if nothing is left for me, else rewrite its action to what is left.`,
    ...skillLines(),
  ]
    .filter(line => line !== '')
    .join('\n')

// Claude answers this in the chat and changes nothing.
const question = (item: Todo) =>
  [
    `From the todos pane: wtf is todo ${ref(item)}? TLDR in a few plain lines: what it is, why it is on my list, what I do next.`,
    ...describe(item),
    ...skillLines(),
  ]
    .filter(line => line !== '')
    .join('\n')

// Claude estimates the task and writes the difficulty to the store the pane reads.
const estimateBrief = (cand: Candidate) =>
  [
    `From the todos pane: estimate possible task ${candRef(cand)} with the ${named('todos:estimate-task')} skill, in one quick inline pass: minutes, no workflow, no extra agents.`,
    ...describeCand(cand),
    `Then run python3 ${named('tools/candidates_refresh.py')} --local so the pane shows the difficulty, and answer here in 2 or 3 lines: the difficulty and why, whether an agent can do it, and any open question for the PO.`,
    ...skillLines(),
  ].join('\n')

// e asks for every missing estimate in one prompt, one task after the other.
const estimateAllBrief = (todo: Candidate[]) =>
  [
    `From the todos pane: estimate ${todo.length === 1 ? 'this possible task' : `these ${todo.length} possible tasks`} with the ${named('todos:estimate-task')} skill, one quick inline pass each: minutes per task, no workflow, no extra agents.`,
    ...todo.flatMap(describeCand),
    `Then run python3 ${named('tools/candidates_refresh.py')} --local so the pane shows the difficulties, and answer here with one line per task: the difficulty and why, whether an agent can do it, and any open question for the PO.`,
    ...skillLines(),
  ].join('\n')

// Choice 2 first asks which models run the hand-over, in place of the choices.
const pick = async ($: EngineInterface, id: string) => {
  await update($, choosing, () => '')
  await update($, picking, () => id)
  await reveal($, id)
}

// The flag shows at once, and goes again when the chat does not take the prompt.
const delegate = async ($: EngineInterface, id: string, model: Mix) => {
  await update($, choosing, () => '')
  await update($, picking, () => '')
  if (!(await setFlags($, id, { delegated: true }))) {
    return
  }
  const item = (await read($, list)).items.find(one => one.id === id)
  if (!item) {
    return
  }
  const result = await $.prompt.submit({ text: brief(item, model) }).catch((reason: unknown) => ({ drop: String(reason) }))
  if (result.drop !== undefined) {
    await setFlags($, id, { delegated: false })
    $.ui.toast(`Not handed over: ${result.drop}`)
  }
}

// The row turns purple while Claude estimates, and the refresh script clears the mark once the estimate is in.
const estimate = async ($: EngineInterface, key: string) => {
  await update($, choosing, () => '')
  const id = key.slice(C.length)
  const askedAt = new Date(await $.clock.now()).toISOString()
  if (!(await setCandFlags($, [id], { estimating: askedAt }))) {
    return
  }
  const cand = (await read($, cands)).items.find(one => one.id === id)
  if (!cand) {
    return
  }
  const result = await $.prompt.submit({ text: estimateBrief(cand) }).catch((reason: unknown) => ({ drop: String(reason) }))
  if (result.drop !== undefined) {
    await setCandFlags($, [id], { estimating: undefined })
    $.ui.toast(`Not asked: ${result.drop}`)
  }
}

// e marks every listed task without an estimate in one write, then asks for all of them in one prompt.
// A task already being estimated keeps its own ask, unless that ask is over an hour old.
const estimateAll = async ($: EngineInterface) => {
  await loadCands($)
  const now = await $.clock.now()
  const ids = openCands(await read($, cands))
    .filter(cand => !cand.estimatedAt && !isEstimating(cand, now))
    .map(cand => cand.id)
  if (ids.length === 0) {
    $.ui.toast('Every possible task has an estimate or is being estimated.')
    return
  }
  const askedAt = new Date(now).toISOString()
  if (!(await setCandFlags($, ids, { estimating: askedAt }))) {
    return
  }
  const todo = (await read($, cands)).items.filter(cand => ids.includes(cand.id))
  const result = await $.prompt.submit({ text: estimateAllBrief(todo) }).catch((reason: unknown) => ({ drop: String(reason) }))
  if (result.drop !== undefined) {
    await setCandFlags($, ids, { estimating: undefined })
    $.ui.toast(`Not asked: ${result.drop}`)
  }
}

// The wtf choice only asks, so the row and the file stay as they are.
const explain = async ($: EngineInterface, id: string) => {
  await update($, choosing, () => '')
  await load($)
  const item = (await read($, list)).items.find(one => one.id === id)
  if (!item) {
    return
  }
  const result = await $.prompt.submit({ text: question(item) }).catch((reason: unknown) => ({ drop: String(reason) }))
  if (result.drop !== undefined) {
    $.ui.toast(`Not asked: ${result.drop}`)
  }
}

// The person's own words first, then the item they are about.
const message = (item: Todo, text: string) =>
  [`About todo ${ref(item)}, from the todos pane: ${text}`, ...describe(item), ...skillLines()].filter(line => line !== '').join('\n')

// The message choice opens a field under the row for a message of the person's own.
const compose = async ($: EngineInterface, id: string) => {
  await update($, choosing, () => '')
  await update($, writing, () => id)
  await $.ui.focus({ requestId: PANE, key: 'message' }).catch(() => undefined)
}

// Enter sends the message as the person's own words, and the focus goes back to the row.
const send = async ($: EngineInterface, id: string, text: string) => {
  await update($, writing, () => '')
  await load($)
  const item = (await read($, list)).items.find(one => one.id === id)
  if (item && text.trim() !== '') {
    const result = await $.prompt.submit({ text: message(item, text.trim()), asUser: true }).catch((reason: unknown) => ({ drop: String(reason) }))
    if (result.drop !== undefined) {
      $.ui.toast(`Not sent (${result.drop}): ${text}`)
    }
  }
  await select($, id)
}

// A digit or letter that no Button takes falls through into the chat, so every one of them gets a Button that does nothing.
// They are drawn first and out of sight, and for a key a real Button also takes, the later one, the real one, wins.
const SWALLOWED = 'abcdefghijklmnopqrstuvwxyz0123456789'.split('')
const swallow = (Box: any, Button: any) => (
  <Box position="absolute" top={0} right={-2} width={1} height={1} overflow="hidden">
    {SWALLOWED.map(key => (
      <Button key={`swallow-${key}`} hotkey={key} plain label=" " onPress={() => undefined} />
    ))}
  </Box>
)

// Enter on a row shows its details, and a second Enter hides them again.
const toggle = async ($: EngineInterface, id: string) => {
  await update($, cursor, () => id)
  await update($, expanded, cur => (cur === id ? '' : id))
  await reveal($, id)
}

const undoLast = async ($: EngineInterface) => {
  await update($, choosing, () => '')
  await update($, picking, () => '')
  await update($, writing, () => '')
  const data = await read($, list)
  const candData = await read($, cands)
  const ids = (await read($, history)).filter(id =>
    id.startsWith(C)
      ? candData.items.some(cand => C + cand.id === id && cand.removed)
      : data.items.some(item => item.id === id && (item.done || item.removed)),
  )
  const id = ids[ids.length - 1]
  if (!id) {
    return
  }
  // The row keeps a mark in the file, so it never marks itself done again, in this session or another.
  const restored = id.startsWith(C) ? await setCandFlags($, [id.slice(C.length)], { removed: false }) : await setFlags($, id, { done: false, removed: false, kept: true })
  if (!restored) {
    return
  }
  await update($, history, all => all.filter(one => one !== id))
  await select($, id)
}

// m shows the review of the selected todo, or the "no review yet" page when no agent wrote one.
const openReview = async ($: EngineInterface) => {
  const id = current(await allKeys($), await read($, cursor))
  const item = openItems(await read($, list)).find(one => one.id === id)
  if (!item) {
    return
  }
  await update($, choosing, () => '')
  await update($, picking, () => '')
  await update($, writing, () => '')
  if (item.review) {
    await review($, id)
    return
  }
  drafts = await draftsOf($, item.tasks)
  await update($, noReview, () => id)
  await $.ui.focus({ requestId: PANE, key: 'noreview-b' }).catch(() => undefined)
  await $.ui.scroll({ to: { key: 'noreview-g' }, in: PANE }).catch(() => undefined)
}

// b brings the list back, on the row the page was opened from.
const leaveNoReview = async ($: EngineInterface, id: string) => {
  await update($, noReview, () => '')
  await select($, id)
}

// Claude writes the review from the notes that exist, with no rework of the task.
const reviewBrief = (item: Todo, found: string[]) => {
  const task = item.tasks[0] ?? item.id
  return [
    `From the todos pane: write the review page for todo ${ref(item)} from the notes that exist, with one small agent and no rework of the task.`,
    ...describe(item),
    found.length > 0 ? `Draft files found: ${found.join(' ')}` : '',
    `Read ${named('docs/review_schema.md')}, run python3 ${named('tools/review/review.py')} new ${task}, fill the file from the HANDOFF, the drafts and the scripts in ${tilde(settings().notesDir)}/task-${task}/, then run review.py check and review.py sync.`,
    `An old push script counts as not practised: write a check script that sends nothing, run python3 ${named('tools/review/review.py')} scan <check script> and go on only when it says ok, run only that script, and record it with review.py practice.`,
    'Nothing gets sent, posted or pushed, and no push or send script is run, not even with DRY=1: such steps stay drafts for me.',
    `When it ends, drop delegated on this item in ${todoFile()}.`,
    ...skillLines(),
  ]
    .filter(line => line !== '')
    .join('\n')
}

// The flag shows at once, and goes again when the chat does not take the prompt.
const writeReview = async ($: EngineInterface, id: string) => {
  const item = (await read($, list)).items.find(one => one.id === id)
  if (item && (await setFlags($, id, { delegated: true }))) {
    const result = await $.prompt.submit({ text: reviewBrief(item, drafts) }).catch((reason: unknown) => ({ drop: String(reason) }))
    if (result.drop !== undefined) {
      await setFlags($, id, { delegated: false })
      $.ui.toast(`Not handed over: ${result.drop}`)
    }
  }
  await leaveNoReview($, id)
}

// The agent type that answers the review pane's questions; the model is never offered it.
const AGENT = 'review'
// Each of its agents is described by this and the id of the question it answers.
const ASK = 'todos review '
// Sonnet at low effort gave wrong and stale answers, so Opus answers, still at low effort for speed.
// Where the account has no Opus, the completion that stands in for the agent runs on the session's model.
const ASK_MODEL = 'opus'
// Each context file is cut to this, so one long log never crowds out the rest.
// It stays small, since a long brief makes every answer slow.
const CONTEXT_CHARS = 8000
// A question still unanswered after this is given up, so its page stops saying Claude is thinking.
const ASK_TIMEOUT_MS = 15 * 60 * 1000
// The terminal takes at most 2 MiB of picture, which is this many characters of base64.
const PNG_CHARS = Math.ceil((2 * 1024 * 1024) / 3) * 4
// Claude hands a rewritten draft back between these two lines, and the pane writes it.
const DRAFT = /<file path="([^"]+)">\n?([\s\S]*?)\n?<\/file>/g
const PAGE_TITLES: Record<string, string> = {
  'proof:summary': 'summary',
  'proof:media': 'pictures',
  'proof:tests': 'tests',
  'proof:commit': 'commit message',
  'proof:pr_body': 'PR body',
  next: 'next step',
}
// What an answer does to the scripts on file, said on the option before the owner picks it.
// Claude starting by itself after an answer is not expected, so the work option says it plainly.
// The first line of a prompt the tick sends, since the owner reads it in the chat as if typed there.
export const AUTO_LINE = 'Sent by the todos pane by itself; nobody typed it.'
const THEN: Record<string, string> = { go: ' · go ahead', work: ' · Claude starts on it by itself' }
const rules = () => [
  "You answer the owner's questions about one page of a task review, asked from their todos pane.",
  'Each question comes with the task summary, the page, the context files and the thread so far on that page.',
  'Answer the last question in at most 3 short plain lines, yes or no first when the question allows it, with no greeting, no recap, and no error codes, line numbers or file paths unless asked.',
  'When the question needs more than what came with it, read the code or notes it needs.',
  'The newest files in the task notes folder win over older ones and over the context files: list the folder by date (ls -t) before you rely on a draft, a HANDOFF or a step.',
  `Check live state before you state it, never guess: GitHub with gh pr view, the odoo.com task with python3 ${named('skills/odoo-com-tasks/driver.py')} get or log, runbot pages with odoo-browser snapshot -i.`,
  `You may open a page for the owner in the ${named('shared browser')} (odoo-browser tab new <url>) and leave the tab open; never click, type or submit anything there.`,
  'Never post, push, send or edit anything yourself.',
  'When the owner asks to change the draft this page shows, give its whole new text between a line <file path="PATH"> and a line </file>, PATH as the page names it, and the pane writes it.',
  'A rewrite keeps every fact and promise of the draft as it is, checked against the notes (the HANDOFF, any check or review file next to the draft); when a shorter text would change a fact, say so and write nothing.',
].join('\n')

type Player = { timer: Timer; dir: string; count: number; at: number; denied: number }

let player: Player | undefined
let plays = 0
// The picture drawn last, so a redraw shows the frame the player is on and reads no file twice.
let drawn = { path: '', png: '' }
// What the open review and its draft held at the last poll.
let seenReview = ''

// A path in a review may start with ~/, which the files API does not expand.
const expand = expandPath

const stampOf = async ($: EngineInterface) => new Date(await $.clock.now()).toISOString()

// A read that fails comes back as the line that says why, never as a throw.
const readText = ($: EngineInterface, path: string) =>
  $.fs.read(expand(path)).then(
    text => ({ text, error: '' }),
    (reason: unknown) => ({ text: '', error: `Cannot read ${path}: ${String(reason)}` }),
  )

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown) => value === undefined || typeof value === 'string'
const isList = (value: unknown, each: (one: Record<string, unknown>) => boolean) =>
  value === undefined || (Array.isArray(value) && value.every(one => isObject(one) && each(one)))
const isMedia = (one: Record<string, unknown>) => ['title', 'frames', 'image', 'caption'].every(key => isText(one[key]))
const isDone = (value: unknown) => value === undefined || value === null || (isObject(value) && typeof value.at === 'string')
const isPractice = (value: unknown) =>
  value === undefined || value === null || (isObject(value) && typeof value.at === 'string' && typeof value.ok === 'boolean' && typeof value.hash === 'string')

// A step of a kind the pane does not know would drop out of the list, and the steps after it would look like the next one.
const isStepShape = (one: Record<string, unknown>) => {
  if (typeof one.id !== 'string' || typeof one.label !== 'string' || !isText(one.tail) || !isDone(one.done)) {
    return false
  }
  if (one.kind === 'run') {
    return (
      typeof one.send === 'string' &&
      isText(one.check) &&
      (one.does === undefined || (Array.isArray(one.does) && one.does.every(line => typeof line === 'string'))) &&
      isPractice(one.practice) &&
      isList(one.parts, part => typeof part.id === 'string' && typeof part.label === 'string' && isDone(part.done))
    )
  }
  if (one.kind === 'send') {
    return ['to', 'where', 'draft'].every(key => typeof one[key] === 'string')
  }
  if (one.kind === 'do') {
    return typeof one.how === 'string' && isText(one.link)
  }
  return one.kind === 'claude' ? typeof one.why === 'string' : one.kind === 'wait' && typeof one.when === 'string'
}

// The first field the pane reads that is not in the shape review.py check asks for, or '' when there is none.
const misshapen = (data: Record<string, unknown>) => {
  const proof = data.proof ?? {}
  const fields: [string, boolean][] = [
    ['summary', isText(data.summary)],
    ['context', data.context === undefined || (Array.isArray(data.context) && data.context.every(one => typeof one === 'string'))],
    [
      'decisions',
      isList(
        data.decisions,
        one =>
          typeof one.id === 'string' &&
          typeof one.question === 'string' &&
          isText(one.context) &&
          isText(one.recommended) &&
          isList(one.media, isMedia) &&
          isList(one.options, option => typeof option.id === 'string' && typeof option.label === 'string' && isText(option.effect) && [undefined, 'go', 'work'].includes(option.then as string | undefined)) &&
          (one.answer === null ||
            one.answer === undefined ||
            (isObject(one.answer) && typeof one.answer.option === 'string' && isText(one.answer.text) && (one.answer.taken === null || isText(one.answer.taken)))),
      ),
    ],
    [
      'proof',
      isObject(proof) &&
        ['commit', 'pr_body', 'command'].every(key => isText(proof[key])) &&
        isList(proof.tests, one => typeof one.name === 'string' && typeof one.result === 'string' && isText(one.note)) &&
        isList(proof.media, isMedia) &&
        isList(proof.replies, one => typeof one.where === 'string' && typeof one.file === 'string'),
    ],
    ['chat', data.chat === undefined || (isObject(data.chat) && Object.values(data.chat).every(thread => Array.isArray(thread) && isList(thread, line => typeof line.text === 'string')))],
    ['next', isList(data.next, isStepShape)],
  ]
  return fields.find(([, isRead]) => !isRead)?.[0] ?? ''
}

// A file the pane cannot read whole says which field is off, and the pane draws none of it.
const loadReview = async ($: EngineInterface, path: string): Promise<{ data?: Review; error?: string }> => {
  const file = await readText($, path)
  if (file.error !== '') {
    return { error: file.error }
  }
  try {
    const data: unknown = JSON.parse(file.text)
    if (!isObject(data) || typeof data.task !== 'string') {
      return { error: `${path} holds no review.` }
    }
    const field = misshapen(data)
    return field === '' ? { data: data as unknown as Review } : { error: `Cannot show ${path}: the field ${field} is not in the review format (review.py check says where).` }
  } catch {
    return { error: `Cannot parse ${path}.` }
  }
}

// Every decision comes first, answered or not, then the proof that the work is done, then the next step, always last.
const pagesOf = (data: Review) => [
  ...(data.decisions ?? []).map(one => `decision:${one.id}`),
  ...(data.summary ? ['proof:summary'] : []),
  ...((data.proof?.media ?? []).length > 0 ? ['proof:media'] : []),
  ...((data.proof?.tests ?? []).length > 0 ? ['proof:tests'] : []),
  ...(data.proof?.commit ? ['proof:commit'] : []),
  ...(data.proof?.pr_body ? ['proof:pr_body'] : []),
  ...(data.proof?.replies ?? []).map((_, at) => `proof:reply:${at}`),
  'next',
]

const openCount = (data: Review) => (data.decisions ?? []).filter(one => !one.answer).length

// The review opens on the first open decision, or on the next step once none is left.
const firstPage = (data: Review) => {
  const open = (data.decisions ?? []).find(one => !one.answer)
  return open ? `decision:${open.id}` : 'next'
}

const decisionOf = (data: Review, page: string) => (data.decisions ?? []).find(one => `decision:${one.id}` === page)

const replyAt = (page: string) => (page.startsWith('proof:reply:') ? Number(page.slice('proof:reply:'.length)) : -1)

const mediaOf = (data: Review, page: string) => (page === 'proof:media' ? data.proof?.media : decisionOf(data, page)?.media) ?? []

// The draft a page shows, which Claude may rewrite from that page and no other.
// The next step page shows the text of a send step.
const draftOf = (data: Review, page: string) => {
  if (page === 'next') {
    const now = currentOf(data)
    return now.kind === 'send' ? now.step.draft : undefined
  }
  return page === 'proof:commit' ? data.proof?.commit : page === 'proof:pr_body' ? data.proof?.pr_body : data.proof?.replies?.[replyAt(page)]?.file
}

// The current step with its two scripts read as they are now, which the practice run is checked against.
const stepNow = async ($: EngineInterface, data: Review) => {
  const first = currentOf(data)
  const proof = first.kind === 'run' ? await proofOf($, first.step, data) : undefined
  return { now: proof ? currentOf(data, proof) : first, proof }
}

// The proof pages in one line, so the next step page says whether they need a look.
const testsLine = (data: Review) => {
  const tests = data.proof?.tests ?? []
  const pictures = (data.proof?.media ?? []).length
  const marks = tests.map(one => markOf(one.result, one.note).icon)
  const odd = marks.filter(icon => ['✗', '⚠'].includes(icon)).length
  const passed = marks.filter(icon => icon === '✓').length
  const runs = `${tests.length} ${tests.length === 1 ? 'run' : 'runs'}`
  // A row with no clear pass, such as a timing or a failure that is meant, is left for the owner to read.
  const read = passed === tests.length ? `${runs}, all pass` : `${runs}: ${passed} pass, ${tests.length - passed} to read`
  const result = tests.length === 0 ? 'none listed' : odd > 0 ? `${odd} of ${runs} need a look` : read
  return `tests: ${result} · ${pictures} ${pictures === 1 ? 'picture' : 'pictures'}`
}

// A decision's context lines read as a bulleted list, since markdown would join plain lines into one paragraph.
const bullets = (context?: string) =>
  (context ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
    .map(line => (/^([-*]|\d+\.) /.test(line) ? line : `- ${line}`))
    .join('\n')

// A test line's mark: a cross for a failure count above zero, a warning when a note explains it, a tick for a clean run.
const markOf = (result: string, note?: string) => {
  if (/\b[1-9]\d*\s+(failed|failures?|errors?)\b/i.test(result)) {
    return note ? { icon: '⚠', color: YELLOW } : { icon: '✗', color: RED }
  }
  return /(^|\D)0 failed|\bpass(ed)?\b|\bgreen\b|\bexit 0\b/i.test(result) ? { icon: '✓', color: GREEN } : { icon: '•', color: undefined }
}

const titleOf = (data: Review, page: string) => {
  const decision = decisionOf(data, page)
  if (decision) {
    return `decision ${(data.decisions ?? []).indexOf(decision) + 1} of ${(data.decisions ?? []).length}`
  }
  return replyAt(page) >= 0 ? `reply ${replyAt(page) + 1} of ${data.proof?.replies?.length ?? 0}` : (PAGE_TITLES[page] ?? page)
}

const frameOf = (dir: string, at: number) => `${dir}/frame-${String(at).padStart(4, '0')}.png`

// The terminal refuses the whole pane over a picture that is not a PNG of 1 to 4096 pixels a side, at most 2 MiB.
// So the pane checks the PNG's head as the terminal does, and reads its size there.
const sizeOf = (png: string) => {
  try {
    const head = atob(png.slice(0, 44))
    const word = (from: number) => [0, 1, 2, 3].reduce((all, at) => all * 256 + head.charCodeAt(from + at), 0)
    const width = word(16)
    const height = word(20)
    const isPng = head.length >= 33 && head.startsWith('\x89PNG\r\n\x1a\n') && head.slice(12, 16) === 'IHDR'
    const isDrawn = isPng && png.length % 4 === 0 && png.length <= PNG_CHARS && [width, height].every(side => side >= 1 && side <= 4096)
    return isDrawn ? { width, height } : undefined
  } catch {
    return undefined
  }
}

const picture = async ($: EngineInterface, path: string) => {
  if (drawn.path !== path) {
    const { base64 } = await $.fs.read(path, { as: 'bytes' })
    drawn = { path, png: base64 }
  }
  return drawn.png
}

// The person's own picture, such as the Odoo logo with the login, heads the list three rows high where the terminal draws pictures.
const LOGO_ROWS = 3

// The picture's box at its proportions, narrowed to the pane, or nothing without a file the terminal draws.
const logoOf = async ($: EngineInterface, room: number) => {
  // Read so the end of a draw by tools/logo.mjs draws the header again, with the new picture.
  await read($, drawingLogo)
  const png = await $.fs.read(settings().logoFile, { as: 'bytes' }).then(
    one => one.base64,
    () => '',
  )
  const size = png === '' ? undefined : sizeOf(png)
  if (!size) {
    return undefined
  }
  const columns = Math.max(1, Math.min(room, Math.round((LOGO_ROWS * 2 * size.width) / size.height)))
  return { png, columns, rows: Math.max(1, Math.round((columns * size.height) / size.width / 2)) }
}

// Only a session start runs the draw, so a draw that failed is tried again at the next start.
const drawLogo = async ($: EngineInterface) => {
  const s = settings()
  if (s.login === '' || (await read($, drawingLogo)) || (await $.fs.exists(s.logoFile).catch(() => true))) {
    return
  }
  await update($, drawingLogo, () => true)
  // tools/logo.mjs stops itself after 30 s, so it can still close its headless Chrome before this limit.
  await $.process.run(['node', `${s.root}/tools/logo.mjs`, s.login, s.logoFile], { timeoutMs: 45000 }).catch(() => undefined)
  await update($, drawingLogo, () => false)
}

const stopFrames = () => {
  player?.timer.cancel()
  player = undefined
}

// Three swaps refused in a row mean the terminal draws the caption instead, so the frames stop there and s offers to play them.
const nextFrame = async ($: EngineInterface) => {
  const playing = player
  if (!playing || (await read($, reviewing)).paused) {
    return
  }
  const at = (playing.at % playing.count) + 1
  const path = frameOf(playing.dir, at)
  const png = await $.fs.read(path, { as: 'bytes' }).then(
    ({ base64 }) => base64,
    () => '',
  )
  const result = png === '' ? { deny: 'unreadable' } : await $.ui.blit({ requestId: PANE, key: 'media', source: { png } }).catch((reason: unknown) => ({ deny: String(reason) }))
  if (player !== playing) {
    return
  }
  if (result.deny !== undefined) {
    playing.denied += 1
    if (playing.denied >= 3) {
      stopFrames()
      await update($, reviewing, cur => ({ ...cur, paused: true }))
    }
    return
  }
  playing.at = at
  playing.denied = 0
  drawn = { path, png }
}

// Frames play from the first one at the rate their frames.json gives.
const playFrames = async ($: EngineInterface, media: ReviewMedia | undefined) => {
  stopFrames()
  const turn = ++plays
  if (!media?.frames) {
    return
  }
  const dir = expand(media.frames)
  const meta = await $.fs
    .read(`${dir}/frames.json`)
    .then(text => JSON.parse(text))
    .catch(() => ({}))
  const count = Number(meta?.count) || 1
  const fps = Number(meta?.fps) || 4
  if (turn === plays && count > 1) {
    player = { timer: $.clock.every(Math.max(1, Math.round(1000 / fps)), () => void nextFrame($)), dir, count, at: 1, denied: 0 }
  }
}

// s pauses and plays, and starts the frames again once they stopped, as they do while the pane is hidden.
const pauseFrames = async ($: EngineInterface, media: ReviewMedia | undefined) => {
  if (player) {
    await update($, reviewing, cur => ({ ...cur, paused: !cur.paused }))
    return
  }
  await update($, reviewing, cur => ({ ...cur, paused: false }))
  await playFrames($, media)
}

// Each page starts with its first picture playing and no field open.
const showPage = async ($: EngineInterface, page: string) => {
  // The next step page hides its keys while an agent is on the row, so the flag is read as the file has it now.
  await load($)
  await update($, reviewing, cur => ({ ...cur, page, mode: '', media: 0, paused: false, note: '' }))
  // The poll compares with the page as it is shown now, so only a later change draws it again.
  seenReview = await snapshot($, await read($, reviewing))
  const { data } = await loadReview($, (await read($, reviewing)).path)
  await playFrames($, data ? mediaOf(data, page)[0] : undefined)
}

const turnPage = async ($: EngineInterface, step: number) => {
  const cur = await read($, reviewing)
  const { data } = await loadReview($, cur.path)
  if (!data) {
    return
  }
  const pages = pagesOf(data)
  const at = Math.max(0, pages.indexOf(cur.page))
  const to = pages[Math.min(pages.length - 1, Math.max(0, at + step))] ?? 'next'
  if (to !== cur.page) {
    await showPage($, to)
  }
}

const nextPicture = async ($: EngineInterface) => {
  const cur = await read($, reviewing)
  const { data } = await loadReview($, cur.path)
  const media = data ? mediaOf(data, cur.page) : []
  if (media.length < 2) {
    return
  }
  const at = (cur.media + 1) % media.length
  await update($, reviewing, one => ({ ...one, media: at, paused: false }))
  await playFrames($, media[at])
}

// The desktop player gets the video when ffmpeg made one, else the frames folder or the picture.
const openPlayer = async ($: EngineInterface) => {
  const cur = await read($, reviewing)
  const { data } = await loadReview($, cur.path)
  const media = data ? mediaOf(data, cur.page)[cur.media] : undefined
  const dir = media?.frames ? expand(media.frames) : ''
  const video = dir === '' ? '' : `${dir}/video.mp4`
  const target = video !== '' && (await $.fs.exists(video).catch(() => false)) ? video : dir || expand(media?.image ?? '')
  if (target === '') {
    return
  }
  // The player keeps the pipes it inherits, and the call reads them to their end, so the player gets none.
  // The opener comes from the settings, so the person's own command runs as written there.
  const opener = settings().opener
  const result = await $.process
    .run(['sh', '-c', `${opener} "$1" </dev/null >/dev/null 2>&1`, 'sh', target], { timeoutMs: 15000 })
    .catch((reason: unknown) => ({ exitCode: -1, stdout: '', stderr: String(reason) }))
  const why = result.stderr.trim() || `${opener} ended with ${result.exitCode}`
  await update($, reviewing, one => ({ ...one, note: result.exitCode === 0 ? `Opened ${target}.` : `Not opened: ${why}.` }))
}

// The pane's field cuts a long line and shows no other row of it, so e and w open the draft in the desktop text editor of the settings.
// The editor wraps the text; once the owner saves there, the page shows the new text at its next poll.
const openEditor = async ($: EngineInterface) => {
  const cur = await read($, reviewing)
  const { data } = await loadReview($, cur.path)
  const draft = data ? draftOf(data, cur.page) : undefined
  if (!draft) {
    return
  }
  const file = expand(draft)
  // The editor keeps the pipes it inherits, and the call reads them to their end, so it gets none and runs on by itself.
  const result = await $.process
    .run(['sh', '-c', `${settings().editor} "$1" </dev/null >/dev/null 2>&1 &`, 'sh', file], { timeoutMs: 15000 })
    .catch((reason: unknown) => ({ exitCode: -1, stdout: '', stderr: String(reason) }))
  const why = result.stderr.trim() || `the editor ended with ${result.exitCode}`
  await update($, reviewing, one => ({
    ...one,
    note: result.exitCode === 0 ? 'Opened in the text editor: change it there and save (ctrl+s); this page shows the new text.' : `Not opened: ${why}.`,
  }))
}

// A reply counts as posted once the send step of the same file is done, so p, d or a send script on the next step marks it here too.
const isPosted = (data: Review, reply: { file: string; posted?: boolean }) =>
  !!reply.posted || (data.next ?? []).some(step => step.kind === 'send' && !!step.done && expand(step.draft) === expand(reply.file))

// A field opens under its button and takes the keys, and the same key closes it again.
const openField = async ($: EngineInterface, mode: string, key: string) => {
  const isOpening = (await read($, reviewing)).mode !== mode
  await update($, reviewing, cur => ({ ...cur, mode: isOpening ? mode : '', note: '' }))
  await $.ui.focus({ requestId: PANE, key: isOpening ? key : 'review-n' }).catch(() => undefined)
}

// What the open page shows from disk: the review, the draft on the page, and the two scripts of a run step.
const snapshot = async ($: EngineInterface, cur: ReviewView) => {
  const { data } = cur.path === '' ? { data: undefined } : await loadReview($, cur.path)
  const draft = data ? draftOf(data, cur.page) : undefined
  const proof = data && cur.page === 'next' ? (await stepNow($, data)).proof : undefined
  return JSON.stringify([data ?? null, draft ? (await readText($, draft)).text : '', proof ?? null])
}

// The pane's own write, or a prompt it sent, shows at once on the page and on the row, without waiting for the tick.
const reread = async ($: EngineInterface) => {
  const cur = await read($, reviewing)
  if (cur.path !== '') {
    seenReview = await snapshot($, cur)
    await update($, reviewing, one => ({ ...one, stamp: one.stamp + 1 }))
  }
  await refreshSteps($)
}

// The agent that wrote the review may have changed it since, so each change lands on the file as it is now.
const saveReview = async ($: EngineInterface, path: string, change: (data: Review) => Review) => {
  const { data, error } = await loadReview($, path)
  const saved = data ? change(data) : undefined
  const failure =
    saved === undefined
      ? (error ?? '')
      : await $.fs.write(path, JSON.stringify(saved, null, 2) + '\n').then(
          () => '',
          (reason: unknown) => `Cannot write ${path}: ${String(reason)}`,
        )
  await update($, reviewing, cur => (cur.path === path ? { ...cur, note: failure } : cur))
  await reread($)
  return failure === '' ? saved : undefined
}

const withLine = (data: Review, page: string, line: ReviewChat) => ({ ...data, chat: { ...data.chat, [page]: [...(data.chat?.[page] ?? []), line] } })

// An answer stays on its page, where another digit changes it, and the count on the todo row follows.
const answerDecision = async ($: EngineInterface, id: string, option: string, text: string) => {
  if (option === 'other' && text.trim() === '') {
    return
  }
  const cur = await read($, reviewing)
  const at = await stampOf($)
  const saved = await saveReview($, cur.path, data => ({
    ...data,
    decisions: (data.decisions ?? []).map(one => (one.id === id ? { ...one, answer: { option, text: text.trim(), at } } : one)),
  }))
  if (!saved) {
    return
  }
  await update($, reviewing, one => ({ ...one, mode: '' }))
  if (cur.item !== '') {
    await setFlags($, cur.item, { decisions: openCount(saved) })
  }
  await $.ui.focus({ requestId: PANE, key: 'review-n' }).catch(() => undefined)
}

// The row turns purple at once, and loses the flag again when the chat does not take the prompt.
// A row claimed for a step of Claude's carries the flag already.
// Gives why the chat refused the prompt, or undefined once Claude has it.
const handOverRow = async ($: EngineInterface, id: string, text: string, isClaimed = false) => {
  const isFlagged = id !== '' && (isClaimed || (await setFlags($, id, { delegated: true })))
  const result = await $.prompt.submit({ text }).catch((reason: unknown) => ({ drop: String(reason) }))
  if (result.drop !== undefined && isFlagged) {
    await setFlags($, id, { delegated: false })
  }
  return result.drop
}

// Every session that shows the pane runs the tick, so a step of Claude's is claimed on its row in the file before it is handed over.
// The row keeps the step's key with the flag, so no session starts that step again, and only g starts it once more.
// The file has no lock, so the hand-over goes on only when the row still holds this claim's mark once the file is read again.
const claim = async ($: EngineInterface, id: string, key: string, isFree: (item: Todo) => boolean) => {
  const by = crypto.randomUUID()
  if (!(await setFlags($, id, { delegated: true, started: { key, by } }, isFree))) {
    return false
  }
  await load($)
  return (await read($, list)).items.find(one => one.id === id)?.started?.by === by
}

// g and c hand over the row of the open review, and its page says how it went.
// g on a step of Claude's gives the step's key, so it claims the row as the tick does.
const handOver = async ($: EngineInterface, text: string, key?: string) => {
  const cur = await read($, reviewing)
  const isClaimed = key !== undefined && (await claim($, cur.item, key, one => !one.delegated))
  const drop = key !== undefined && !isClaimed ? 'another session handed it over' : await handOverRow($, cur.item, text, isClaimed)
  await update($, reviewing, one => ({ ...one, mode: '', note: drop === undefined ? 'Claude has it in the chat.' : `Not handed to Claude: ${drop}` }))
  await reread($)
  await $.ui.focus({ requestId: PANE, key: 'review-n' }).catch(() => undefined)
}

// c on any page: the note goes to Claude with the page it was written on.
const askChange = async ($: EngineInterface, title: string, note: string) => {
  if (note.trim() === '') {
    return
  }
  const cur = await read($, reviewing)
  await handOver($, changePrompt(cur.task, cur.path, title, note.trim()))
}

// The text goes to the clipboard as the file holds it now.
const copyDraft = async ($: EngineInterface, draft: string) => {
  const file = await readText($, draft)
  const note = file.error !== '' ? file.error : (await copyText($, file.text)) ? 'Copied.' : 'Not copied: select the text with the mouse.'
  await update($, reviewing, one => ({ ...one, note }))
}

// g and y act on the step as the file, the scripts and the draft give it now.
// A step that changed since it was drawn is shown again first, so no key runs or copies what the owner did not see.
const actOnStep = async ($: EngineInterface, shown: string, isCopy: boolean) => {
  const cur = await read($, reviewing)
  const { data } = await loadReview($, cur.path)
  const step = data ? await stepNow($, data) : undefined
  const now = step?.now
  const file = now?.kind === 'send' ? await readText($, now.step.draft) : { text: '', error: '' }
  await load($)
  const isBusy = !!(await read($, list)).items.find(one => one.id === cur.item)?.delegated
  if (!data || !now || isBusy || stepKey(now, step?.proof, file.text) !== shown) {
    // An agent that took the row since the page was drawn may be changing the scripts right now.
    const note = isBusy ? 'An agent is on this task now, so nothing was run or copied.' : 'This step changed since it was drawn: look again, then press the key.'
    await update($, reviewing, one => ({ ...one, note }))
    await reread($)
    return
  }
  if (now.kind === 'none' && isFallback(data)) {
    await handOver($, stepsPrompt(cur.task, cur.path))
  } else if (now.kind === 'done' || now.kind === 'wait') {
    // A refresh brought the row back for news its steps do not hold, so Claude plans the next steps first.
    const todos = await read($, list)
    const item = todos.items.find(one => one.id === cur.item)
    if (item && isBack(item, (await read($, steps))[item.id], todos.checkedAt)) {
      await handOver($, roundPrompt(cur.task, cur.path, item.action, now.kind === 'wait' ? now.step : undefined))
    }
  } else if (now.kind === 'blocked') {
    await showPage($, `decision:${now.first}`)
  } else if (now.kind === 'claude') {
    await handOver($, continuePrompt(cur.task, cur.path, now.why, now.step?.label ?? ''), claudeTurn(data, now, cur.path)?.key)
  } else if (now.kind === 'run' && !now.isRunnable) {
    await handOver($, practicePrompt(cur.task, cur.path, now.step, now.why), claudeTurn(data, now, cur.path)?.key)
  } else if (now.kind === 'run') {
    const line = runLine(now.step)
    const note = !isCopy ? await offerLine($, line) : (await copyText($, line)) ? 'Copied. In the chat box type ! first, then paste it and press Enter.' : 'Not copied: select the text with the mouse.'
    await update($, reviewing, one => ({ ...one, note }))
  } else if (now.kind === 'send') {
    const note = file.error !== '' ? file.error : (await copyText($, file.text)) ? 'Copied.' : 'Not copied: select the text with the mouse.'
    await update($, reviewing, one => ({ ...one, note }))
  }
}

// At most this many steps of Claude's start on one tick.
const MOST_STARTS = 2
// How long the tick leaves a review alone after an answer was given in it.
const ANSWER_WAIT_MS = 60 * 1000
// A tick that comes while the last one still hands over leaves the rows to it.
let isStarting = false

// The tick hands each step of Claude's over by itself, as g would, so the owner never waits for a key.
// Each step starts once, so one whose agent ended without moving it waits for g.
// A refused hand-over counts too, so a dialog left open does not bring a toast on every tick.
const startClaude = async ($: EngineInterface) => {
  if (isStarting || !(await isShownHere($))) {
    return
  }
  isStarting = true
  try {
    const now = await $.clock.now()
    let count = 0
    for (const { id, review } of openItems(await read($, list))) {
      if (count === MOST_STARTS) {
        return
      }
      // The owner may be about to change an answer or to ask for a change with c on the review open here, and g is one key away there.
      if ((await read($, reviewing)).item === id) {
        continue
      }
      const path = review ? expand(review) : ''
      const data = path !== '' ? (await loadReview($, path)).data : undefined
      const turn = data ? claudeTurn(data, (await stepNow($, data)).now, path) : undefined
      // Another session may show this review, and an answer given there in the last minute may still change or get a note with c.
      const isFresh = (data?.decisions ?? []).some(one => now - (Date.parse(one.answer?.at ?? '') || 0) < ANSWER_WAIT_MS)
      if (!data || !turn || isFresh) {
        continue
      }
      // The row is checked on the file as it is at the write, since another session may have taken it since this tick read it.
      if (!(await claim($, id, turn.key, one => !one.done && !one.removed && !one.delegated && !one.kept && one.started?.key !== turn.key))) {
        continue
      }
      count += 1
      // The owner reads this prompt in the chat, so its first line says nobody typed it.
      const text = `${AUTO_LINE}\n${turn.text}`
      const drop = await handOverRow($, id, text, true)
      $.ui.toast(drop === undefined ? `${data.task}: Claude started by itself: ${turn.label}` : `${data.task}: Not handed over: ${drop}`)
    }
  } finally {
    isStarting = false
  }
}

// d marks a send step as sent by the owner and a do step as done, h a wait step as happened, and d takes any of these marks back.
const markSent = async ($: EngineInterface, id: string, isSent: boolean) => {
  const cur = await read($, reviewing)
  const at = await stampOf($)
  const saved = await saveReview($, cur.path, data => withMark(data, id, isSent ? { at, by: 'owner' } : null))
  if (saved) {
    const kind = stepsOf(saved).find(one => one.id === id)?.kind
    const marked = kind === 'wait' ? 'Marked as happened.' : kind === 'do' ? 'Marked as done.' : 'Marked as sent.'
    await update($, reviewing, one => ({ ...one, note: isSent ? marked : 'The mark is taken back.' }))
  }
}

const saveDraft = async ($: EngineInterface, file: string, text: string) => {
  const failure = await $.fs.write(expand(file), text).then(
    () => '',
    (reason: unknown) => `Cannot write ${file}: ${String(reason)}`,
  )
  await update($, reviewing, cur => ({ ...cur, mode: failure === '' ? '' : cur.mode, note: failure || 'Saved.' }))
  await reread($)
  if (failure === '') {
    await $.ui.focus({ requestId: PANE, key: 'review-n' }).catch(() => undefined)
  }
}

const cut = (text: string) => (text.length > CONTEXT_CHARS ? `${text.slice(0, CONTEXT_CHARS)}\n[cut at ${CONTEXT_CHARS} of ${text.length} characters]` : text)

const mediaLine = (media: ReviewMedia) => `Picture ${media.title ?? ''}: ${media.caption ?? ''} (${media.frames ?? media.image ?? ''})`

// The page as Claude reads it, with the whole text of the draft it shows.
const pageText = async ($: EngineInterface, data: Review, page: string) => {
  const decision = decisionOf(data, page)
  const draft = draftOf(data, page)
  if (page === 'next') {
    const { now } = await stepNow($, data)
    const file = draft ? await readText($, draft) : undefined
    return [
      'The last page: the one next step that moves the task on.',
      now.kind === 'blocked' ? `${now.open} decisions are still open, so nothing else moves.` : '',
      now.kind === 'claude' ? `Claude continues: ${now.why.join(' ')}` : '',
      now.kind === 'run' ? `Run step "${now.step.label}": the owner runs ${now.step.send} themself, the pane never does. ${(now.step.does ?? []).join(' ')}` : '',
      now.kind === 'run' ? (now.isRunnable ? 'The practice run passed and the scripts are unchanged since.' : `Not ready to run: ${now.why}.`) : '',
      now.kind === 'send' ? `Send step: the owner sends this text by hand to ${now.step.to || 'the thread'}, ${now.step.where}.` : '',
      ...(draft && file ? [`${draft}:`, file.error || file.text, `To change it, give its whole new text between a line <file path="${draft}"> and a line </file>.`] : []),
      now.kind === 'do' ? `Do step "${now.step.label}": the owner does it by hand, then marks it done. How: ${now.step.how}` : '',
      now.kind === 'do' && now.step.link ? `Where: ${now.step.link}` : '',
      now.kind === 'wait' ? `Nothing for the owner now: waits for ${now.step.when}.` : '',
      now.kind === 'done' ? 'Every step is done.' : '',
      now.kind === 'none' ? 'The review lists no next step.' : '',
      ...laterOf(data, now).map(one => `Then: ${one.label}`),
      ...(data.decisions ?? []).map(one => `Decision ${one.question} ${one.answer ? `Answered: ${answerOf(one)}.` : 'Not answered yet.'}`),
      ...(data.proof?.tests ?? []).map(one => `Test ${one.name}: ${one.result}`),
    ].filter(line => line !== '')
  }
  if (decision) {
    return [
      `Decision: ${decision.question}`,
      decision.context ?? '',
      ...(decision.options ?? []).map(one => `Option ${one.id}: ${one.label}${one.id === decision.recommended ? ' (recommended)' : ''}${one.effect ? `. Then: ${one.effect}` : ''}`),
      decision.answer ? `The owner answered: ${answerOf(decision)}.` : 'Not answered yet.',
      ...(decision.media ?? []).map(mediaLine),
    ]
  }
  if (draft) {
    const file = await readText($, draft)
    const reply = data.proof?.replies?.[replyAt(page)]
    return [
      reply ? `Reply draft to ${reply.where}${isPosted(data, reply) ? ', already posted' : ''}.` : `${PAGE_TITLES[page]} draft.`,
      `${draft}:`,
      file.error || file.text,
      `To change it, give its whole new text between a line <file path="${draft}"> and a line </file>.`,
    ]
  }
  if (page === 'proof:media') {
    return (data.proof?.media ?? []).map(mediaLine)
  }
  if (page === 'proof:tests') {
    return (data.proof?.tests ?? []).map(one => `Test ${one.name}: ${one.result}${one.note ? ` (${one.note})` : ''}`)
  }
  return ['The summary of the work, given above.']
}

const briefOf = async ($: EngineInterface, data: Review, page: string) => {
  const files = await Promise.all(
    (data.context ?? []).map(async path => {
      const file = await readText($, path)
      return file.error || `--- ${path} ---\n${cut(file.text)}`
    }),
  )
  return [
    `Task ${data.task}, page ${page} of its review.`,
    data.summary ? `Summary of the work: ${data.summary}` : '',
    '',
    'The page:',
    ...(await pageText($, data, page)),
    ...(files.length > 0 ? ['', 'Context files:', ...files] : []),
    '',
    'The thread on this page, its last line the question to answer:',
    ...(data.chat?.[page] ?? []).map(line => `${line.role === 'user' ? 'Owner' : 'Claude'}: ${line.text}`),
  ].join('\n')
}

// Only the draft the page shows is written, and the answer says so in place of the text.
const rewrite = async ($: EngineInterface, answer: string, draft: string | undefined) => {
  let text = answer
  for (const [block = '', path = '', body = ''] of answer.matchAll(DRAFT)) {
    if (draft !== undefined && expand(path) === expand(draft)) {
      const failure = await $.fs.write(expand(draft), `${body}\n`).then(
        () => '',
        (reason: unknown) => String(reason),
      )
      text = text.replace(block, failure === '' ? `(rewrote ${path})` : `(could not write ${path}: ${failure})`)
    }
  }
  return text.trim()
}

// The answer joins the thread of the page it was asked on, wherever the pane is by then.
const answerAsk = async ($: EngineInterface, id: string, answer: string, why: string) => {
  const one = (await read($, asks))[id]
  if (!one || one.status !== 'thinking') {
    return
  }
  const { data } = await loadReview($, one.path)
  const text = answer.trim() === '' ? '' : await rewrite($, answer, data ? draftOf(data, one.page) : undefined)
  const at = await stampOf($)
  const saved = text === '' ? undefined : await saveReview($, one.path, review => withLine(review, one.page, { role: 'claude', text, at }))
  const failure = text === '' ? `Claude did not answer: ${why || 'an empty reply'}.` : saved ? '' : 'The answer could not be saved.'
  const settled: ReviewAsk = failure === '' ? { ...one, status: 'done' } : { ...one, status: 'failed', error: failure }
  await update($, asks, all => ({ ...all, [id]: settled }))
}

// The question is saved before Claude sees it, so the thread keeps it whatever happens next.
const askClaude = async ($: EngineInterface, page: string, question: string) => {
  const text = question.trim()
  const { path } = await read($, reviewing)
  if (text === '' || path === '') {
    return
  }
  const at = await stampOf($)
  const saved = await saveReview($, path, data => withLine(data, page, { role: 'user', text, at }))
  if (!saved) {
    return
  }
  // The field for the next question takes the keys, so a follow-up needs no key first.
  void $.ui.focus({ requestId: PANE, key: `ask-${(saved.chat?.[page] ?? []).filter(line => line.role === 'user').length}` }).catch(() => undefined)
  const id = crypto.randomUUID().slice(0, 8)
  // Only settled questions are dropped, so an answer still to come always finds its question.
  await update($, asks, all => {
    const entries: [string, ReviewAsk][] = [...Object.entries(all), [id, { path, page, status: 'thinking', at }]]
    return Object.fromEntries(entries.filter(([, one], index) => one.status === 'thinking' || index >= entries.length - 20))
  })
  const prompt = await briefOf($, saved, page)
  // The agent's answer comes with the end of its turn, which names the question through the agent's description.
  const spawned = await $.agent.spawn({ subagentType: `todos:${AGENT}`, description: ASK + id, prompt, model: ASK_MODEL }).catch((reason: unknown) => ({ deny: String(reason) }))
  if (spawned.deny === undefined) {
    const agentId = spawned.agentId
    if (agentId !== undefined) {
      await update($, asks, all => {
        const one = all[id]
        return one ? { ...all, [id]: { ...one, agentId } } : all
      })
    }
    return
  }
  // Where no agent can run, one completion answers from what came with the question.
  const ask = (model: string) =>
    $.model
      .complete({ model, system: rules(), prompt, maxTokens: 4000, timeoutMs: 120000 })
      .catch((reason: unknown) => ({ isAnswered: false as const, reason: String(reason), isRefused: true }))
  const first = await ask(ASK_MODEL)
  // An account without Opus has that model refused before any request, so the session's own model answers in its place.
  const fallback = !first.isAnswered && 'isRefused' in first ? await $.session.model().catch(() => '') : ''
  const reply = fallback !== '' && fallback !== ASK_MODEL ? await ask(fallback) : first
  await answerAsk($, id, reply.isAnswered ? reply.text : '', reply.isAnswered ? '' : reply.reason)
}

// The review takes the place of the list in this pane, which holds the keys, since a pane cannot hand them to another.
const review = async ($: EngineInterface, id: string) => {
  await update($, choosing, () => '')
  const item = (await read($, list)).items.find(one => one.id === id)
  if (!item?.review) {
    return
  }
  const path = expand(item.review)
  const { data } = await loadReview($, path)
  const task = data?.task ?? item.tasks[0] ?? item.id
  const page = data ? firstPage(data) : ''
  await update($, reviewing, () => ({ ...NO_REVIEW, item: item.id, path, task, page }))
  seenReview = await snapshot($, await read($, reviewing))
  // The review reads better wide, so it asks for the widest dock, and the list gets its own width back.
  await $.ui.open({ id: PANE, title: 'Todos', columns: WIDE, focus: true }).catch(() => undefined)
  await $.ui.focus({ requestId: PANE, key: 'review-n' }).catch(() => undefined)
  await playFrames($, data ? mediaOf(data, page)[0] : undefined)
}

// b brings the list back, on the row the review was opened from.
const leaveReview = async ($: EngineInterface) => {
  const { item } = await read($, reviewing)
  stopFrames()
  await update($, reviewing, () => NO_REVIEW)
  await $.ui.open({ id: PANE, title: 'Todos', columns: WIDE, focus: true }).catch(() => undefined)
  await select($, item)
}

// Another agent may rewrite the review, the draft on its page or a script, so the review is drawn again when one changed.
// The note spoke of the page as it was, such as a copy of a step that is now done, so it goes.
const pollReview = async ($: EngineInterface) => {
  const text = await snapshot($, await read($, reviewing))
  if (text !== seenReview) {
    seenReview = text
    await update($, reviewing, one => ({ ...one, stamp: one.stamp + 1, note: '' }))
  }
}

const expireAsks = async ($: EngineInterface) => {
  const now = await $.clock.now()
  const isLate = (one: ReviewAsk) => one.status === 'thinking' && now - Date.parse(one.at) > ASK_TIMEOUT_MS
  if (Object.values(await read($, asks)).some(isLate)) {
    const error = `Claude did not answer within ${ASK_TIMEOUT_MS / 60000} minutes.`
    await update($, asks, all => Object.fromEntries(Object.entries(all).map(([id, one]) => [id, isLate(one) ? { ...one, status: 'failed' as const, error } : one])))
  }
}

// The review in place of the list: the page shown, its pictures, its question or proof, and the thread with Claude on that page.
const drawReview = async ($: EngineInterface, e: RenderInput<'Pane'>) => {
  const table = $.ui.resolve(e)
  const { Box, Text, Button, Input, Markdown } = table
  // Only the terminal draws pictures, and one that cannot shows the caption in their place.
  const Image = 'Image' in table ? table.Image : undefined
  const cur = await read($, reviewing)
  const back = <Button key="review-b" hotkey="b" plain label="back to the list" onPress={() => void leaveReview($)} />
  const { data, error } = await loadReview($, cur.path)
  if (!data) {
    return (
      <Box flexDirection="column">
        <Text dimColor wrap="wrap">
          {error}
        </Text>
        {back}
      </Box>
    )
  }
  const pages = pagesOf(data)
  const page = pages.includes(cur.page) ? cur.page : (pages[0] ?? 'next')
  const decision = decisionOf(data, page)
  const options = decision?.options ?? []
  const media = mediaOf(data, page)
  const shownMedia = media[cur.media] ?? media[0]
  const dir = shownMedia?.frames ? expand(shownMedia.frames) : ''
  const frameAt = player && player.dir === dir ? player.at : 1
  const path = dir !== '' ? frameOf(dir, frameAt) : shownMedia?.image ? expand(shownMedia.image) : ''
  const pic =
    path === ''
      ? { png: '', error: '' }
      : await picture($, path).then(
          png => ({ png, error: '' }),
          (reason: unknown) => ({ png: '', error: `Cannot read ${path}: ${String(reason)}` }),
        )
  const size = pic.png === '' ? undefined : sizeOf(pic.png)
  const room = Math.max(1, Math.min(e.props.bodyColumns, 80))
  // A cell is about twice as tall as it is wide, and the terminal stretches a picture to its box.
  // So a picture held to 16 rows is narrowed to keep its proportions.
  const rows = size ? Math.max(1, Math.min(16, Math.round((room * size.height) / size.width / 2))) : 1
  const columns = size ? Math.max(1, Math.min(room, Math.round((rows * 2 * size.width) / size.height))) : room
  const alt = shownMedia?.caption ?? shownMedia?.title ?? 'picture'
  const draft = draftOf(data, page)
  const reply = data.proof?.replies?.[replyAt(page)]
  const file = draft ? await readText($, draft) : { text: '', error: '' }
  const thread = data.chat?.[page] ?? []
  const mine = Object.values(await read($, asks)).filter(one => one.path === cur.path && one.page === page)
  const last = mine.at(-1)
  // Each question of the owner's gives a new key, so the field empties for the next one and keeps what they type while Claude answers.
  const askKey = `ask-${thread.filter(line => line.role === 'user').length}`
  const [subject = '', ...rest] = file.text.split('\n')
  const body = rest.join('\n').trim()
  const decisions = data.decisions ?? []
  // The header names the three parts of a review, and the one this page belongs to is bold.
  const part = decision ? 'decide' : page === 'next' ? 'next' : 'check'
  const todos = await read($, list)
  const item = todos.items.find(one => one.id === cur.item)
  const step = page === 'next' ? await stepNow($, data) : undefined
  const shown = step ? stepKey(step.now, step.proof, file.text) : ''
  const nextBody = step
    ? await drawNext($, e, {
        data,
        current: step.now,
        proof: step.proof,
        draft: file,
        mode: cur.mode,
        now: await $.clock.now(),
        action: item?.action ?? '',
        isDelegated: !!item?.delegated,
        isWaiting: !!item && isBack(item, (await read($, steps))[item.id], todos.checkedAt),
        tests: testsLine(data),
        act: () => void actOnStep($, shown, false),
        copy: () => void actOnStep($, shown, true),
        mark: (id, isSent) => void markSent($, id, isSent),
        edit: () => void openEditor($),
        save: (path, value) => void saveDraft($, path, value),
      })
    : undefined

  // Lines that run across a wide terminal are hard to read, so the review keeps to about 100 columns.
  return (
    <Box flexDirection="column" gap={1} width={Math.min(e.props.bodyColumns, 100)}>
      {swallow(Box, Button)}
      <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
        <Button key="review-n" hotkey="j" plain label="next" onPress={() => void turnPage($, 1)} />
        <Button key="review-p" hotkey="k" plain label="prev" onPress={() => void turnPage($, -1)} />
        <Text color={BLUE}>
          {cur.task} · <Text bold={part === 'decide'}>{decisions.length === 0 ? 'Nothing to decide' : `Decide ${decisions.filter(one => one.answer).length} of ${decisions.length}`}</Text> ·{' '}
          <Text bold={part === 'check'}>Check</Text> · <Text bold={part === 'next'}>Next step</Text>
        </Text>
        <Text dimColor>{pages.map(one => (one === page ? '●' : '○')).join('')}</Text>
        {back}
      </Box>
      {shownMedia && (
        <Box flexDirection="column">
          {pic.error !== '' && (
            <Text dimColor wrap="wrap">
              {pic.error}
            </Text>
          )}
          {pic.png !== '' && !size && (
            <Text dimColor wrap="wrap">
              {path} is not a picture the terminal can draw.
            </Text>
          )}
          {size && Image && <Image key="media" source={{ png: pic.png }} columns={columns} rows={rows} alt={alt} />}
          {size && !Image && (
            <Text dimColor wrap="wrap">
              {alt}
            </Text>
          )}
          <Text dimColor wrap="wrap">
            {[shownMedia.title, shownMedia.caption].filter(Boolean).join(': ')}
          </Text>
          <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
            {dir !== '' && <Button key="review-s" hotkey="s" plain label={cur.paused ? 'play' : 'pause'} onPress={() => void pauseFrames($, shownMedia)} />}
            <Button key="review-o" hotkey="o" plain label="open in the player" onPress={() => void openPlayer($)} />
            {media.length > 1 && <Button key="review-v" hotkey="v" plain label={`next picture (${cur.media + 1}/${media.length})`} onPress={() => void nextPicture($)} />}
          </Box>
        </Box>
      )}
      {decision && (
        <Box flexDirection="column" borderStyle="round" borderColor={decision.answer ? GREEN : RED} paddingX={1}>
          <Text bold color={decision.answer ? GREEN : RED}>
            {decision.answer ? '✓ DECIDED' : '● YOUR DECISION'}
          </Text>
          <Text bold wrap="wrap">
            {decision.question}
          </Text>
          {bullets(decision.context) !== '' && <Markdown text={bullets(decision.context)} />}
          {!decision.answer && options.some(option => option.id === decision.recommended) && (
            <Text bold color={GREEN} wrap="wrap">
              ★ Recommended: {options.find(option => option.id === decision.recommended)?.label}
            </Text>
          )}
        </Box>
      )}
      {decision && (
        <Box flexDirection="column">
          {options.map((option, at) => (
            <Box key={`option-${option.id}`} flexDirection="column">
              <Button
                key={`review-${at + 1}`}
                hotkey={at < 9 ? String(at + 1) : undefined}
                plain
                label={`${option.label}${option.id === decision.recommended ? ' · recommended' : ''}${THEN[option.then ?? ''] ?? ''}`}
                onPress={() => void answerDecision($, decision.id, option.id, '')}
              />
              {option.effect && (
                <Box paddingLeft={3}>
                  <Text dimColor italic wrap="wrap">
                    {option.effect}
                  </Text>
                </Box>
              )}
            </Box>
          ))}
          <Button key="review-other" hotkey={options.length < 9 ? String(options.length + 1) : undefined} plain label="other answer" onPress={() => void openField($, 'other', 'other')} />
          {cur.mode === 'other' && <Input key="other" rows={4} label="your answer" placeholder="Enter saves · ↑ leaves the box" submitLabel="save" onSubmit={value => void answerDecision($, decision.id, 'other', value)} />}
          {decision.answer && (
            <Text bold color={GREEN} wrap="wrap">
              Answered: {answerOf(decision)}.
              {asksWork(decision) && AUTO_CLAUDE ? ' Claude starts on it by itself one minute after your answer, once you leave this page.' : ''}
              {' Another digit changes it, j goes on.'}
            </Text>
          )}
        </Box>
      )}
      {page === 'proof:summary' && (
        <Box flexDirection="column" borderStyle="round" borderColor={BLUE} paddingX={1}>
          <Text bold color={BLUE}>
            WHAT CHANGED
          </Text>
          <Markdown text={data.summary ?? ''} />
        </Box>
      )}
      {page === 'proof:media' && (
        <Box flexDirection="column">
          <Text bold color={BLUE}>
            PICTURES
          </Text>
          {media.map((one, at) => (
            <Text dimColor={at !== cur.media} wrap="wrap">
              {at === cur.media ? '▸ ' : '  '}
              {one.title ?? one.caption ?? `picture ${at + 1}`}
            </Text>
          ))}
        </Box>
      )}
      {page === 'proof:tests' && (
        <Box flexDirection="column" borderStyle="round" borderColor={BLUE} paddingX={1}>
          <Text bold color={BLUE}>
            TESTS
          </Text>
          {(data.proof?.tests ?? []).map(one => {
            const mark = markOf(one.result, one.note)
            return (
              <Text wrap="wrap">
                <Text bold color={mark.color}>
                  {mark.icon}{' '}
                </Text>
                <Text bold>{one.name}</Text>: {one.result}
                {one.note && (
                  <Text dimColor italic>
                    {' '}
                    · {one.note}
                  </Text>
                )}
              </Text>
            )
          })}
        </Box>
      )}
      {draft && page !== 'next' && (
        <Box flexDirection="column" borderStyle="round" borderColor={reply ? YELLOW : BLUE} paddingX={1}>
          <Text bold color={reply ? YELLOW : BLUE}>
            {page === 'proof:commit' ? 'COMMIT MESSAGE' : page === 'proof:pr_body' ? 'PR DESCRIPTION' : reply && isPosted(data, reply) ? 'REPLY, ALREADY POSTED' : 'REPLY TO POST'}
          </Text>
          {reply && (
            <Text color={isPosted(data, reply) ? GREEN : YELLOW} wrap="wrap">
              {reply.where}
              {isPosted(data, reply) ? ' · posted' : ' · not posted'}
            </Text>
          )}
          {file.error !== '' && (
            <Text dimColor wrap="wrap">
              {file.error}
            </Text>
          )}
          {file.error === '' && cur.mode !== 'edit' && page === 'proof:commit' && (
            <Box flexDirection="column">
              <Text bold wrap="wrap">
                {subject}
              </Text>
              {body !== '' && <Text wrap="wrap">{body}</Text>}
            </Box>
          )}
          {file.error === '' && cur.mode !== 'edit' && page !== 'proof:commit' && <Markdown text={file.text} />}
          {reply && file.error === '' && cur.mode !== 'edit' && (
            <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
              <Button key="review-y" hotkey="y" plain label="copy the text" onPress={() => void copyDraft($, draft)} />
              <Button key="review-w" hotkey="e" plain label="edit in the text editor" onPress={() => void openEditor($)} />
            </Box>
          )}
          {reply && file.error === '' && cur.mode === 'edit' && (
            <Input key="edit" rows={Math.min(12, Math.max(4, file.text.split('\n').length))} value={file.text} label="reply" placeholder="Enter saves" submitLabel="save" onSubmit={value => void saveDraft($, draft, value)} />
          )}
          {/* Letters type into the field, so the way out of it is Down to this button, then Enter. */}
          {reply && file.error === '' && cur.mode === 'edit' && <Button key="review-cancel" plain label="cancel the edit (↓ from the field, then Enter)" onPress={() => void openField($, 'edit', 'edit')} />}
        </Box>
      )}
      {nextBody}
      {cur.note !== '' && (
        <Text dimColor wrap="wrap">
          {cur.note}
        </Text>
      )}
      <Box flexDirection="column">
        {thread.map(line =>
          line.role === 'user' ? (
            <Text wrap="wrap">
              <Text bold color={BLUE}>
                you:{' '}
              </Text>
              {line.text}
            </Text>
          ) : (
            <Box flexDirection="column">
              <Text bold color={ORANGE}>
                Claude:
              </Text>
              <Markdown text={line.text} />
            </Box>
          ),
        )}
        {mine.some(one => one.status === 'thinking') && <Text dimColor>Claude is thinking…</Text>}
        {last?.status === 'failed' && <Text color={RED}>{last.error}</Text>}
        <Button key="review-a" hotkey="a" plain label="ask Claude about this page" onPress={() => void $.ui.focus({ requestId: PANE, key: askKey }).catch(() => undefined)} />
        <Input key={askKey} rows={3} label="your question" placeholder="Enter asks · ↑ leaves the box" submitLabel="ask" onSubmit={value => void askClaude($, page, value)} />
        <Button key="review-c" hotkey="c" plain label="tell Claude what to change" onPress={() => void openField($, 'change', 'change')} />
        {cur.mode === 'change' && (
          <Input key="change" rows={3} label="what to change" placeholder="Enter hands it to Claude · ↑ leaves the box" submitLabel="hand over" onSubmit={value => void askChange($, titleOf(data, page), value)} />
        )}
      </Box>
    </Box>
  )
}

// Efforts come written as "1 day", "1d" or "1 h", and the column shows each in one short form such as 10m, 1-2h or 3d.
const effortOf = (text: string) =>
  text.replace(/(\d+(?:\s*-\s*\d+)?)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)\b/gi, (_, amount: string, unit: string) => `${amount.replace(/\s+/g, '')}${unit[0].toLowerCase()}`)

export const register: Register = (on, options) => {
  // The options are the userConfig values of the manifest, every default filled in.
  useOptions(options)

  on('session.start', async ($, e, next) => {
    // The settings come first, since every path below reads them.
    // Each problem is one toast, and none stops the pane.
    for (const problem of await loadSettings($)) {
      $.ui.toast(problem)
    }
    await $.command.register({ name: 'todos', description: 'Open or close your todo pane: what others wait on first, then work still in development, then tasks nobody took yet' })
    await $.agent.register({ name: AGENT, description: 'Answers the questions asked in the todos review pane, which runs it itself.', prompt: rules(), tools: ['Read', 'Bash'], model: ASK_MODEL, effort: 'low', maxTurns: 12 }).catch(() => undefined)
    // The local check makes no network call, and it runs where the plugin folder is known, so the header can count what is missing.
    // The picture of the header is drawn there too, by a script of the plugin folder.
    if (settings().pluginRoot !== '') {
      void checkConnections($, false)
      void drawLogo($)
    }
    await tick($, true)
    await loadCands($)
    $.clock.every(15000, () => {
      void tick($, false)
      void loadCands($)
      void pollReview($)
      void expireAsks($)
    })
    if ((await allKeys($)).length > 0) {
      void $.ui.open({ id: PANE, title: 'Todos', columns: WIDE })
    }

    return next(e)
  })

  // The workspace rules ride in the system prompt while the guard setting is on.
  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    if (!settings().guard) {
      return result
    }
    return { sections: [...result.sections, { id: 'todos:rules', text: rulesSection(settings()), scope: 'session' as const }] }
  })

  on('command.run', { command: 'todos' }, async $ => {
    if ((await $.ui.panes()).some(pane => pane.id === PANE)) {
      await $.ui.close({ id: PANE })

      return { text: 'Todos pane closed. Run /todos to open it again.' }
    }
    await load($)
    await loadCands($)
    await $.ui.open({ id: PANE, title: 'Todos', columns: WIDE, focus: true })
    await select($, current(await allKeys($), await read($, cursor)))

    return { text: 'Todos pane opened with the keyboard in it: j/k move, Enter details, m review, x do(ne), u undo, r refresh, e estimate all, c connections, ctrl+x tab back to the chat.' }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const result = await next(e)
    await forget($)

    return result
  })

  // A click moves the engine's focus ring, so the selection follows it.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    // The ring stays on the rows, so Enter can never press the done key by accident.
    if (e.origin.kind === 'person' && e.element?.startsWith('key-')) {
      return { deny: 'The focus stays on the rows.' }
    }
    const result = await next(e)
    const id = e.element
    if (id && (await allKeys($)).includes(id)) {
      await update($, cursor, () => id)
      await update($, choosing, cur => (cur === id ? cur : ''))
      await update($, picking, cur => (cur === id ? cur : ''))
      await reveal($, id)
    }

    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    if ((await read($, reviewing)).path !== '') {
      return drawReview($, e)
    }
    const table = $.ui.resolve(e)
    const { Box, Text, Button, Input } = table
    const Image = 'Image' in table ? table.Image : undefined
    if (await read($, showConnections)) {
      return drawConnections($, e, {
        hold: swallow(Box, Button),
        onBack: () => void update($, showConnections, () => false),
        onTest: () => void checkConnections($, true),
      })
    }
    const data = await read($, list)
    const pageId = await read($, noReview)
    const pageItem = pageId === '' ? undefined : openItems(data).find(item => item.id === pageId)
    if (pageItem) {
      return drawNoReview($, e, {
        item: pageItem,
        drafts,
        hold: swallow(Box, Button),
        onWrite: () => void writeReview($, pageId),
        onBack: () => void leaveNoReview($, pageId),
      })
    }
    const candData = await read($, cands)
    const problem = await read($, error)
    const open = openItems(data)
    const candOpen = openCands(candData)
    const selected = current(keysOf(data, candData), await read($, cursor))
    const shown = await read($, expanded)
    const choice = await read($, choosing)
    const picker = await read($, picking)
    const writer = await read($, writing)
    const doneCount = data.items.filter(item => item.done).length
    const removedCount = data.items.filter(item => item.removed && !item.done).length
    // The header counts follow the row colors, so a row counts once, under what it shows.
    const rowSteps = await read($, steps)
    const unseen = await read($, idle)
    const looks = new Map(open.map(item => [item.id, lookOf(item, rowSteps[item.id], data.checkedAt)]))
    const countOf = (tint: string) => open.filter(item => looks.get(item.id)?.tint === tint).length
    const agentCount = countOf('purple')
    const decisionCount = countOf('red')
    const readyCount = countOf('green')
    const waitingCount = countOf('yellow')
    const pending = await read($, refreshing)
    const isRefreshing = pending !== '' && pending === stamp(data)
    const isCandRefreshing = (await read($, candRefreshing)) !== ''
    const now = await $.clock.now()
    const estimatingCount = candOpen.filter(cand => isEstimating(cand, now)).length
    const candRemovedCount = candData.items.filter(cand => cand.removed).length
    const toDo = open.filter(item => !item.optional).length
    const width = Math.max(...open.map(item => effortOf(item.effort).length), 2)
    const taskWidth = Math.max(...open.map(item => item.tasks.join(' ').length), 0)
    // A row starts after the one-glyph toggle and a gap, and a gap sits on each side of a column line.
    const effortStart = 2 + (taskWidth > 0 ? taskWidth + 3 : 0)
    const bars = [...(taskWidth > 0 ? [2 + taskWidth + 1] : []), effortStart + width + 1]
    // The rules meet the column lines in junctions, so the list reads as a table.
    const ruleOf = (columns: number[], junction: string) => tableRule(e.props.bodyColumns, columns, junction)
    const rule = (junction: string) => ruleOf(bars, junction)
    // A possible task shows its difficulty once estimated, n/a for an estimate without one, and ? before.
    const level = (cand: Candidate) => cand.difficulty ?? (cand.estimatedAt ? 'n/a' : '?')
    const agentReady = (cand: Candidate) => READY.get(cand.readiness ?? '') ?? '?'
    // Each column is as wide as its header or its widest value.
    const candTaskWidth = Math.max(...candOpen.map(cand => cand.id.length), 'task'.length)
    const levelWidth = Math.max(...candOpen.map(cand => level(cand).length), 'size'.length)
    const readyWidth = Math.max(...candOpen.map(cand => agentReady(cand).length), 'agent'.length)
    const candBars = [2 + candTaskWidth + 1, 2 + candTaskWidth + 3 + levelWidth + 1, 2 + candTaskWidth + 3 + levelWidth + 3 + readyWidth + 1]
    const candRule = (junction: string) => ruleOf(candBars, junction)
    // Three spaces stand for each column line and its gaps, so every name starts where its column starts.
    const candHeader = `  ${'task'.padEnd(candTaskWidth)}   ${'size'.padEnd(levelWidth)}   ${'agent'.padEnd(readyWidth)}   name`

    // The row's own button only opens its details.
    // The choice keys never take the focus, so Enter can never settle a row.
    const row = (item: Todo) => {
      const isSelected = item.id === selected
      const isOpen = item.id === shown
      const isChoosing = item.id === choice
      const isPicking = item.id === picker
      const isWriting = item.id === writer
      const look = looks.get(item.id) ?? lookOf(item, undefined, data.checkedAt)
      const tint = TINTS[look.tint]

      return (
        <Box key={`row-${item.id}`} flexDirection="column" marginBottom={isOpen || isChoosing || isPicking || isWriting ? 1 : 0}>
          <Box flexDirection="row" gap={1}>
            <Button key={item.id} plain label={isOpen ? '▾' : '▸'} autoFocus={isSelected ? true : undefined} onPress={() => void toggle($, item.id)} />
            {taskWidth > 0 && (
              <Box width={taskWidth} flexShrink={0}>
                <Text bold={item.mvp ? true : undefined} color={tint}>{item.tasks.join(' ')}</Text>
              </Box>
            )}
            {taskWidth > 0 && <Text dimColor>│</Text>}
            <Box width={width} flexShrink={0}>
              <Text bold color={tint}>{effortOf(item.effort)}</Text>
            </Box>
            <Text dimColor>│</Text>
            <Box flexGrow={1} flexShrink={1}>
              <Text wrap="wrap">
                {item.mvp && <Text bold inverse>{' MVP '}</Text>}
                {item.mvp && <Text> </Text>}
                <Text bold inverse={isSelected ? true : undefined} color={tint}>
                  {item.name}
                </Text>
                {item.isNew && <Text dimColor color={tint}> new</Text>}
                {item.optional && <Text dimColor color={tint}> optional</Text>}
                {look.tail !== '' && <Text color={tint} dimColor={tint ? undefined : true}> · {look.tail}</Text>}
                {item.delegated && unseen.includes(item.id) && <Text dimColor> · no agent seen here</Text>}
              </Text>
            </Box>
          </Box>
          {isChoosing && (
            <Box flexDirection="row" flexWrap="wrap" columnGap={2} paddingLeft={2}>
              <Button key="key-1" hotkey="1" plain label="done" onPress={() => void settle($, item.id, { done: true })} />
              <Button key="key-2" hotkey="2" plain label="do it yourself in a subagent" onPress={() => void pick($, item.id)} />
              <Button key="key-3" hotkey="3" plain label="not needed, remove" onPress={() => void settle($, item.id, { removed: true })} />
              <Button key="key-4" hotkey="4" plain label="wtf and TLDR" onPress={() => void explain($, item.id)} />
              <Button key="key-5" hotkey="5" plain label="message Claude" onPress={() => void compose($, item.id)} />
              <Text dimColor>x: cancel</Text>
            </Box>
          )}
          {isPicking && (
            <Box flexDirection="row" flexWrap="wrap" columnGap={2} paddingLeft={2}>
              <Text dimColor>models:</Text>
              {settings().mixes.map((model, at) => (
                <Button key={`key-m${at + 1}`} hotkey={String(at + 1)} plain label={model.label} onPress={() => void delegate($, item.id, model)} />
              ))}
              <Text dimColor>x: cancel</Text>
            </Box>
          )}
          {isWriting && (
            <Box paddingLeft={2}>
              <Input key="message" label="to Claude:" placeholder="Enter sends, Esc leaves the field" submitLabel="send" onSubmit={value => void send($, item.id, value)} />
            </Box>
          )}
          {isOpen && (
            <Box flexDirection="column" paddingLeft={2}>
              {item.prs.length > 0 && <Text dimColor>{item.prs.join(' ')}</Text>}
              <Text wrap="wrap">{item.action}</Text>
              {item.details && <Text dimColor wrap="wrap">{item.details}</Text>}
              {(item.links ?? []).map(link => (
                <Text dimColor>{link}</Text>
              ))}
            </Box>
          )}
        </Box>
      )
    }

    const candRow = (cand: Candidate) => {
      const key = C + cand.id
      const isSelected = key === selected
      const isOpen = key === shown
      const isChoosing = key === choice
      const tint = isEstimating(cand, now) ? PURPLE : undefined

      return (
        <Box key={`row-${key}`} flexDirection="column" marginBottom={isOpen || isChoosing ? 1 : 0}>
          <Box flexDirection="row" gap={1}>
            <Button key={key} plain label={isOpen ? '▾' : '▸'} autoFocus={isSelected ? true : undefined} onPress={() => void toggle($, key)} />
            <Box width={candTaskWidth} flexShrink={0}>
              <Text color={tint}>{cand.id}</Text>
            </Box>
            <Text dimColor>│</Text>
            <Box width={levelWidth} flexShrink={0}>
              <Text bold color={tint}>{level(cand)}</Text>
            </Box>
            <Text dimColor>│</Text>
            <Box width={readyWidth} flexShrink={0}>
              <Text color={tint}>{agentReady(cand)}</Text>
            </Box>
            <Text dimColor>│</Text>
            <Box flexGrow={1} flexShrink={1}>
              <Text wrap="wrap">
                <Text bold inverse={isSelected ? true : undefined} color={tint}>
                  {cand.name}
                </Text>
                <Text dimColor color={tint}> {cand.priority.toLowerCase()}</Text>
                {isEstimating(cand, now) && <Text color={PURPLE}> · estimating…</Text>}
              </Text>
            </Box>
          </Box>
          {isChoosing && (
            <Box flexDirection="row" flexWrap="wrap" columnGap={2} paddingLeft={2}>
              <Button key="key-c1" hotkey="1" plain label="estimate difficulty" onPress={() => void estimate($, key)} />
              <Button key="key-c2" hotkey="2" plain label="not interested, remove" onPress={() => void dismiss($, key)} />
              <Text dimColor>x: cancel</Text>
            </Box>
          )}
          {isOpen && (
            <Box flexDirection="column" paddingLeft={2}>
              <Text dimColor>
                {cand.priority} priority, created {cand.created}
                {cand.tags.length > 0 ? `, ${cand.tags.join(', ')}` : ''}
              </Text>
              {cand.estimate && <Text wrap="wrap">{cand.estimate}</Text>}
              {cand.estimatedAt && (
                <Text dimColor>
                  estimated {cand.estimatedAt.slice(0, 10)}
                  {cand.readiness ? `, ${cand.readiness}` : ''}
                  {cand.clarity ? `, clarity ${cand.clarity}/5` : ''}
                </Text>
              )}
              <Text dimColor>{taskUrl(cand.id)}</Text>
            </Box>
          )}
        </Box>
      )
    }

    // The header is the person's picture, else the login in the accent or a hint where none is set.
    // The count of connections the last check found missing follows it.
    const s = settings()
    const missing = missingOf(await read($, connections))
    const missingText = `${missing} ${missing === 1 ? 'connection' : 'connections'} missing (c)`
    const logo = Image ? await logoOf($, e.props.bodyColumns) : undefined
    return (
      <Box flexDirection="column" gap={1}>
        {swallow(Box, Button)}
        {logo && Image ? (
          <Image key="logo" source={{ png: logo.png }} columns={logo.columns} rows={logo.rows} alt={s.login !== '' ? `${s.login} · todos` : 'todos'} />
        ) : (
          <Text>
            {s.login !== '' ? (
              <Text bold color={ACCENT}>
                {s.login}
              </Text>
            ) : (
              <Text bold>todos</Text>
            )}
            {s.login !== '' ? <Text dimColor> · todos</Text> : <Text color={ACCENT}> · set your login in /config</Text>}
            {missing > 0 && <Text color={ACCENT}> · {missingText}</Text>}
          </Text>
        )}
        {logo && Image && missing > 0 && <Text color={ACCENT}>{missingText}</Text>}
        <Text>
          <Text bold>{toDo} to do</Text>
          {agentCount > 0 && <Text color={PURPLE}> · {agentCount} in progress with an agent</Text>}
          {decisionCount > 0 && <Text color={RED}> · {decisionCount} need a decision</Text>}
          {readyCount > 0 && <Text color={GREEN}> · {readyCount} ready to push</Text>}
          {waitingCount > 0 && <Text color={YELLOW}> · {waitingCount} waiting for you</Text>}
          {doneCount > 0 && <Text dimColor> · {doneCount} done</Text>}
          {removedCount > 0 && <Text dimColor> · {removedCount} removed</Text>}
          {data.checked && <Text dimColor> · checked {data.checked}</Text>}
          {isRefreshing && <Text color={PURPLE}> · refreshing…</Text>}
        </Text>
        <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
          <Button key="key-j" hotkey="j" plain label="next" onPress={() => void move($, 1)} />
          <Button key="key-k" hotkey="k" plain label="prev" onPress={() => void move($, -1)} />
          <Button key="key-m" hotkey="m" plain label="review" onPress={() => void openReview($)} />
          <Button key="key-x" hotkey="x" plain label="do(ne)" onPress={() => void choose($)} />
          <Button key="key-u" hotkey="u" plain label="undo" onPress={() => void undoLast($)} />
          <Button key="key-r" hotkey="r" plain label="refresh" onPress={() => void refresh($)} />
          <Button key="key-e" hotkey="e" plain label="estimate all" onPress={() => void estimateAll($)} />
          <Button key="key-c" hotkey="c" plain label="connections" onPress={() => void update($, showConnections, () => true)} />
          <Text dimColor>Enter: details  ctrl+x tab: chat</Text>
        </Box>
        {problem !== '' && <Text>{problem}</Text>}
        {open.length === 0 && problem === '' && (
          <Text dimColor>{hasFile ? 'Nothing left. The next sweep fills this list.' : 'No todo list yet. r builds it from your open pull requests and odoo.com tasks.'}</Text>
        )}
        {open.length > 0 && (
          <Box flexDirection="column">
            <Text dimColor wrap="clip">{rule('┬')}</Text>
            {open.flatMap((item, at) => [
              row(item),
              <Text key={`rule-${item.id}`} dimColor wrap="clip">
                {rule(at === open.length - 1 ? '┴' : '┼')}
              </Text>,
            ])}
          </Box>
        )}
        <Text>
          <Text bold>{candOpen.length} possibly to do</Text>
          {estimatingCount > 0 && <Text color={PURPLE}> · {estimatingCount} being estimated</Text>}
          {candRemovedCount > 0 && <Text dimColor> · {candRemovedCount} removed</Text>}
          {candData.checked && <Text dimColor> · checked {candData.checked}</Text>}
          {isCandRefreshing && <Text color={PURPLE}> · refreshing…</Text>}
        </Text>
        {candOpen.length === 0 && (
          <Text dimColor>
            {s.project === 0
              ? 'Set your odoo.com project id in /config to list the tasks nobody took yet.'
              : candData.checked
                ? 'No approved RD Spec task without an assignee.'
                : 'r looks for approved RD Spec tasks without an assignee.'}
          </Text>
        )}
        {candOpen.length > 0 && (
          <Box flexDirection="column">
            <Text dimColor wrap="clip">{candHeader}</Text>
            <Text dimColor wrap="clip">{candRule('┬')}</Text>
            {candOpen.flatMap((cand, at) => [
              candRow(cand),
              <Text key={`rule-${C}${cand.id}`} dimColor wrap="clip">
                {candRule(at === candOpen.length - 1 ? '┴' : '┼')}
              </Text>,
            ])}
          </Box>
        )}
      </Box>
    )
  })

  on('agent.offer', { agent: 'todos:review' }, () => ({ isOffered: false }))

  // The review pane shows each answer, so the main chat is not woken by the notice that its agent ended.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'task-notification') {
      const names = Object.entries(await read($, asks)).flatMap(([id, one]) => [ASK + id, ...(one.agentId ? [one.agentId] : [])])
      if (names.some(name => e.text.includes(name))) {
        return { drop: 'Answered in the todos review pane.' }
      }
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    const agentId = e.agentId
    const all = await read($, asks)
    if (agentId !== undefined && Object.values(all).some(one => one.status === 'thinking')) {
      // The spawn's agent id names the question, and where it gave none, the agent's description does.
      const known = Object.keys(all).find(key => all[key]?.agentId === agentId)
      const description = known === undefined ? ((await $.agent.list().catch(() => [])).find(agent => agent.id === agentId)?.description ?? '') : ''
      const id = known ?? (description.startsWith(ASK) ? description.slice(ASK.length) : '')
      if (all[id]) {
        await answerAsk($, id, e.reason === 'answer' ? e.answer : '', `it stopped (${e.reason})`).catch(() => undefined)
      }
    }

    return result
  })
}
