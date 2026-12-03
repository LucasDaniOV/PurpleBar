import type { EngineInterface } from 'claude-code'

import type { CurrentStep, Review, ReviewDecision, ReviewStep, RowStep, RunProof, RunStep, SendCounts } from '../types'
import { expandPath, settings } from './settings'

// Shared by the review pages and the list rows, so both name the same current step.

export { expandPath }

// A line of a script sends when it holds one of these, and the first that matches names what it sends.
// review.py check keeps the same list, and refuses a check script that holds any of them.
export const SEND_PATTERNS: [keyof SendCounts, RegExp][] = [
  ['uploads', /\bgit\b[^|;&]*\spush\b/],
  ['newPrs', /\bgh\s+pr\s+(create|new)\b/],
  ['prEdits', /\bgh\s+pr\s+(edit|merge|close|reopen|ready)\b/],
  ['comments', /\bgh\s+(pr|issue)\s+(comment|review)\b/],
  ['others', /\bgh\s+issue\s+(create|new|edit|close|reopen)\b/],
  ['others', /\bgh\s+api\b.*\s(-X|--method)[ =]?["']?(POST|PUT|PATCH|DELETE)\b/i],
  ['others', /\bgh\s+api\b.*\s(-f|-F|--field|--raw-field|--input)\b/],
  ['others', /\bcurl\b.*\s(-[a-zA-Z]*X|--request)[ =]?["']?(POST|PUT|PATCH|DELETE)\b/i],
  ['others', /\bcurl\b.*\s(-[a-zA-Z]*[dFT]|--data\S*|--form\S*|--json|--upload-file)\b/],
  ['others', /odoo\.com.*\b(xmlrpc|jsonrpc|execute_kw)\b|\b(xmlrpc|jsonrpc|execute_kw)\b.*odoo\.com|\bmessage_post\b/],
]

// A comment or a line that only prints never sends.
const QUIET = /^(#|echo\b|say\b|printf\b|die\b|stop\b)/
// A printing line that chains another command is read like any other line.
const CHAINS = /(&&|\|\||;|\|)/
// A check script may not send through another script either: no nested script, no practice flag, no send helper.
const CHECK_ONLY = /((^|[\s;&|(])(bash|sh|source|\.)\s+\S*\.sh\b|^\S+\.sh\b|\bDRY=|push_lib\.sh|^send\s)/

// The lines of a script that can do something, with a line the shell continues joined to its next one.
export const scriptLines = (script: string) =>
  script
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !(QUIET.test(line) && (line.startsWith('#') || !CHAINS.test(line))))

const sendOf = (line: string) => SEND_PATTERNS.find(([, pattern]) => pattern.test(line))

// The first line of a check script that could send, or '' when it holds none.
export const checkSends = (script: string) => scriptLines(script).find(line => sendOf(line) !== undefined || CHECK_ONLY.test(line)) ?? ''

const NO_SENDS: SendCounts = { uploads: 0, newPrs: 0, prEdits: 0, comments: 0, others: 0 }

export const countSends = (script: string): SendCounts =>
  scriptLines(script).reduce((counts, line) => {
    const found = sendOf(line)
    return found ? { ...counts, [found[0]]: counts[found[0]] + 1 } : counts
  }, NO_SENDS)

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

// The count in the owner's words, the two rarer kinds only when the script holds one.
export const sendLine = (counts: SendCounts) =>
  [
    plural(counts.uploads, 'upload', 'uploads'),
    plural(counts.newPrs, 'new pull request', 'new pull requests'),
    plural(counts.comments, 'comment', 'comments'),
    ...(counts.prEdits > 0 ? [plural(counts.prEdits, 'pull request change', 'pull request changes')] : []),
    ...(counts.others > 0 ? [plural(counts.others, 'other send', 'other sends')] : []),
  ].join(', ')

// The first 32 bits of the fractional parts of the cube roots of the first 64 primes.
const SHA_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

// The engine waits for a key press by the calls it can see, and crypto.subtle answers outside them.
// A hash computed here finishes inside the key press, so the page never acts before it is known.
const sha256 = (text: string) => {
  const data = new TextEncoder().encode(text)
  const size = Math.ceil((data.length + 9) / 64) * 64
  const bytes = new Uint8Array(size)
  bytes.set(data)
  bytes[data.length] = 0x80
  const view = new DataView(bytes.buffer)
  view.setUint32(size - 8, Math.floor((data.length * 8) / 0x100000000))
  view.setUint32(size - 4, (data.length * 8) >>> 0)
  const turn = (word: number, by: number) => (word >>> by) | (word << (32 - by))
  const hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const words = new Array<number>(64)
  for (let at = 0; at < size; at += 64) {
    for (let i = 0; i < 64; i++) {
      if (i < 16) {
        words[i] = view.getUint32(at + i * 4)
        continue
      }
      const low = turn(words[i - 15], 7) ^ turn(words[i - 15], 18) ^ (words[i - 15] >>> 3)
      const high = turn(words[i - 2], 17) ^ turn(words[i - 2], 19) ^ (words[i - 2] >>> 10)
      words[i] = (words[i - 16] + low + words[i - 7] + high) | 0
    }
    let [a, b, c, d, e, f, g, h] = hash
    for (let i = 0; i < 64; i++) {
      const one = (h + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + SHA_K[i] + words[i]) | 0
      const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      ;[h, g, f, e, d, c, b, a] = [g, f, e, (d + one) | 0, c, b, a, (one + two) | 0]
    }
    ;[a, b, c, d, e, f, g, h].forEach((one, i) => {
      hash[i] = (hash[i] + one) | 0
    })
  }
  return hash.map(one => (one >>> 0).toString(16).padStart(8, '0')).join('')
}

// review.py practice computes the same: sha256 of the check script, the line --send--, then the send script.
export const practiceHash = async (check: string, send: string) => sha256(`${check}\n--send--\n${send}`)

const isStep = (one: unknown): one is ReviewStep =>
  typeof one === 'object' && one !== null && typeof (one as ReviewStep).id === 'string' && ['run', 'send', 'claude', 'wait', 'do'].includes((one as ReviewStep).kind)

// A version 1 file has no next list, and the pane makes up none for it.
// No fixed order of its replies and its push script fits every task, so Claude writes the steps when the owner asks.
export const stepsOf = (data: Review): ReviewStep[] => (Array.isArray(data.next) ? data.next.filter(isStep) : [])

// A version 1 file: its next step page offers to have its steps written.
export const isFallback = (data: Review) => !Array.isArray(data.next)

export const asksWork = (decision: ReviewDecision) => {
  const answer = decision.answer
  if (!answer || answer.taken) {
    return false
  }
  return answer.option === 'other' ? (answer.text ?? '').trim() !== '' : (decision.options ?? []).find(one => one.id === answer.option)?.then === 'work'
}

const answerLabel = (decision: ReviewDecision) =>
  decision.answer?.option === 'other' ? (decision.answer.text ?? '') : ((decision.options ?? []).find(one => one.id === decision.answer?.option)?.label ?? decision.answer?.option ?? '')

// The decisions whose answer asks Claude for more work, as one line each.
export const workOf = (data: Review) => (data.decisions ?? []).filter(asksWork).map(one => `${one.question} You answered: ${answerLabel(one)}`)

// Why a run step is not offered, in the owner's words, or '' when it may run.
export const blockOf = (step: RunStep, proof: RunProof | undefined) => {
  if (!step.check) {
    return 'this older hand-over has no practice run'
  }
  if (proof?.sends) {
    return 'the check script holds a command that sends'
  }
  if (!step.practice) {
    return 'no practice run is on record'
  }
  if (!step.practice.ok) {
    return 'the practice run failed'
  }
  if (!proof || proof.error !== '' || proof.hash === '') {
    return 'a script cannot be read'
  }
  if (proof.hash !== step.practice.hash) {
    return 'a script changed after the practice run'
  }
  // The rules only review.py knows (browser proof, short texts, runbot pairing) come last, as push_lib.sh asks it before the first send.
  return proof.gate ?? ''
}

// An open decision blocks, then an answer that asks for work hands the task to Claude, else the first step not done.
export const currentOf = (data: Review, proof?: RunProof): CurrentStep => {
  const open = (data.decisions ?? []).filter(one => !one.answer)
  if (open.length > 0) {
    return { kind: 'blocked', open: open.length, first: open[0]?.id ?? '' }
  }
  const why = workOf(data)
  if (why.length > 0) {
    return { kind: 'claude', why }
  }
  const steps = stepsOf(data)
  const step = steps.find(one => !one.done && !one.optional)
  if (!step) {
    return steps.length > 0 ? { kind: 'done' } : { kind: 'none' }
  }
  if (step.kind === 'claude') {
    return { kind: 'claude', why: [step.why], step }
  }
  if (step.kind === 'run') {
    const block = blockOf(step, proof)
    return { kind: 'run', step, isRunnable: block === '', why: block, isGated: block !== '' && block === proof?.gate }
  }
  if (step.kind === 'do') {
    return { kind: 'do', step }
  }
  return step.kind === 'send' ? { kind: 'send', step } : { kind: 'wait', step }
}

// The steps after the current one that are not done, which the page lists dimmed.
export const laterOf = (data: Review, current: CurrentStep) => {
  const open = stepsOf(data).filter(one => !one.done)
  return 'step' in current && current.step ? open.filter(one => one.id !== current.step?.id) : open
}

const short = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text)

// The row tail names the current step in a few words.
// Red is an open decision, green a run with nothing else left for the owner, yellow any other owner step.
export const tailOf = (data: Review, current: CurrentStep): RowStep => {
  const kind = current.kind
  if (current.kind === 'blocked') {
    return { kind, tint: 'red', text: `${current.open} ${current.open === 1 ? 'decision' : 'decisions'}` }
  }
  if (current.kind === 'claude') {
    return { kind, tint: 'yellow', text: current.step?.tail ?? 'Claude continues' }
  }
  if (current.kind === 'run') {
    if (!current.isRunnable) {
      return { kind, tint: 'yellow', text: current.isGated ? 'push blocked' : 'needs a practice run' }
    }
    const hasMore = laterOf(data, current).some(one => one.kind === 'send' || one.kind === 'claude' || one.kind === 'do')
    return { kind, tint: hasMore ? 'yellow' : 'green', text: current.step.tail ?? 'run push' }
  }
  if (current.kind === 'send') {
    return { kind, tint: 'yellow', text: current.step.tail ?? short(`send ${current.step.to || 'reply'}`, 24) }
  }
  if (current.kind === 'do') {
    return { kind, tint: 'yellow', text: current.step.tail ?? short(current.step.label, 24) }
  }
  const since = stepsOf(data).reduce((last, one) => ((one.done?.at ?? '') > last ? (one.done?.at ?? '') : last), '')
  if (current.kind === 'wait') {
    return { kind, tint: '', text: current.step.tail ?? short(`waits for ${current.step.when}`, 28), since }
  }
  return current.kind === 'done' ? { kind, tint: '', text: 'all steps done', since } : { kind, tint: '', text: '' }
}

// review.py ready is the check push_lib.sh runs before the first send, and --check also runs the check script, as the send script does first.
// Its answer is kept for ten minutes per review, step and scripts, since the tick reads every row each 15 seconds and a check script fetches.
const readyPy = () => `${settings().root}/tools/review/review.py`
const GATE_MS = 600000
const gates = new Map<string, { at: number; gate: string }>()

// Tests start each session without the answers of an earlier one.
export const forgetGates = () => gates.clear()

// A function declaration, since $ crosses a file only into one.
// Why review.py refuses the push of this step, or '' when it says ready.
export async function gateOf($: EngineInterface, data: Review, step: RunStep, hash: string): Promise<string> {
  const key = `${data.task} ${data.updated ?? ''} ${step.id} ${hash}`
  const now = await $.clock.now()
  const known = gates.get(key)
  if (known && now - known.at < GATE_MS) {
    return known.gate
  }
  const result = await $.process
    .run(['python3', '-I', '-B', readyPy(), 'ready', data.task, step.id, '--check'], { timeoutMs: 240000 })
    .catch((reason: unknown) => ({ exitCode: -1, stdout: '', stderr: String(reason) }))
  const gate = result.exitCode === 0 ? '' : (result.stderr || result.stdout).trim().split('\n').pop() || 'the push check gave no answer'
  gates.set(key, { at: now, gate })
  return gate
}

// Reads the two scripts of a run step as they are now.
// With the review, a step the practice run would let through also asks review.py ready.
export async function proofOf($: EngineInterface, step: RunStep, data?: Review): Promise<RunProof> {
  try {
    const send = await $.fs.read(expandPath(step.send))
    const check = step.check ? await $.fs.read(expandPath(step.check)) : ''
    const proof: RunProof = { hash: step.check ? await practiceHash(check, send) : '', counts: countSends(send), error: '', sends: checkSends(check) }
    if (data && blockOf(step, proof) === '') {
      proof.gate = await gateOf($, data, step, proof.hash)
    }
    return proof
  } catch (reason) {
    return { hash: '', counts: null, error: String(reason) }
  }
}

// The current step of the review file at this path, or undefined when the file holds no review.
export async function currentAt($: EngineInterface, path: string): Promise<{ data: Review; current: CurrentStep; row: RowStep } | undefined> {
  try {
    const data = JSON.parse(await $.fs.read(expandPath(path))) as Review
    // A step of a kind the pane does not know would drop out, and the row would name the wrong step or settle itself.
    if (typeof data !== 'object' || data === null || typeof data.task !== 'string' || (Array.isArray(data.next) && !data.next.every(isStep))) {
      return undefined
    }
    const first = currentOf(data)
    const current = first.kind === 'run' ? currentOf(data, await proofOf($, first.step, data)) : first
    return { data, current, row: tailOf(data, current) }
  } catch {
    return undefined
  }
}
