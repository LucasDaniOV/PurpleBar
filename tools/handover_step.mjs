// Runs the hand-over workflow one step at a time, for a session without the Workflow tool.
// Usage: node handover_step.mjs <folder>.
// The folder holds args.json, the args the workflow would get, and one answer file per agent that already ran.
// Each run replays the workflow on those answers up to the next agents to start, writes their prompts to the folder and prints them as JSON.
// Once the workflow returns, it writes result.json to the folder and prints done.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const WORKFLOW = fileURLToPath(new URL('../workflows/handover.js', import.meta.url))
const AsyncFunction = (async () => {}).constructor

// The body of a workflow file, after its meta literal.
export const bodyOf = source => {
  const end = source.indexOf('\n}\n')
  if (!source.startsWith('export const meta = {') || end < 0) throw new Error('the workflow does not start with export const meta = {...}')
  return source.slice(end + 3)
}

// The workflow runtime refuses these, since they would break a resumed run, and so does this replay.
class StrictDate extends Date {
  constructor(...parts) {
    if (!parts.length) throw new Error('new Date() without arguments')
    super(...parts)
  }
  static now() { throw new Error('Date.now()') }
}
const StrictMath = Object.create(Math, { random: { value: () => { throw new Error('Math.random()') } } })

// Runs a workflow file with stand-ins for the hooks of the runtime: agent, parallel, phase and log.
export const runWorkflow = (file, args, hooks) => {
  const script = new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', 'Date', 'Math', bodyOf(readFileSync(file, 'utf8')))
  return script(args, hooks.agent, hooks.parallel, hooks.phase, hooks.log, StrictDate, StrictMath)
}

class Pending extends Error {}

// The answer an agent left in the folder: a JSON file for an agent with a schema or one that died, a Markdown file for a report.
const answerOf = (folder, role) => {
  const json = join(folder, `answer_${role}.json`)
  const text = join(folder, `answer_${role}.md`)
  if (existsSync(json)) {
    try {
      return { value: JSON.parse(readFileSync(json, 'utf8')) }
    } catch (error) {
      throw new Error(`${json} is not valid JSON (${error.message}): fix it, or write null there when the agent died`)
    }
  }
  if (existsSync(text)) return { value: readFileSync(text, 'utf8') }
  return null
}

// The last lines of a prompt: where the agent leaves its answer, in place of the structured output the runtime would ask.
const closing = (schema, answer) => schema
  ? `When you are done, write your answer to ${answer}: one JSON object that fits this JSON schema, and nothing else in the file.\n${JSON.stringify(schema)}\nThen answer with the same JSON.`
  : `When you are done, write your whole report to ${answer}, then answer with the same text.`

export const step = async folder => {
  const args = JSON.parse(readFileSync(join(folder, 'args.json'), 'utf8'))
  const next = []
  const logs = []
  let current = ''
  const agent = async (prompt, opts = {}) => {
    const role = (opts.label || '').split(' ')[0]
    const known = answerOf(folder, role)
    if (known) return known.value
    const answer = join(folder, `answer_${role}.${opts.schema ? 'json' : 'md'}`)
    const file = join(folder, `prompt_${role}.md`)
    writeFileSync(file, `${prompt}\n\n${closing(opts.schema, answer)}\n`)
    next.push({ role, label: opts.label || role, phase: opts.phase || current, model: opts.model || null, effort: opts.effort || null, prompt: file, answer })
    throw new Pending(role)
  }
  // The runtime's barrier gives null for a thunk that failed, and this one stops the replay once a thunk waits for an agent.
  const parallel = async thunks => {
    const results = await Promise.all(thunks.map(thunk => Promise.resolve().then(thunk).catch(error => {
      if (!(error instanceof Pending)) console.error(`a parallel agent failed: ${error.message}`)
      return null
    })))
    if (next.length) throw new Pending('parallel')
    return results
  }
  try {
    const result = await runWorkflow(WORKFLOW, args, { agent, parallel, phase: title => { current = title }, log: line => logs.push(line) })
    writeFileSync(join(folder, 'result.json'), `${JSON.stringify(result, null, 1)}\n`)
    return { done: true, log: logs, error: result.error || null, stopped: !!result.stopped, blocked: !!result.blocked, summary: result.summary || result.reason || '' }
  } catch (error) {
    if (!(error instanceof Pending)) throw error
    return { done: false, log: logs, next }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) {
    console.error('Usage: node handover_step.mjs <folder holding args.json>')
    process.exit(2)
  }
  try {
    console.log(JSON.stringify(await step(resolve(process.argv[2])), null, 1))
  } catch (error) {
    console.error(`handover_step: ${error.message}`)
    process.exit(1)
  }
}
