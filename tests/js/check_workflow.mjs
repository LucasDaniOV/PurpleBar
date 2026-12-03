// Dry-runs workflows/handover.js on stub agents: every path of a hand-over, its models and its prompts, with no model and no server.
// Run: node tests/js/check_workflow.mjs, from anywhere.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runWorkflow, step } from '../../tools/handover_step.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '')
const WORKFLOW = `${ROOT}/workflows/handover.js`

// The meta literal and the body of a workflow file.
export const split = source => {
  const head = 'export const meta = '
  const end = source.indexOf('\n}\n')
  if (!source.startsWith(head + '{') || end < 0) throw new Error('the file does not start with export const meta = {...}')
  return { meta: source.slice(head.length, end + 2), body: source.slice(end + 3) }
}

// The runtime throws at agent() on a schema whose required keys are not all properties.
const checkSchema = (schema, where) => {
  if (schema.type === 'object') {
    const keys = Object.keys(schema.properties || {})
    for (const key of schema.required || []) {
      if (!keys.includes(key)) throw new Error(`${where}: required ${key} is not a property`)
    }
    for (const sub of Object.values(schema.properties || {})) checkSchema(sub, where)
  }
  if (schema.type === 'array' && schema.items) checkSchema(schema.items, where)
}

// A stub answer must fit the schema the agent got, as the forced structured output of a real agent does.
const conforms = (value, schema, where) => {
  const fail = why => { throw new Error(`stub answer for ${where} does not fit its schema: ${why}`) }
  if (schema.enum && !schema.enum.includes(value)) fail(`${JSON.stringify(value)} is not one of ${schema.enum}`)
  if (schema.type === 'string' && typeof value !== 'string') fail(`${JSON.stringify(value)} is not a string`)
  if (schema.type === 'boolean' && typeof value !== 'boolean') fail(`${JSON.stringify(value)} is not a boolean`)
  if (schema.type === 'array') {
    if (!Array.isArray(value)) fail(`${JSON.stringify(value)} is not an array`)
    for (const one of value) conforms(one, schema.items || {}, where)
  }
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${JSON.stringify(value)} is not an object`)
    for (const key of schema.required || []) if (!(key in value)) fail(`no ${key}`)
    for (const [key, sub] of Object.entries(schema.properties || {})) if (key in value) conforms(value[key], sub, `${where}.${key}`)
  }
}

// Runs a workflow file with args, where answer(role, prompt, opts) gives each agent's return value and null plays an agent that died.
export const run = async (file, args, answer) => {
  const calls = []
  const phases = []
  const logs = []
  const agent = async (prompt, opts = {}) => {
    const role = (opts.label || '').split(' ')[0]
    calls.push({ role, prompt, opts })
    if (opts.schema) {
      if (opts.schema.type !== 'object') throw new Error(`${opts.label}: the schema root is not an object`)
      checkSchema(opts.schema, opts.label)
    }
    const value = await answer(role, prompt, opts)
    if (value !== null && opts.schema) conforms(value, opts.schema, role)
    return value
  }
  // A thunk that throws gives null and the barrier never rejects, as in the runtime.
  const parallel = thunks => Promise.all(thunks.map(thunk => Promise.resolve().then(thunk).catch(() => null)))
  const result = await runWorkflow(file, args, { agent, parallel, phase: title => phases.push(title), log: line => logs.push(line) })
  return { result, calls, phases, logs, roles: calls.map(call => call.role), prompt: role => (calls.find(call => call.role === role) || {}).prompt || '' }
}

const TIMES = { started: '2026-01-05 09:00', finished: '2026-01-05 09:40' }
const findings = (...severities) => ({
  verdict: severities.length ? 'changes needed' : 'fine',
  findings: severities.map((severity, at) => ({ title: `finding ${at + 1}`, severity, where: 'models/x.py:1', evidence: 'read in the diff', fix: 'change it', who: 'reviewer: why this field?' })),
  checked_ok: ['the diff'],
  numbers: '0 failed, 0 errors',
  ...TIMES,
})
const DEFAULTS = {
  scout: { verdict: 'go', reason: 'Not fixed upstream yet.', size: 'M', facts: ['The bonus rule reads the input twice (models/x.py).'], prs: [], reviewer: { login: 'reviewer1', source: 'task tag' }, tester: { login: '', source: '' }, ...TIMES },
  lead: 'Started: 2026-01-05 09:40\nThe bonus rule read the input twice; fixed in models/x.py.\nFinished: 2026-01-05 11:00',
  review: findings('major', 'minor', 'nit'),
  fix: { report: 'Fixed both.', open: [], needs_review_again: false, ...TIMES },
  tests: findings(),
  browser: findings(),
  'hand-over': 'Summary for the owner.',
}
// The answers of one scenario: DEFAULTS with some roles changed, where null plays a dead agent.
export const answers = (changes = {}) => role => (role in changes ? changes[role] : DEFAULTS[role])

// A colleague's args with nothing optional: what handover-args prints, plus the task part the main session adds.
export const BASE = {
  task: '1234567', tag: '0105', target: 'master', brief: 'Fix the bonus input paid twice on the payslip.',
  kit: '/work/kit', notes: '/work/notes', prefix: 'ann_', repos: '/work/src', worktrees: '/work/src/worktrees',
  venv: '', pythonPath: '', leadPorts: '8781-8782', testPorts: '8783-8785', browserPorts: '8786-8789',
}

const checks = []
const check = (name, body) => checks.push([name, body])
const assert = (cond, message) => { if (!cond) throw new Error(message) }
const same = (got, want, what) => assert(JSON.stringify(got) === JSON.stringify(want), `${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
const holds = (text, part, what) => assert(text.includes(part), `${what} lacks ${JSON.stringify(part)}`)
const lacks = (text, part, what) => assert(!text.includes(part), `${what} holds ${JSON.stringify(part)}`)

check('meta is a pure literal whose phase titles are the ones the body uses', () => {
  const source = readFileSync(WORKFLOW, 'utf8')
  const { meta, body } = split(source)
  const bare = meta.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, '""')
  assert(/^[\s\w{}[\]:,"]*$/.test(bare), `meta holds more than literals: ${bare.replace(/[\s\w{}[\]:,"]/g, '')}`)
  const values = [...bare.matchAll(/\b([A-Za-z_]\w*)\b(?!\s*:)/g)].map(m => m[1]).filter(word => !['true', 'false', 'null'].includes(word))
  same(values, [], 'names used as values in meta')
  const parsed = new Function(`return (${meta})`)()
  same(parsed.name, 'handover', 'meta name')
  assert(typeof parsed.description === 'string' && parsed.description.length > 0, 'meta has no description')
  const titles = parsed.phases.map(one => one.title)
  const called = [...body.matchAll(/\bphase\('([^']+)'\)/g)].map(m => m[1])
  same(called, titles, 'phase() calls in order against meta.phases')
  for (const [, title] of body.matchAll(/\bphase: '([^']+)'/g)) assert(titles.includes(title), `an agent's phase ${title} is not in meta.phases`)
  for (const one of parsed.phases) assert(!one.model || ['opus', 'sonnet', 'haiku'].includes(one.model), `meta phase ${one.title} names model ${one.model}`)
})

check('no clock and no random number in the script', () => {
  const source = readFileSync(WORKFLOW, 'utf8')
  for (const word of ['Date.now(', 'Math.random(', 'new Date()']) lacks(source, word, 'handover.js')
})

check('missing args stop the run before any agent', async () => {
  const none = await run(WORKFLOW, undefined, answers())
  holds(none.result.error, 'missing args: task, tag, target, brief, kit, notes, prefix, repos, worktrees, leadPorts, testPorts, browserPorts', 'the error')
  same(none.calls.length, 0, 'agents started')
  const partial = await run(WORKFLOW, { ...BASE, kit: '', browserPorts: '' }, answers())
  same(partial.result.error, 'missing args: kit, browserPorts', 'the error')
})

check('go: every phase in order, and a clean push step', async () => {
  const go = await run(WORKFLOW, BASE, answers())
  same(go.phases, ['Scout', 'Lead', 'Check', 'Fix', 'Proof', 'Hand-over'], 'phases')
  same(go.roles, ['scout', 'lead', 'review', 'fix', 'tests', 'browser', 'hand-over'], 'agents')
  same([go.result.blocked, go.result.stuck, go.result.missing, go.result.size], [false, false, [], 'M'], 'blocked, stuck, missing, size')
  same(Object.keys(go.result), ['summary', 'stuck', 'blocked', 'missing', 'size', 'scout', 'lead', 'review', 'tests', 'browser', 'fix', 'timing'], 'return keys')
  same(go.result.summary, 'Summary for the owner.', 'summary')
  const handover = go.prompt('hand-over')
  holds(handover, 'one run step with id "push"', 'the hand-over prompt')
  holds(handover, 'Then run the practice run', 'the hand-over prompt')
  holds(handover, 'frames folder /work/notes/task-1234567/video/pane_frames titled', 'the hand-over prompt')
  // The fix round sends the blocker, major and minor findings, never the nits.
  const sent = JSON.parse(go.prompt('fix').split('The helpers found:\n')[1].split('\n\nThis is the only fix round')[0])
  same(sent.map(one => one.severity), ['major', 'minor'], 'findings sent to the fix round')
})

check('default models and efforts per role', async () => {
  const go = await run(WORKFLOW, BASE, answers())
  const by = key => Object.fromEntries(go.calls.map(call => [call.role, call.opts[key]]))
  same(by('model'), { scout: 'sonnet', lead: 'opus', review: 'opus', fix: 'opus', tests: 'sonnet', browser: 'sonnet', 'hand-over': 'opus' }, 'models')
  same(by('effort'), { scout: 'medium', lead: 'high', review: 'high', fix: 'high', tests: 'medium', browser: 'medium', 'hand-over': 'medium' }, 'efforts')
  for (const call of go.calls) holds(call.opts.label, `(${call.opts.model})`, `the label of ${call.role}`)
})

check('models and efforts from args win over the defaults', async () => {
  const mixed = await run(WORKFLOW, { ...BASE, models: { lead: 'haiku', review: 'sonnet' }, effort: { lead: 'max' } }, answers())
  const lead = mixed.calls.find(call => call.role === 'lead').opts
  const review = mixed.calls.find(call => call.role === 'review').opts
  same([lead.model, lead.effort, review.model, review.effort], ['haiku', 'max', 'sonnet', 'high'], 'lead and review')
  same(mixed.calls.find(call => call.role === 'scout').opts.model, 'sonnet', 'scout model')
})

check('a security brief raises the review effort, and social security does not', async () => {
  const effort = async args => (await run(WORKFLOW, { ...BASE, ...args }, answers())).calls.find(call => call.role === 'review').opts.effort
  same(await effort({ brief: 'Close a security hole in the portal.' }), 'max', 'security brief')
  same(await effort({ brief: 'Wrong social security amount on the payslip.' }), 'high', 'social security brief')
  same(await effort({ security: true }), 'max', 'security arg')
})

check('stop: the scout ends the run', async () => {
  const stop = await run(WORKFLOW, BASE, answers({ scout: { ...DEFAULTS.scout, verdict: 'stop', reason: 'Fixed upstream.' } }))
  same([stop.result.stopped, stop.result.reason, stop.roles, stop.phases], [true, 'Fixed upstream.', ['scout'], ['Scout']], 'stop')
})

check('decide: no question stops, and a question has the lead build the recommended option', async () => {
  const bare = await run(WORKFLOW, BASE, answers({ scout: { ...DEFAULTS.scout, verdict: 'decide' } }))
  same([bare.result.stopped, bare.roles], [true, ['scout']], 'decide without a question')
  const decision = { question: 'Pay the bonus monthly?', options: ['monthly', 'yearly'], recommended: 'monthly', why: 'The input is monthly.' }
  const asked = await run(WORKFLOW, BASE, answers({ scout: { ...DEFAULTS.scout, verdict: 'decide', decision } }))
  holds(asked.prompt('lead'), 'The owner has not decided yet: "Pay the bonus monthly?". Build the recommended option (monthly)', 'the lead prompt')
  holds(asked.prompt('hand-over'), 'Ask the scout\'s open decision ("Pay the bonus monthly?")', 'the hand-over prompt')
})

check('a small task with minor findings only skips the fix round', async () => {
  const small = await run(WORKFLOW, BASE, answers({ scout: { ...DEFAULTS.scout, size: 'S' }, review: findings('minor', 'nit') }))
  same(small.phases, ['Scout', 'Lead', 'Check', 'Proof', 'Hand-over'], 'phases')
  same(small.result.blocked, false, 'blocked')
  holds(small.prompt('hand-over'), 'The fix round was skipped for this small task', 'the hand-over prompt')
  const major = await run(WORKFLOW, BASE, answers({ scout: { ...DEFAULTS.scout, size: 'S' }, review: findings('major') }))
  assert(major.roles.includes('fix'), 'a small task with a major skipped the fix round')
})

check('a fix that needs another review stops before the proof and asks for a redesign', async () => {
  const stuck = await run(WORKFLOW, BASE, answers({ fix: { ...DEFAULTS.fix, open: ['finding 1'], needs_review_again: true } }))
  same(stuck.phases, ['Scout', 'Lead', 'Check', 'Fix', 'Hand-over'], 'phases')
  same([stuck.result.stuck, stuck.result.blocked], [true, true], 'stuck and blocked')
  holds(stuck.prompt('hand-over'), 'one claude step with id "redesign"', 'the hand-over prompt')
  holds(stuck.prompt('hand-over'), 'Skip the practice run', 'the hand-over prompt')
})

check('a fix agent that died leaves its findings open and asks for a rerun', async () => {
  const lost = await run(WORKFLOW, BASE, answers({ fix: null }))
  same([lost.result.stuck, lost.result.blocked, lost.phases.includes('Proof')], [true, true, false], 'stuck, blocked, proof')
  holds(lost.prompt('hand-over'), 'The fix agent returned nothing, so these findings are still open: ["finding 1","finding 2"]', 'the hand-over prompt')
  holds(lost.prompt('hand-over'), 'one claude step with id "rerun"', 'the hand-over prompt')
})

check('no review answer: no fix round, no proof and no push step', async () => {
  const blind = await run(WORKFLOW, BASE, answers({ review: null }))
  same(blind.roles, ['scout', 'lead', 'review', 'hand-over'], 'agents')
  same([blind.result.missing, blind.result.blocked], [['review'], true], 'missing and blocked')
  holds(blind.prompt('hand-over'), 'The review agent returned nothing, so the change has not passed its review.', 'the hand-over prompt')
  holds(blind.prompt('hand-over'), 'one claude step with id "rerun"', 'the hand-over prompt')
})

check('no tests answer blocks the push step, and the video still runs', async () => {
  const untested = await run(WORKFLOW, BASE, answers({ tests: null }))
  same([untested.result.missing, untested.result.blocked, untested.roles.includes('browser')], [['tests'], true, true], 'missing, blocked, browser')
  holds(untested.prompt('hand-over'), 'has not passed its full-module run', 'the hand-over prompt')
})

check('a red final run asks Claude for a proof fix before any push', async () => {
  const red = await run(WORKFLOW, BASE, answers({ tests: findings('blocker') }))
  same(red.result.blocked, true, 'blocked')
  holds(red.prompt('hand-over'), 'one claude step with id "proof-fix"', 'the hand-over prompt')
})

check('no video answer only leaves a gap in the HANDOFF', async () => {
  const dark = await run(WORKFLOW, BASE, answers({ browser: null }))
  same(dark.result.blocked, false, 'blocked')
  holds(dark.prompt('hand-over'), 'The video agent returned nothing', 'the hand-over prompt')
})

check('a dead scout or lead ends the run with an error', async () => {
  same((await run(WORKFLOW, BASE, answers({ scout: null }))).result, { error: 'scout agent returned nothing' }, 'no scout')
  same((await run(WORKFLOW, BASE, answers({ lead: null }))).result.error, 'lead agent returned nothing', 'no lead')
})

check('prompts with only the needed args name no unset value, no home path and no model name', async () => {
  const scenes = [
    answers(),
    answers({ scout: { ...DEFAULTS.scout, verdict: 'decide', decision: { question: 'Which?', options: ['a', 'b'], recommended: 'a', why: 'simpler' } } }),
    answers({ fix: { ...DEFAULTS.fix, needs_review_again: true } }),
    answers({ review: null }),
    answers({ tests: findings('blocker') }),
  ]
  // The last run names its own models, which stay in the agent options and out of the prompts.
  const own = { ...BASE, models: { lead: 'custom-model', fix: 'custom-model', handover: 'custom-model' } }
  for (const [args, scene] of [...scenes.map(scene => [BASE, scene]), [own, answers()]]) {
    const { calls } = await run(WORKFLOW, args, scene)
    for (const { role, prompt } of calls) {
      for (const bad of ['undefined', '[object Object]', '~/', '/home/', 'NaN', 'custom-model']) lacks(prompt, bad, `the ${role} prompt`)
      assert(!/\b(opus|sonnet|haiku)\b/i.test(prompt), `the ${role} prompt names a model of its own`)
    }
  }
  const go = await run(WORKFLOW, BASE, answers())
  holds(go.prompt('lead'), 'Make the task\'s worktrees under /work/src/worktrees/task-1234567/ from a fresh fetch of origin/master', 'the default lead steps')
  holds(go.prompt('lead'), 'bash /work/kit/tools/db/test_db.sh 1234567 <purpose> master', 'the lead prompt')
  holds(go.prompt('lead'), 'Scratch DBs are named ann_1234567_<purpose>', 'the lead prompt')
  holds(go.prompt('lead'), 'Never drop a ann_tpl_* database', 'the lead prompt')
  holds(go.prompt('lead'), 'has websocket-client importable from the virtualenv', 'the lead prompt')
  holds(go.prompt('browser'), 'The story to film: the one key flow of the brief', 'the default video story')
  holds(go.prompt('hand-over'), 'in short plain sentences: at most 4, no list and no colon', 'the default draft voice')
  lacks(go.prompt('scout'), 'the task memory file', 'the scout prompt without a memory arg')
  lacks(go.prompt('lead'), 'the Python of the virtualenv', 'the lead prompt without a venv arg')
})

check('optional args reach the prompts', async () => {
  const full = await run(WORKFLOW, {
    ...BASE, memory: '/work/memory/task.md', voice: '/work/memory/voice.md', pythonPath: '/work/pydeps', venv: '/work/venv',
    leadSteps: 'LEAD STEPS HERE', browserSteps: 'STORY HERE', prs: ['odoo/enterprise#1'], testRuns: 'RUN THIS TOO',
  }, answers())
  holds(full.prompt('scout'), 'Read: the task memory file /work/memory/task.md, the notes folder /work/notes/task-1234567/', 'the scout prompt')
  holds(full.prompt('scout'), 'every PR the brief names (odoo/enterprise#1)', 'the scout prompt')
  holds(full.prompt('lead'), 'puts websocket-client on PYTHONPATH from /work/pydeps (nothing installed)', 'the lead prompt')
  holds(full.prompt('lead'), '--http-interface=127.0.0.1, and the Python of the virtualenv /work/venv.', 'the lead prompt')
  holds(full.prompt('lead'), '\nLEAD STEPS HERE\n', 'the lead prompt')
  holds(full.prompt('browser'), 'The story to film: STORY HERE', 'the browser prompt')
  holds(full.prompt('tests'), 'RUN THIS TOO', 'the tests prompt')
  holds(full.prompt('hand-over'), 'in the owner\'s voice (/work/memory/voice.md)', 'the hand-over prompt')
})

check('every kit file a prompt names ships with the kit', async () => {
  const go = await run(WORKFLOW, { ...BASE, kit: ROOT }, answers())
  const named = new Set(go.calls.flatMap(call => [...call.prompt.matchAll(new RegExp(`${ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[\\w./-]*\\w`, 'g'))].map(m => m[0])))
  assert(named.size >= 8, `only ${named.size} kit files named`)
  for (const path of named) assert(existsSync(path), `${path.slice(ROOT.length + 1)} is named in a prompt but not in the kit`)
})

// The fallback without the Workflow tool: handover_step.mjs replays the workflow on the answers in a folder.
const inFolder = async body => {
  const folder = mkdtempSync(join(tmpdir(), 'handover-step-'))
  try {
    await body(folder)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}
const write = (folder, role, value) => {
  if (typeof value === 'string') writeFileSync(join(folder, `answer_${role}.md`), value)
  else writeFileSync(join(folder, `answer_${role}.json`), JSON.stringify(value))
}

check('the step runner walks the go path one phase at a time, with the same prompts as the workflow', async () => {
  const live = await run(WORKFLOW, BASE, answers())
  await inFolder(async folder => {
    writeFileSync(join(folder, 'args.json'), JSON.stringify(BASE))
    const waves = []
    for (let round = 0; round < 10; round += 1) {
      const out = await step(folder)
      if (out.done) {
        same([out.error, out.stopped, out.blocked, out.summary], [null, false, false, 'Summary for the owner.'], 'the end of the run')
        assert(existsSync(join(folder, 'result.json')), 'no result.json')
        break
      }
      waves.push(out.next.map(one => one.role))
      for (const one of out.next) {
        const written = readFileSync(one.prompt, 'utf8')
        const prompt = live.prompt(one.role)
        assert(written.startsWith(`${prompt}\n\nWhen you are done, write`), `the ${one.role} prompt file differs from the workflow's prompt`)
        holds(written, one.answer, `the ${one.role} prompt file`)
        same(one.model, live.calls.find(call => call.role === one.role).opts.model, `the ${one.role} model`)
        write(folder, one.role, DEFAULTS[one.role])
      }
    }
    same(waves, [['scout'], ['lead'], ['review'], ['fix'], ['tests', 'browser'], ['hand-over']], 'the agents of each step')
  })
})

check('the step runner takes null for an agent that died, and names a broken answer file', async () => {
  await inFolder(async folder => {
    writeFileSync(join(folder, 'args.json'), JSON.stringify(BASE))
    write(folder, 'scout', DEFAULTS.scout)
    write(folder, 'lead', DEFAULTS.lead)
    write(folder, 'review', null)
    const out = await step(folder)
    same(out.next.map(one => one.role), ['hand-over'], 'the next agents after a dead review')
    holds(readFileSync(out.next[0].prompt, 'utf8'), 'The review agent returned nothing', 'the hand-over prompt file')
    writeFileSync(join(folder, 'answer_review.json'), '{"verdict": ')
    let message = ''
    await step(folder).catch(error => { message = error.message })
    holds(message, 'answer_review.json is not valid JSON', 'the error')
  })
  await inFolder(async folder => {
    writeFileSync(join(folder, 'args.json'), JSON.stringify(BASE))
    write(folder, 'scout', { ...DEFAULTS.scout, verdict: 'stop', reason: 'Fixed upstream.' })
    const out = await step(folder)
    same([out.done, out.stopped, out.summary], [true, true, 'Fixed upstream.'], 'a stop from the scout')
  })
})

const main = async () => {
  let failed = 0
  for (const [name, body] of checks) {
    try {
      await body()
      console.log(`ok    ${name}`)
    } catch (error) {
      failed += 1
      console.log(`FAIL  ${name}: ${error.message}`)
    }
  }
  console.log(failed ? `${failed} of ${checks.length} checks failed` : `all passed (${checks.length} checks)`)
  process.exitCode = failed ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
