import { atom, read, update } from 'claude-code'
import type { EngineInterface, RenderInput } from 'claude-code'

import type { CurrentStep, DoStep, Review, ReviewDecision, ReviewDone, ReviewStep, RunProof, RunStep, SendPost, SendStep, WaitStep } from '../types'
import { expandPath, named, settings, tilde } from './settings'
import { isFallback, laterOf, sendLine, stepsOf } from './steps'

// The review side of the pane: the next step page, the prompts its keys send, and the posting of a draft.
// Every function that takes $ here is a function declaration, since $ crosses a file only into one.

// Nobody tried yet whether a filled line that starts with ! runs as a shell line on Enter.
// False makes g copy the line instead of filling the chat box.
// A filled line starting with ! reached the chat as a message, so g copies the line and the owner types the ! himself.
export const RUN_FILL = false
// The review asks for more columns than any terminal has, and the engine caps the dock at 45% of the terminal.
export const WIDE = 400

const RED = 'error'
const GREEN = 'success'
const YELLOW = 'warning'
const BLUE = 'suggestion'
const ORANGE = 'claude'
const PURPLE = 'merged'

const COPIED_LINE = 'Copied. In the chat box type ! first, then paste it and press Enter.'
const NOT_COPIED = 'Not copied: select the text with the mouse.'
const NOTHING_SENT = 'Nothing gets sent, posted or pushed, and no send script is run: such steps stay drafts for me.'
const todoFile = () => `${settings().notesDir}/todos.json`
// Each prompt that puts an agent on a row ends with these, so the row loses its purple once the agent ends.
const KEEP_MARKS = 'Read the review file again right before you write it, and keep every answer, chat line and done mark you did not set.'
const AGENT_NAME = "Put the task number in each agent's description."
const dropFlag = () => `When it ends, drop delegated on this item in ${todoFile()}.`
const reviewPy = () => named('tools/review/review.py')
const scanLine = () => `python3 ${reviewPy()} scan <check script>`
const schema = () => named('docs/review_schema.md')
// Every prompt the pane sends ends with this while the skillLine setting is on, so every session answers it the same way.
export const SKILL_LINE = 'Follow the todos:pane skill.'
export const skillLines = () => (settings().skillLine ? [SKILL_LINE] : [])
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// The line the owner runs in the chat, with the script path as the review file writes it.
export const runLine = (step: RunStep) => `bash ${step.send}`

// A key acts only on the step it was drawn for, and this names that step with what the key would run or copy.
// So a script path, a script or a draft that changed since the page was drawn is shown again first.
export const stepKey = (current: CurrentStep, proof: RunProof | undefined, draft: string) =>
  [
    current.kind,
    'step' in current && current.step ? current.step.id : '',
    current.kind === 'run' ? [current.isRunnable, current.step.send, proof?.hash ?? ''].join(':') : '',
    current.kind === 'send' ? draft : '',
  ].join(':')

// The answer in the words of the option picked, or in the owner's own for another answer.
export const answerOf = (decision: ReviewDecision) =>
  decision.answer?.option === 'other'
    ? `other: ${decision.answer.text ?? ''}`
    : ((decision.options ?? []).find(one => one.id === decision.answer?.option)?.label ?? decision.answer?.option ?? '')

const effectOf = (decision: ReviewDecision) => (decision.options ?? []).find(one => one.id === decision.answer?.option)?.effect ?? ''

const two = (count: number) => String(count).padStart(2, '0')

// The owner's clock time of a UTC stamp, with the day when it is not today.
export const timeOf = (at: string, now: number) => {
  const then = new Date(at)
  if (Number.isNaN(then.getTime())) {
    return at
  }
  const clock = `${two(then.getHours())}:${two(then.getMinutes())}`
  return then.toDateString() === new Date(now).toDateString() ? clock : `${then.getDate()} ${MONTHS[then.getMonth()]} ${clock}`
}

// The send, wait or do step the owner marked last, which d may take back while no send or do step waits for its own d.
export const undoOf = (data: Review, current: CurrentStep): SendStep | WaitStep | DoStep | undefined => {
  const steps = stepsOf(data)
  const open = steps.findIndex(one => !one.done)
  const last = steps[(open < 0 ? steps.length : open) - 1]
  return current.kind !== 'send' && current.kind !== 'do' && last && (last.kind === 'send' || last.kind === 'wait' || last.kind === 'do') && last.done?.by === 'owner' ? last : undefined
}

// Only a send, a wait and a do step take the owner's mark: a script marks its own run step.
export const withMark = (data: Review, id: string, done: ReviewDone | null): Review => ({
  ...data,
  next: (data.next ?? []).map((one: ReviewStep) => (one.id === id && (one.kind === 'send' || one.kind === 'wait' || one.kind === 'do') ? { ...one, done } : one)),
})

// The edit field does not wrap a long line, so a one-line reply showed as one cut line that could not be edited.
// Long lines are wrapped for the field, each wrapped part ending with a space, and saving joins those parts back.
const EDIT_WIDTH = 46
export const wrapForEdit = (text: string, width = EDIT_WIDTH) =>
  text
    .split('\n')
    .map(line => {
      const parts: string[] = []
      let rest = line
      while (rest.length > width) {
        const cut = rest.lastIndexOf(' ', width)
        if (cut <= 0) {
          break
        }
        parts.push(rest.slice(0, cut + 1))
        rest = rest.slice(cut + 1)
      }
      return [...parts, rest].join('\n')
    })
    .join('\n')
// A line ending with a space was cut by wrapForEdit, so it joins the next one again.
export const unwrapEdit = (text: string) => text.replace(/ \n/g, ' ')

// g on "Claude continues".
// A step of the list names itself, and only answers of the owner's are called answers.
export const continuePrompt = (task: string, path: string, why: string[], label = '') =>
  [
    label !== '' ? `From the todos pane: do the next step of task ${task}: ${label}.` : `From the todos pane: continue task ${task} with my answers in its review.`,
    ...why,
    label !== ''
      ? `Read ${path} (the step, my answers and the chat on each page) and do what the step says.`
      : `Read ${path} (my decision answers and the chat on each page) and do the work these answers ask for.`,
    'When it ends, set "taken" to the UTC time on each answer you handled, rewrite the next steps in that review file (with a new practice run if a script or a text that gets sent changed), run review.py check on it and update the todo item.',
    KEEP_MARKS,
    AGENT_NAME,
    NOTHING_SENT,
    dropFlag(),
    ...skillLines(),
  ].join('\n')

// g on the next step page of a row a refresh brought back, while its review waits or has every step done.
// No step after an open wait shows, so the new steps go before it unless it is closed.
export const roundPrompt = (task: string, path: string, action: string, wait?: WaitStep) =>
  [
    wait
      ? `From the todos pane: task ${task} waits for ${wait.when}, but the todo list says it now waits for me: ${action}`
      : `From the todos pane: every step of task ${task} is done, but the todo list says it waits for me again: ${action}`,
    `Start a new round in ${path}: move the finished round's answered decisions and posted or obsolete drafts to review_archive_<mmdd>.json as ${schema()} says, then add the next steps for this news.`,
    ...(wait ? [`The wait step "${wait.label}" is still open: close it with review.py done ${task} ${wait.id} if what it waits for happened, else put the new steps before it.`] : []),
    'Do no work on the task itself yet: only the steps, then run review.py check and review.py sync.',
    KEEP_MARKS,
    NOTHING_SENT,
    dropFlag(),
    ...skillLines(),
  ].join('\n')

// c on any page.
export const changePrompt = (task: string, path: string, title: string, note: string) =>
  [
    `From the todos pane: change something in task ${task}, noted on the review page "${title}": ${note}`,
    `Read ${path} (my decision answers and the chat on each page) and do what the note asks.`,
    'When it ends, update that review file (with a new practice run if a script or a text that gets sent changed), run review.py check on it and update the todo item.',
    KEEP_MARKS,
    AGENT_NAME,
    NOTHING_SENT,
    dropFlag(),
    ...skillLines(),
  ].join('\n')

// g on a run step that is not ready to run.
export const practicePrompt = (task: string, path: string, step: RunStep, why: string) =>
  [
    `From the todos pane: task ${task} is not ready to run: ${why}.`,
    `Read ${path}. For the step "${step.label}", write or fix the check script (it sends nothing) and the send script, run ${scanLine()} and go on only when it says ok, run only the check script, record it with python3 ${reviewPy()} practice ${task} ${step.id} --ok or --fail, then run review.py check.`,
    KEEP_MARKS,
    AGENT_NAME,
    'Nothing gets sent, posted or pushed, and the send script is never run: such steps stay drafts for me.',
    dropFlag(),
    ...skillLines(),
  ].join('\n')

// g on the next step page of a version 1 review, which lists no steps.
export const stepsPrompt = (task: string, path: string) =>
  [
    `From the todos pane: task ${task} has an older review that lists no next steps. Write them into ${path}, with one small agent and no change to the code of the task.`,
    `Read ${schema()} first. Keep every answer, the chat and every posted mark, and give each option "then": "go" or "work".`,
    'An answer of mine that asks for a change is not handled yet: leave it without "taken", so the pane hands it to you next.',
    'List the next steps in the order they must happen: a text that says the fix is uploaded comes after the upload, and a text already posted is a step already done.',
    `Split the old push script into a check script that sends nothing and a send script, run ${scanLine()} and go on only when it says ok, run only the check script, record it with review.py practice, then run review.py check and review.py sync.`,
    AGENT_NAME,
    'Nothing gets sent, posted or pushed, and no push or send script is run, not even with DRY=1: such steps stay drafts for me.',
    dropFlag(),
    ...skillLines(),
  ].join('\n')

// Only a clear yes from the terminal counts as copied.
export async function copyText($: EngineInterface, text: string): Promise<boolean> {
  const result = await $.ui.copy({ text }).catch(() => ({ isCopied: false }))
  return result.isCopied === true
}

// Puts the run line in the chat box, or copies it when the box holds other text or refuses.
// The owner's Enter in the chat runs it, and the pane never does.
export async function offerLine($: EngineInterface, line: string): Promise<string> {
  if (!RUN_FILL) {
    return (await copyText($, line)) ? COPIED_LINE : NOT_COPIED
  }
  const box = await $.prompt.read().catch(() => undefined)
  const typed = box?.text.trim() ?? ''
  if (typed !== '' && typed !== line) {
    return (await copyText($, line)) ? 'Your chat box already holds text, so the line was copied instead.' : NOT_COPIED
  }
  const filled = box === undefined ? { isFilled: false } : await $.prompt.fill({ text: line, mode: 'replace' }).catch(() => ({ isFilled: false }))
  if (filled.isFilled) {
    return 'The line is in your chat box: ctrl+x tab, then Enter runs it.'
  }
  return (await copyText($, line)) ? COPIED_LINE : NOT_COPIED
}

// What the Next step page draws, read from disk by the review code, with the keys as closures it builds.
export type NextView = {
  data: Review
  current: CurrentStep
  proof?: RunProof
  // The draft of a send step as it is on disk.
  draft: { text: string; error: string }
  mode: string
  now: number
  // The todo's action, shown when the review lists no step.
  action: string
  isDelegated: boolean
  // The todo list says the row waits for the owner, which a refresh may know before the review does.
  isWaiting: boolean
  // One line on the tests and pictures of the proof pages.
  tests: string
  act: () => void
  copy: () => void
  mark: (id: string, isSent: boolean) => void
  edit: () => void
  save: (file: string, text: string) => void
}

// Each actor keeps one color: yellow for the owner, purple for Claude, green when nothing waits on anyone here.
const whoColor = (who: string) => (who.startsWith('your') || who === 'you' ? YELLOW : who.startsWith('Claude') ? PURPLE : who.startsWith('nothing') || who === 'waits' ? GREEN : undefined)

// The message whose whole text the owner asked to see with f.
const whole = atom({ plugin: 'todos', key: 'whole' } as const, '', { shape: 'whole-1' })

const QUESTION = /^\d+\.\s/

const hasQuestions = (text: string) => text.split('\n').some(line => QUESTION.test(line))

// The numbered questions with the indented lines under each, and nothing else.
const questionsOf = (text: string) => {
  const kept: string[] = []
  let inQuestion = false
  for (const line of text.split('\n')) {
    if (QUESTION.test(line)) {
      inQuestion = true
      kept.push(...(kept.length > 0 ? [''] : []), line)
    } else if (inQuestion && /^(\s{2,}|\t)\S/.test(line)) {
      kept.push(line)
    } else {
      inQuestion = false
    }
  }
  return kept.join('\n')
}

const restCount = (text: string) => {
  const all = text.split('\n').filter(line => line.trim() !== '').length
  const asked = questionsOf(text).split('\n').filter(line => line.trim() !== '').length
  return all - asked
}

// The send step whose p was pressed once, and what the last post said, both keyed by task and step.
const armed = atom({ plugin: 'todos', key: 'armed' } as const, '', { shape: 'armed-1' })
const postNote = atom({ plugin: 'todos', key: 'postNote' } as const, { key: '', text: '', label: '', url: '' }, { shape: 'post-note-2' })

// The one gh command that posts a draft where its step says, reading the text from the draft file as written.
export const postArgv = (post: SendPost, draft: string) =>
  post.kind === 'github-reply'
    ? ['gh', 'api', '-X', 'POST', `repos/${post.repo}/pulls/${post.pr}/comments/${post.reply_to}/replies`, '-F', `body=@${draft}`]
    : post.kind === 'github-pr-body'
      ? ['gh', 'pr', 'edit', String(post.pr), '--repo', post.repo, '--body-file', draft]
      : ['gh', 'pr', 'comment', String(post.pr), '--repo', post.repo, '--body-file', draft]

// The link of what was posted: the comment's own page for a reply, else the link gh prints, else the pull request.
const postedUrl = (post: SendPost, stdout: string) => {
  try {
    const url = JSON.parse(stdout)?.html_url
    if (typeof url === 'string') {
      return url
    }
  } catch {
    // gh pr prints a plain line, not JSON.
  }
  return stdout.match(/https:\/\/github\.com\/\S+\/pull\/\d+\S*/)?.[0] ?? `https://github.com/${post.repo}/pull/${post.pr}`
}

// The first p arms, the second posts; the owner's two presses are the order for this one message, and the pane never posts by itself.
async function pressPost($: EngineInterface, key: string, step: SendStep, mark: (id: string, isSent: boolean) => void): Promise<void> {
  if ((await read($, armed)) !== key) {
    await update($, armed, () => key)
    await update($, postNote, () => ({ key, text: `p again posts it to ${step.where}.`, label: '', url: '' }))
    return
  }
  await update($, armed, () => '')
  const draft = expandPath(step.draft)
  const result = await $.process
    .run(postArgv(step.post as SendPost, draft), { timeoutMs: 60000 })
    .catch((reason: unknown) => ({ exitCode: -1, stdout: '', stderr: String(reason) }))
  if (result.exitCode === 0) {
    mark(step.id, true)
    await update($, postNote, () => ({ key, text: '', label: step.label, url: postedUrl(step.post as SendPost, `${result.stdout}`) }))
  } else {
    const why = `${result.stderr || result.stdout}`.trim().split('\n')[0] || `gh ended with ${result.exitCode}`
    await update($, postNote, () => ({ key, text: `Not posted: ${why}`, label: '', url: '' }))
  }
}

// A sentence ends at a dot, question or exclamation mark followed by a space, never inside a number such as 1,234.56 or 01/02/2030.
const sentencesOf = (text: string) => text.split(/(?<=[.!?;])\s+(?=[A-Z0-9"(])/).filter(one => one.trim() !== '')

// A draft reads at a glance: what asks something stands out, what is only for information recedes.
// Numbered questions are bold with a yellow number, details sit indented under them, section lines are bold, and bullet facts are dim with their label in bold.
// Only the look changes: g and y still copy the text as written.
export const draftLines = (Box: any, Text: any, text: string) =>
  text.split('\n').map(line => {
    if (line.trim() === '') {
      return <Text> </Text>
    }
    if (/^(\s{2,}|\t)/.test(line)) {
      return (
        <Box paddingLeft={3}>
          <Text wrap="wrap">{line.trim()}</Text>
        </Box>
      )
    }
    const question = line.match(/^(\d+\.)\s+(.*)$/)
    if (question) {
      return (
        <Text wrap="wrap">
          <Text bold color={YELLOW}>
            {question[1]}{' '}
          </Text>
          <Text bold>{question[2]}</Text>
        </Text>
      )
    }
    const fact = line.match(/^[-*]\s+(.*)$/)
    if (fact) {
      // A fact reads as its label in bold, then each sentence on its own indented line, with a blank line before it.
      const labelled = (fact[1] ?? '').match(/^([^:]{1,32}):\s+(.*)$/)
      const body = (labelled ? labelled[2] : fact[1]) ?? ''
      return (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>{labelled ? labelled[1] : `• ${body}`}</Text>
          {labelled &&
            sentencesOf(body).map(sentence => (
              <Box paddingLeft={3}>
                <Text wrap="wrap">{sentence}</Text>
              </Box>
            ))}
        </Box>
      )
    }
    if (/:\s*$/.test(line) && line.length < 80) {
      return (
        <Text bold wrap="wrap">
          {line}
        </Text>
      )
    }
    return <Text wrap="wrap">{line}</Text>
  })

// Who moves the current step on, said in a few words at the top of the box.
const whoOfCurrent = (current: CurrentStep, isReady: boolean) => {
  if (current.kind === 'blocked' || current.kind === 'send' || current.kind === 'do' || (current.kind === 'run' && isReady)) {
    return 'yours'
  }
  if (current.kind === 'claude' || current.kind === 'run') {
    return "Claude's: g starts it"
  }
  return current.kind === 'wait' ? 'nothing for you' : ''
}

// Who moves a later step on.
const whoOfStep = (step: ReviewStep) => (step.kind === 'claude' ? 'Claude' : step.kind === 'wait' ? 'waits' : 'you')

// A step's why shows its first two sentences at most, so the page reads in seconds.
const clamp = (text: string) => {
  const sentences = text.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [text]
  const kept = sentences.slice(0, 2).join('').trim()
  const short = kept.length > 240 ? kept.slice(0, 239).trimEnd() : kept
  return short.length < text.trim().length ? `${short}…` : short
}

// The body of the Next step page, drawn under the review header.
// It shows the one step that moves the task on, then what comes after it.
export async function drawNext($: EngineInterface, e: RenderInput<'Pane'>, view: NextView) {
  const { Box, Text, Button, Input, Markdown } = $.ui.resolve(e)
  const { data, current, proof, draft } = view
  const later = laterOf(data, current)
  const undo = undoOf(data, current)
  const answered = current.kind === 'claude' || current.kind === 'run' ? (data.decisions ?? []).filter(one => one.answer) : []
  const isReady = current.kind === 'run' && current.isRunnable
  const tint = current.kind === 'blocked' || (current.kind === 'run' && !isReady) ? RED : current.kind === 'send' || current.kind === 'do' ? YELLOW : isReady ? ORANGE : current.kind === 'claude' ? PURPLE : BLUE
  // The does lines already say what goes out, so the parts show only once a run sent one of them.
  const sent = current.kind === 'run' ? (current.step.parts ?? []) : []
  const parts = sent.some(part => part.done) ? sent : []
  const isEditing = view.mode === 'edit'
  // A message with questions shows only them to the owner; the rest is for its reader, and f shows it.
  const wholeKey = current.kind === 'send' ? `${data.task}:${current.step.id}` : ''
  const isArmed = wholeKey !== '' && (await read($, armed)) === wholeKey
  const note = await read($, postNote)
  const isWhole = wholeKey !== '' && (await read($, whole)) === wholeKey
  const isOld = isFallback(data)

  // An agent rewrites the scripts and the review, so nothing of the step as it is now is offered meanwhile.
  if (view.isDelegated) {
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column" borderStyle="round" borderColor={PURPLE} paddingX={1}>
          <Text bold color={PURPLE}>
            NEXT STEP
          </Text>
          <Text color={PURPLE}>In progress, an agent is on it.</Text>
          <Text wrap="wrap">Nothing can be run, copied or marked here until it ends.</Text>
          <Text dimColor wrap="wrap">
            If no agent is on it any more, c tells Claude.
          </Text>
        </Box>
        <Box flexDirection="column">
          {laterOf(data, { kind: 'none' }).map(one => (
            <Text dimColor={one.optional === true} wrap="wrap">
              <Text dimColor>then: </Text>
              {one.label}
              <Text italic color={one.optional ? undefined : whoColor(whoOfStep(one))}> ({whoOfStep(one)}{one.optional ? ', optional' : ''})</Text>
            </Text>
          ))}
          <Text dimColor wrap="wrap">
            {view.tests}
          </Text>
        </Box>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column" borderStyle="round" borderColor={tint} paddingX={1}>
        <Box flexDirection="row" columnGap={1}>
          <Text bold color={tint}>
            NEXT STEP
          </Text>
          {whoOfCurrent(current, isReady) !== '' && (
            <Text bold color={whoColor(whoOfCurrent(current, isReady))}>
              · {whoOfCurrent(current, isReady)}
            </Text>
          )}
        </Box>
        {current.kind === 'blocked' && (
          <Text color={RED}>
            {current.open} {current.open === 1 ? 'decision' : 'decisions'} still open.
          </Text>
        )}
        {current.kind === 'claude' && <Text bold>Claude continues</Text>}
        {current.kind === 'claude' && current.step && (
          <Text bold wrap="wrap">
            {current.step.label}
          </Text>
        )}
        {current.kind === 'claude' && current.why.map(line => <Text wrap="wrap">{current.step ? clamp(line) : line}</Text>)}
        {current.kind === 'run' && (
          <Text bold wrap="wrap">
            {current.step.label}
          </Text>
        )}
        {current.kind === 'run' && isReady && (current.step.does ?? []).map(line => <Text wrap="wrap">- {line}</Text>)}
        {isReady && proof?.counts && (
          <Text dimColor wrap="wrap">
            found in the script: {sendLine(proof.counts)}
          </Text>
        )}
        {current.kind === 'run' && isReady && (
          <Text color={GREEN} wrap="wrap">
            practice run passed {timeOf(current.step.practice?.at ?? '', view.now)}, scripts unchanged since
          </Text>
        )}
        {current.kind === 'run' && !isReady && (
          <Text color={RED} wrap="wrap">
            Not ready to run: {current.why}.
          </Text>
        )}
        {parts.map(part => (
          <Text color={part.done ? GREEN : undefined} wrap="wrap">
            {part.done ? '✓ ' : '○ '}
            {part.label}
          </Text>
        ))}
        {current.kind === 'run' && !isReady && (
          <Text dimColor wrap="wrap">
            {current.step.send}
          </Text>
        )}
        {current.kind === 'run' && isReady && (
          <Text bold color={ORANGE} wrap="wrap">
            {runLine(current.step)}
          </Text>
        )}
        {isReady && (
          <Text dimColor wrap="wrap">
            In the chat box type ! first, then paste this line and press Enter. The pane never runs it.
          </Text>
        )}
        {current.kind === 'send' && (
          <Text bold color={YELLOW} wrap="wrap">
            {current.step.to === '' ? `Post this reply: ${current.step.where}` : `Send this to ${current.step.to}, ${current.step.where}`}
          </Text>
        )}
        {current.kind === 'send' && draft.error !== '' && (
          <Text dimColor wrap="wrap">
            {draft.error}
          </Text>
        )}
        {current.kind === 'send' && draft.error === '' && !isEditing && (
          <Box flexDirection="column">{draftLines(Box, Text, isWhole || !hasQuestions(draft.text) ? draft.text : questionsOf(draft.text))}</Box>
        )}
        {current.kind === 'send' && draft.error === '' && !isEditing && hasQuestions(draft.text) && !isWhole && (
          <Box marginTop={1}>
            <Text dimColor wrap="wrap">
              + {restCount(draft.text)} more lines for {current.step.to || 'the reader'}, sent with it, nothing for you · f shows them
            </Text>
          </Box>
        )}
        {note.key !== '' && note.key === wholeKey && note.text !== '' && (
          <Text bold color={note.text.startsWith('Not posted') ? RED : YELLOW} wrap="wrap">
            {note.text}
          </Text>
        )}
        {current.kind === 'send' && !isEditing && (current.step.verify ?? []).length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold color={BLUE}>
              Check before you send (not sent):
            </Text>
            {(current.step.verify ?? []).map(line => {
              // A check reads as its subject in bold, then where to look on its own indented line, with a blank line around it.
              const parts = line.match(/^([^:]{1,40}):\s+(.*)$/)
              return (
                <Box flexDirection="column" marginTop={1}>
                  <Text bold>{parts ? parts[1] : line}</Text>
                  {parts && (
                    <Box paddingLeft={3}>
                      <Text wrap="wrap">{parts[2]}</Text>
                    </Box>
                  )}
                </Box>
              )
            })}
          </Box>
        )}
        {current.kind === 'send' && draft.error === '' && isEditing && (
          <Input
            key="edit"
            rows={Math.min(12, Math.max(4, wrapForEdit(draft.text).split('\n').length))}
            value={wrapForEdit(draft.text)}
            label="text to send"
            placeholder="Enter saves"
            submitLabel="save"
            onSubmit={value => view.save(current.step.draft, unwrapEdit(value))}
          />
        )}
        {/* Letters type into the field, so the way out of it is Down to this button, then Enter. */}
        {current.kind === 'send' && isEditing && <Button key="review-cancel" plain label="cancel the edit (↓ from the field, then Enter)" onPress={view.edit} />}
        {current.kind === 'do' && (
          <Text bold wrap="wrap">
            {current.step.label}
          </Text>
        )}
        {current.kind === 'do' && <Text wrap="wrap">{current.step.how}</Text>}
        {current.kind === 'do' && current.step.link && (
          <Text color={BLUE} wrap="wrap">
            {current.step.link}
          </Text>
        )}
        {current.kind === 'wait' && <Text wrap="wrap">Nothing for you now: waits for {current.step.when}.</Text>}
        {current.kind === 'wait' && view.isWaiting && (
          <Text color={YELLOW} wrap="wrap">
            The todo list says this row now waits for you: {view.action}
          </Text>
        )}
        {current.kind === 'done' && !view.isWaiting && <Text>Nothing left on this task.</Text>}
        {current.kind === 'done' && view.isWaiting && (
          <Text color={YELLOW} wrap="wrap">
            Every step is done, but the todo list says this row waits for you again: {view.action}
          </Text>
        )}
        {current.kind === 'none' && <Text wrap="wrap">{isOld ? 'This older review lists no next steps, so nothing can be run from here.' : 'This review lists no next step.'}</Text>}
        {current.kind === 'none' && view.action !== '' && <Text wrap="wrap">{view.action}</Text>}
        {current.kind === 'none' && !isOld && <Text dimColor>c tells Claude what is missing.</Text>}
        <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
          {current.kind === 'blocked' && <Button key="review-g" hotkey="g" plain label="go to the first open decision" onPress={view.act} />}
          {current.kind === 'claude' && <Button key="review-g" hotkey="g" plain label={current.step ? 'let Claude do it' : 'send Claude my answers'} onPress={view.act} />}
          {isReady && <Button key="review-g" hotkey="g" plain label={RUN_FILL ? 'put the run line in my chat box' : 'copy the run line'} onPress={view.act} />}
          {isReady && RUN_FILL && <Button key="review-y" hotkey="y" plain label="copy the line instead" onPress={view.copy} />}
          {current.kind === 'run' && !isReady && <Button key="review-g" hotkey="g" plain label="hand back to Claude" onPress={view.act} />}
          {current.kind === 'send' && !isEditing && <Button key="review-g" hotkey="g" plain label="copy the text" onPress={view.act} />}
          {current.kind === 'send' && !isEditing && draft.error === '' && current.step.post && (
            <Button key="review-post" hotkey="p" plain label={isArmed ? 'p again: post it now' : 'post it on GitHub'} onPress={() => void pressPost($, wholeKey, current.step, view.mark)} />
          )}
          {current.kind === 'send' && !isEditing && <Button key="review-d" hotkey="d" plain label="I sent it" onPress={() => view.mark(current.step.id, true)} />}
          {current.kind === 'send' && draft.error === '' && !isEditing && <Button key="review-w" hotkey="e" plain label="edit in the text editor" onPress={view.edit} />}
          {current.kind === 'send' && draft.error === '' && !isEditing && hasQuestions(draft.text) && (
            <Button key="review-f" hotkey="f" plain label={isWhole ? 'only what I need' : 'whole message'} onPress={() => void update($, whole, cur => (cur === wholeKey ? '' : wholeKey))} />
          )}
          {current.kind === 'do' && <Button key="review-d" hotkey="d" plain label="I did it" onPress={() => view.mark(current.step.id, true)} />}
          {/* On a row a refresh brought back, h would settle the row and lose its news, so g hands the open wait to Claude instead. */}
          {current.kind === 'wait' && !view.isWaiting && <Button key="review-h" hotkey="h" plain label="it happened" onPress={() => view.mark(current.step.id, true)} />}
          {(current.kind === 'done' || current.kind === 'wait') && view.isWaiting && <Button key="review-g" hotkey="g" plain label="ask Claude to plan the next step" onPress={view.act} />}
          {current.kind === 'none' && isOld && <Button key="review-g" hotkey="g" plain label="ask Claude to write the next steps" onPress={view.act} />}
        </Box>
        {/* y copies as g does on a send step, so its button stays out of sight. */}
        {current.kind === 'send' && !isEditing && (
          <Box position="absolute" top={0} right={-2} width={1} height={1} overflow="hidden">
            <Button key="review-y" hotkey="y" plain label=" " onPress={view.copy} />
          </Box>
        )}
      </Box>
      <Box flexDirection="column">
        {note.url !== '' && note.key.startsWith(`${data.task}:`) && (
          <Box flexDirection="column">
            <Text bold color={GREEN} wrap="wrap">
              ✓ Posted: {note.label}
            </Text>
            <Text color={GREEN} wrap="wrap">
              {note.url}
            </Text>
          </Box>
        )}
        {undo && !(note.url !== '' && note.key === `${data.task}:${undo.id}`) && (
          <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
            <Text color={GREEN} wrap="wrap">
              ✓ you marked as {undo.kind === 'wait' ? 'happened' : undo.kind === 'do' ? 'done' : 'sent'}: {undo.label}
            </Text>
            <Button key="review-d" hotkey="d" plain label="take the mark back" onPress={() => view.mark(undo.id, false)} />
          </Box>
        )}
        {later.map(one => (
          <Text dimColor={one.optional === true} wrap="wrap">
            <Text dimColor>then: </Text>
            {one.label}
            <Text italic color={one.optional ? undefined : whoColor(whoOfStep(one))}> ({whoOfStep(one)}{one.optional ? ', optional' : ''})</Text>
          </Text>
        ))}
        <Text dimColor wrap="wrap">
          {view.tests}
        </Text>
      </Box>
      {answered.length > 0 && (
        <Box flexDirection="column">
          {answered.map(one => (
            <Text wrap="wrap">
              <Text dimColor>{one.question} </Text>
              <Text bold>{answerOf(one)}</Text>
              {effectOf(one) !== '' && <Text dimColor>: {effectOf(one)}</Text>}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  )
}
