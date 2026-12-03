export const meta = {
  name: 'handover',
  description: 'One todo task, handed over end to end: a scout reads the live state first and stops at once when nothing is left, then the lead does the work on ready-made test databases, then the review as the likely reviewer would do it, the tests of the touched classes and a captioned demo video in parallel, at most one fix round, and the hand-over with a check script, a send script, a recorded practice run, a review.json with next steps and the minutes per phase. Models and effort per role come from args. Nothing committed, pushed or posted, and no send script is run.',
  whenToUse: 'When the todos pane hands a todo over ("do it yourself in a subagent"), with the args the todos:pane skill lists.',
  phases: [
    { title: 'Scout', detail: 'live task, notes and PR state: go, decide or stop, size, likely reviewer and tester (default Sonnet, medium)', model: 'sonnet' },
    { title: 'Lead', detail: 'investigate, build, drafts, check script and send script on ready-made test databases (default Opus, high)', model: 'opus' },
    { title: 'Check', detail: 'review as the likely reviewer (default Opus)' },
    { title: 'Fix', detail: 'one round at most: blocker, major and clearly right minor findings (default Opus, high)', model: 'opus' },
    { title: 'Proof', detail: 'on the final code, after the last change: one full-module run with tours (default Sonnet), captioned demo video before/after (default Sonnet)' },
    { title: 'Hand-over', detail: 'HANDOFF with minutes per phase, practice run, review.json with next steps and summary (default Opus, medium)', model: 'opus' },
  ],
}

const T = args || {}
// The args the main session gives: the todos:pane skill lists them, and handover-args of the kit's todos_config.py prints the fixed part.
const NEEDED = ['task', 'tag', 'target', 'brief', 'kit', 'notes', 'prefix', 'repos', 'worktrees', 'leadPorts', 'testPorts', 'browserPorts']
const LACKING = NEEDED.filter(key => !T[key])
if (LACKING.length) return { error: `missing args: ${LACKING.join(', ')}` }
const TAG = T.tag
const DIR = `${T.notes}/task-${T.task}`
const CHECK = `${DIR}/check_${TAG}.sh`
const SEND = `${DIR}/send_${TAG}.sh`
const LOG = `${DIR}/practice_${TAG}.log`
const REVIEW_PY = `${T.kit}/tools/review/review.py`
// The scan reads the check script without running it, and the script runs only when the scan found no line that could send.
const SCAN = `python3 ${REVIEW_PY} scan ${CHECK}`
const PRACTICE = `{ ${SCAN} && bash ${CHECK}; } > ${LOG} 2>&1; echo "exit code $?" >> ${LOG}`

// The models and the effort of each role, from args, with these defaults.
// A plain "security" also matches "social security", which most Belgian payroll briefs say, so that one does not count.
const SECURITY = T.security === true || /(?<!social )security/i.test(T.brief || '')
const M = Object.assign({ scout: 'sonnet', lead: 'opus', review: 'opus', tests: 'sonnet', browser: 'sonnet', fix: 'opus', handover: 'opus' }, T.models || {})
const E = Object.assign({ scout: 'medium', lead: 'high', review: SECURITY ? 'max' : 'high', tests: 'medium', browser: 'medium', fix: 'high', handover: 'medium' }, T.effort || {})

// Every agent says when it started and when it finished, so the hand-over can show the minutes per phase.
const CLOCK = 'Run date -u when you start and again just before you answer, and give both times (UTC, to the minute).'
const CLOCK_TEXT = `${CLOCK} Your answer starts with the line "Started: <UTC time>" and ends with the line "Finished: <UTC time>".`
// The hand-over's answer is the owner's summary, so its times go only in the HANDOFF table.
const CLOCK_HANDOVER = `${CLOCK} Put both only in the HANDOFF table, never in your answer.`

const TEST_DB = `${T.kit}/tools/db/test_db.sh`
// The optional parts of the args, each a phrase that is empty or ends with the right separator.
const MEMORY = T.memory ? `the task memory file ${T.memory}, ` : ''
// The tours need websocket-client: from the extra PYTHONPATH of the settings when there is one, else from the virtualenv.
const TOURS = T.pythonPath
  ? `puts websocket-client on PYTHONPATH from ${T.pythonPath} (nothing installed)`
  : 'has websocket-client importable from the virtualenv (nothing installed; say so when it is missing)'
const VENV = T.venv ? `, and the Python of the virtualenv ${T.venv}` : ''
// The lead's work steps and the story of the video, when the main session gives none.
const LEAD_STEPS = `Work out the cause from the brief and the scout's facts. Make the task's worktrees under ${T.worktrees}/task-${T.task}/ from a fresh fetch of origin/${T.target} in ${T.repos}/odoo and ${T.repos}/enterprise (git worktree add), reproduce the problem with a test that fails, then make the smallest change that fixes it.`
const BROWSER_STEPS = 'the one key flow of the brief: what a user sees today, then the same records with the fix.'
// A copied template updated with -u is for iterations only, while the one runbot-like run of the task stays a fresh install with demo data.
const QUICK_RUNS = `Quick runs (yours): only the touched test classes plus the repro test, never the whole module; the tests agent alone runs the whole module once.
Make each database with: bash ${TEST_DB} ${T.task} <purpose> ${T.target} <odoo worktree> <enterprise worktree> <modules the change touches, comma-separated> be
It copies the ready-made database of ${T.target} in seconds, updates those modules to your worktree code and prints the database name on its last line. When it first builds a missing or stale template it says so and takes about 10 minutes: wait for it, in the background, and say so in your report. When the script is missing or stops for any reason (branch mismatch, low disk, a failed update), do not try to repair it: say its line in your report and fall back to a fresh install of the touched modules with demo data.
Then run the touched classes on that database the runbot way (-u the module with --test-tags limited to those classes, as the run-odoo-enterprise skill shows). Drop each copy with scratch-clean db at the end.`

const COMMON = `
${T.brief}

Standing rules for every agent on this task:
- Read first: ${MEMORY}the notes folder ${DIR}/ (HANDOFF and the latest records), the live task and chatter (odoo-com-tasks skill, read-only; if its key fails, say so and go on), and any live PR threads and CI.
- Check a worktree's git status before touching it, and never discard uncommitted work. Nothing is committed, pushed, posted or commented by any agent: the owner's send script does the commit and the push when the owner runs it. Notes and drafts go under ${DIR}/; no memory edits.
- Scratch DBs are named ${T.prefix}${T.task}_<purpose>, on the ports your step gives (check them free with ss first). Clean up with scratch-clean (db and dir), never rm -rf: drop your DBs with their filestores at the end. Never drop a ${T.prefix}tpl_* database: other agents copy them.
- A guard hook may deny a Bash command whose text holds a push, a gh write or an rm of a path it cannot check. Write the check script, the send script and the drafts with the Write tool.
- Run only the check script (${CHECK}), which sends nothing, and only through the practice line your step gives: it scans the script first and does not run it when a line could send. Never run the send script (${SEND}), in no mode: there is no DRY mode, and only the owner runs it.
- Runbot fails a build on any WARNING or ERROR log line even when all tests pass, and reruns a test whose first attempt logs one. Every test run uses ODOO_TEST_FAILURE_RETRIES=1, ${TOURS} so the browser tours really run, and reports failed, errors, WARNING, ERROR and Retrying counts. A skipped tour is a gap to report, not a pass.
- Use the run-odoo-enterprise skill for odoo-bin flags, with --http-interface=127.0.0.1${VENV}.
- Minimal diff, for every PR: the smallest correct change; tests are one class with shared setup, one test per spec rule plus the repro, never one test per review round or edge case; prefer the shorter correct design; before handing over, list the added lines per file and delete every hunk, test or assert whose removal changes no behaviour of the spec (mutation-check what stays).
- Code comments: one sentence per line, each ending with a dot. Commit messages and PR bodies follow the house shape in ${T.kit}/docs/house_rules.md (steps to reproduce, one sentence for the cause, one for the fix and test, task-${T.task}), in plain words, with no AI attribution.`

const SCRIPTS = `Write two scripts with the Write tool, as "The script pair of a run step" in ${T.kit}/docs/review_schema.md describes:
- ${CHECK}: set -euo pipefail, then every check and nothing that changes or sends anything: a fresh fetch, the change still applies cleanly on ${T.target}, no commit on ${T.target} since the base the tests ran on touches a module of the change (else it stops and says to rerun the touched test classes on the new base, which takes minutes), the remote branch is absent or still where you saw it, the commit message file and the PR body file exist and are not empty, and the same for each text the send script posts. It prints one plain line per check and exits non-zero at the first one that fails. It also passes on a second run, when the commit or the upload is already there. When the push sends branches of more than one repository (odoo and enterprise, enterprise and upgrade), each branch sits on the master its repository had at one same moment (fetch both in the same minute and base both on that fetch), and the check stops unless, in each repository, the master commit that came after its base (if any) is newer than the other base (git log --first-parent origin/master, committer dates), since runbot's minimal check then fails with \"Only 1 out of 2 merge base matched\" and starts no other test. It holds no push, no gh write, no curl that writes and no odoo.com write, not even behind a flag, and it runs no other script, sets no DRY flag and does not source push_lib.sh.
- ${SEND}: set -euo pipefail, source ${T.kit}/tools/review/push_lib.sh, review_task ${T.task}, then bash ${CHECK} on a line of its own as the first command (no || and no & after it), then only send lines and read-backs, with nothing that sends outside a send line:
  send "Save the change on your branch" push.commit -- <the commit with the message file>
  send "Upload the change" push.upload -- <the push to the dev remote>
  send "Open the pull request" push.pr -- <gh pr create on odoo/enterprise with base ${T.target}, title = commit subject, body = the PR body file>
  then a read-back of the pull request. Each label says in plain words what its one command does. Texts that get posted are read from their files when the script runs. The script has no DRY mode and must be safe to run twice: send skips what the review file already marks done.
Then run the practice run, which is only the check script: ${PRACTICE}
Read ${LOG} and fix what it shows. Never run ${SEND}.`

const TIMES = {
  started: { type: 'string', description: 'UTC time this agent started, from date -u' },
  finished: { type: 'string', description: 'UTC time this agent finished, from date -u' },
}

function findingsSchema(withWho) {
  const item = {
    title: { type: 'string' },
    severity: { type: 'string', enum: ['blocker', 'major', 'minor', 'nit'] },
    where: { type: 'string' },
    evidence: { type: 'string' },
    fix: { type: 'string' },
  }
  const required = ['title', 'severity', 'where', 'evidence', 'fix']
  if (withWho) {
    item.who = { type: 'string', description: 'who would flag it and in his words, like "reviewer: test too specific", or "house rule: ..."' }
    required.push('who')
  }
  return {
    type: 'object',
    properties: Object.assign({
      verdict: { type: 'string' },
      findings: { type: 'array', items: { type: 'object', properties: item, required } },
      checked_ok: { type: 'array', items: { type: 'string' } },
      numbers: { type: 'string' },
    }, TIMES),
    required: ['verdict', 'findings', 'checked_ok', 'numbers', 'started', 'finished'],
  }
}
const FINDINGS = findingsSchema(false)
const REVIEW_FINDINGS = findingsSchema(true)

const PERSON = {
  type: 'object',
  properties: {
    login: { type: 'string', description: 'GitHub or odoo.com login, empty when unknown' },
    source: { type: 'string', description: 'where it comes from: a task tag, or the reviewers of which recent PRs' },
  },
  required: ['login', 'source'],
}

const SCOUT = {
  type: 'object',
  properties: Object.assign({
    verdict: { type: 'string', enum: ['go', 'decide', 'stop'] },
    reason: { type: 'string', description: 'one or two plain lines on why this verdict' },
    size: { type: 'string', enum: ['S', 'M', 'L'] },
    facts: { type: 'array', items: { type: 'string' }, description: 'the facts the lead needs, each one short line with where it was read' },
    prs: {
      type: 'array',
      items: {
        type: 'object',
        properties: { ref: { type: 'string' }, state: { type: 'string' }, waiting_on: { type: 'string' } },
        required: ['ref', 'state', 'waiting_on'],
      },
    },
    decision: {
      type: 'object',
      description: 'only on decide: the one choice only the owner can make',
      properties: {
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } },
        recommended: { type: 'string' },
        why: { type: 'string' },
      },
      required: ['question', 'options', 'recommended', 'why'],
    },
    reviewer: PERSON,
    tester: PERSON,
  }, TIMES),
  required: ['verdict', 'reason', 'size', 'facts', 'prs', 'reviewer', 'tester', 'started', 'finished'],
}

const FIX = {
  type: 'object',
  properties: Object.assign({
    report: { type: 'string', description: 'what changed, which findings were rejected and why, the test counts and the last lines of the practice log' },
    open: { type: 'array', items: { type: 'string' }, description: 'findings still open after this round, one line each' },
    needs_review_again: { type: 'boolean', description: 'true when a blocker or major is still open, a test still fails, or the fix changed the design so much that it must be reviewed again' },
  }, TIMES),
  required: ['report', 'open', 'needs_review_again', 'started', 'finished'],
}

phase('Scout')
const scout = await agent(`${T.brief}

You scout this task before anyone builds anything. Read-only: no edits, no database, no server, no worktree change. Keep it to about 5 minutes.
${CLOCK}
Read: ${MEMORY}the notes folder ${DIR}/ (HANDOFF, review.json and the latest records), the live task and its chatter with the odoo-com-tasks skill (stage, state, tags, assignees, who set them; if its key fails, say so and go on), and the live state of every PR the brief names${T.prs ? ` (${[].concat(T.prs).join(', ')})` : ''} with python3 ${T.kit}/tools/review/pr_state.py <ref> [<ref> ...]; when that script is missing, use gh pr view and gh pr checks instead (read-only).
Also look whether the fix is already on ${T.target} upstream (a fresh git fetch, then git log of the touched files on origin/${T.target}), and whether someone else took the task or opened a PR for it.
Return:
- verdict "stop" when nothing is left: already fixed upstream, someone else did it, or the brief's goal is already reached; the reason says which, with the evidence.
- verdict "decide" when a choice only the owner can make blocks the work (product behavior, a PO question, the target branch when the rules leave it open); give it as one question with 2 to 4 options and the one you recommend, in plain words.
- verdict "go" otherwise.
- size S (one small change and one test, under an hour of agent work), M (a few files or a test class, a few hours) or L (a design change or several modules).
- facts: only what the lead needs and could get wrong, each with where you read it.
- reviewer: from the task tag review-<login>, else the people who reviewed the module's recent merged PRs, else empty. Find those with one read-only gh api graphql search query over odoo/odoo and odoo/enterprise (is:pr is:merged, the module name, the last 10, with their reviews); GitHub reads go only through gh api graphql, gh pr view and gh pr checks. tester: from the tag validation-<login>, else empty. Say the source of each.`, { label: `scout ${T.task} (${M.scout})`, phase: 'Scout', model: M.scout, effort: E.scout, schema: SCOUT })

if (!scout) return { error: 'scout agent returned nothing' }
if (scout.verdict === 'stop') {
  log(`Scout says stop: ${scout.reason}`)
  return { stopped: true, reason: scout.reason, scout }
}
// The schema cannot require a decision only on decide, so a decide without one stops here rather than running as go.
if (scout.verdict === 'decide' && !scout.decision) {
  log('Scout said decide but gave no question: stopped.')
  return { stopped: true, reason: 'scout said decide but gave no question', scout }
}
const SIZE = scout.size || 'M'
const REVIEWER = (scout.reviewer && scout.reviewer.login) || ''
const TESTER = (scout.tester && scout.tester.login) || ''
log(`Scout: ${scout.verdict}, size ${SIZE}, reviewer ${REVIEWER || 'unknown'}, tester ${TESTER || 'unknown'}.`)

const SCOUTED = `The scout's findings (read live at ${scout.started}):
${JSON.stringify({ verdict: scout.verdict, size: SIZE, facts: scout.facts, prs: scout.prs, decision: scout.decision || null, reviewer: scout.reviewer, tester: scout.tester }, null, 1)}`
const DECIDE = scout.verdict === 'decide'
  ? `The owner has not decided yet: "${scout.decision.question}". Build the recommended option (${scout.decision.recommended}) and nothing else; the hand-over asks him the decision.`
  : ''

phase('Lead')
const lead = await agent(`${COMMON}

${SCOUTED}
${DECIDE}

You lead this task. Ports ${T.leadPorts}.
${CLOCK_TEXT}
${T.leadSteps || LEAD_STEPS}
${QUICK_RUNS}
Then write the commit message and the PR body (commit body shape), each in its own file.
${SCRIPTS}
Before handing over, run one quick test of your own (the new or changed test, runbot-like, on a database from the line above), plus a mutation check: break the fix in a copy of the module placed first in the addons path, show the test goes red, remove the copy.
Report: what you found and why, the target branch with evidence, the worktree and its diff, the modules the change touches, the files written, your test and mutation output with how long each run took, the last lines of the practice run, and anything open for the owner.`, { label: `lead ${T.task} (${M.lead})`, phase: 'Lead', model: M.lead, effort: E.lead })

if (!lead) return { error: 'lead agent returned nothing', scout }

const PROFILE = REVIEWER
  ? `the profile of the likely reviewer, ${T.notes}/reviewers/${REVIEWER}.md (skip it when it is missing), and of the tester ${TESTER ? `${T.notes}/reviewers/${TESTER}.md` : '(unknown)'}`
  : `the reviewer profiles in ${T.notes}/reviewers/ of the people who reviewed this module last (skip any that is missing)`

phase('Check')
const review = await agent(`${COMMON}

${SCOUTED}

The lead's report:
${lead}

Independent review; trust no report. Review the diff the way the likely reviewer ${REVIEWER || '(unknown)'} would, before he sees it.
${CLOCK}
Read first: ${PROFILE}; the pre-hand-over checklist ${T.notes}/reviewers/CHECKLIST.md, when it exists; and the house rules in ${T.kit}/docs/house_rules.md.
Read the diff and the code around it, and check the target branch is the oldest supported one with the bug (per the branch table in ${T.kit}/docs/house_rules.md). Run the odoo-review skill on the diff, and odoo-security if sudo, SQL or domains built from input appear; when one of them is not installed, say so and do its part by hand.
Look for what reviewers flag most: a choice nobody explained (list each one he would ask "why" about and where the answer is, a comment or the PR text), code not matching the code next to it, a test too specific or not needed, a condition that is always true, an unrelated change in the commit, a real case missed, a feature that does not work end to end.
Check the commit message and PR body (house shape, true, plain words, no AI slop: no filler, no narration of how the fix was made, no chained "so X, which Y" sentences).
Read both scripts line by line, without running the send script:
- ${CHECK} holds nothing that changes or sends anything, and checks everything the send script relies on.
- ${SEND} runs the check script before its first send, sends only through send lines, reads posted texts from their files, and has no DRY mode.
- Each send label says what its command really does: a label "Upload the change" on a command that also opens a pull request, or on a forced upload, is a blocker.
- The script sends to the right remote, branch, repository and base (${T.target}), and nothing else goes out.
You may run the check script once, and only through this line, which does not run it when the scan finds a line that could send: ${SCAN} && bash ${CHECK} Read-only otherwise: no edits.
Report findings with severity and evidence; each finding names who would flag it, in his words ("reviewer: test too specific", "reviewer: why this field?", or "house rule: ..." when no reviewer would).`, { label: `review ${T.task} (${M.review})`, phase: 'Check', model: M.review, effort: E.review, schema: REVIEW_FINDINGS })

// The review gates the fix round; the full-module run and the video come once, on the final code.
if (!review) log('No answer from the review agent: no fix round and no push step; the hand-over asks the owner to run it again.')
const allFindings = review ? review.findings || [] : []
const heavy = allFindings.filter(f => f.severity === 'blocker' || f.severity === 'major')
const toFix = allFindings.filter(f => f.severity !== 'nit')
// A small task skips the fix round unless a blocker or a major came up, and the minors go to the owner as notes.
const runFix = !!review && (SIZE === 'S' ? heavy.length > 0 : toFix.length > 0)
log(`Check done: ${heavy.length} blocker or major, ${toFix.length - heavy.length} minor findings; size ${SIZE}, fix round ${runFix ? 'runs' : 'skipped'}.`)

let fix = null
if (runFix) {
  phase('Fix')
  fix = await agent(`${COMMON}

You lead this task. Your earlier report:
${lead}

The helpers found:
${JSON.stringify(toFix, null, 1)}

This is the only fix round: nobody reviews your change again before the owner sees it.
${CLOCK}
Check each finding against the code first. Fix every blocker and major that holds, and every minor that is clearly right and cheap; say which you reject and why. Keep the change as small as the findings need.
${QUICK_RUNS}
Rerun only the affected test classes and the repro (ports ${T.leadPorts}), update the commit message, the PR body, the check script and the send script, then run only the check script again: ${PRACTICE}
Set needs_review_again to true when a blocker or major is still open, a test still fails, or your change reworked the design beyond the findings: the workflow then stops and hands the open findings to the owner instead of fixing the fix.`, { label: `fix ${T.task} (${M.fix})`, phase: 'Fix', model: M.fix, effort: E.fix, schema: FIX })
}

// After the second fix of a fix comes a redesign, so a fix that would need another review stops here.
// A fix agent that returned nothing leaves every finding it was given open.
const FIX_LOST = runFix && !fix
const STUCK = FIX_LOST || !!(fix && fix.needs_review_again)
if (FIX_LOST) log('The fix agent returned nothing: its findings stay open, and the hand-over gives them to the owner.')
else if (STUCK) log(`Fix round left ${(fix.open || []).length} findings open: the hand-over gives them to the owner, no second round.`)
// The one full-module run and the video show the final code, so they run after the last change, and not at all when nothing can be pushed.
const RUN_PROOF = !!review && !STUCK
const PROOF_NOTE = fix ? `\n\nThe fix round changed the code after the lead: test and film the worktree as it is now. The fix agent's report:\n${JSON.stringify(fix, null, 1)}` : ''
let tests = null
let browser = null
if (RUN_PROOF) {
  phase('Proof')
  const proof = await parallel([
  () => agent(`${COMMON}

The lead's report:
${lead}${PROOF_NOTE}

You hold the test proof of this task before the push. Ports ${T.testPorts}. Runbot runs the whole module on the PR, so no local whole-module run and no local all-localization check here.
${CLOCK}
Run the change the way runbot does, but only the test classes the change touches and the classes of its modules that call the changed code, on a copy from ${TEST_DB} (seconds; it holds test data). ${T.testRuns || ''}
For each run give failed, errors, WARNING, ERROR and Retrying counts, how long it took, and each WARNING, ERROR and Retrying line with its cause. Run any failing test class on the plain target branch too, on a copy from ${TEST_DB}, to tell the change's failures from the branch's own. One mutation of your own, on a copy from ${TEST_DB} with only the touched class: break the fix in a copy of the module placed first in the addons path, show the new test goes red, remove the copy. Put problems in findings and the counts in numbers.`, { label: `tests ${T.task} (${M.tests})`, phase: 'Proof', model: M.tests, effort: E.tests, schema: FINDINGS }),

  () => agent(`${COMMON}

The lead's report:
${lead}${PROOF_NOTE}

Make the demo video of this change, as ${T.kit}/docs/video.md says: read it whole, and the example film script it names. The owner understands a task from this video, not from separate screenshots. Ports ${T.browserPorts}; headless Chrome only, never a window on the user's display, never odoo-browser for localhost.
${CLOCK}
Part 1 = the plain target branch (a detached worktree under ${T.worktrees}/task-${T.task}/ui${TAG}-before, removed with git worktree remove at the end). Part 2 = the lead's worktree, read-only, on the same demo records.
Never install modules from scratch. First run ${T.kit}/tools/db/templates.sh ${T.target} be --if-stale, which does nothing when the template is fresh, waits when another agent is building it, and rebuilds it (about 10 minutes, in the background) when it is missing or older than 3 days.
Then start both servers in parallel, each with ${T.kit}/tools/video/prepare.sh ${T.task} <before|after> <odoo dir> <enterprise dir> <port> <modules the change touches, comma-separated> ${T.target} (a copy of the ready-made database with only those modules updated, a minute or two); the last argument is the branch, and without it the script copies the master template.
The story to film: ${T.browserSteps || BROWSER_STEPS}
Captions in plain words a new payroll officer understands, at most two lines each; every number in a caption read from the screen with a check before it is shown. At most 90 seconds: the one key flow of the task, today then with the fix, intro card first, summary card last.
Check your own contact sheet and retake only for a wrong number or a misleading shot, never for caption polish; the whole video job should take about 20 to 30 minutes.
Everything goes to ${DIR}/video/: setup_demo.py, demo_ids.json, film.mjs, the raw folders, the shots files, ${T.task}_video.mp4 and .webm with the pane_frames folder that encode.mjs writes next to them, the contact sheet, and the cuts check. No web page and no artifact: the owner watches the video from the review pane. Look at the contact sheet and a few frames yourself.
README.md there: what was filmed, the shot list with times, the numbers checked, console errors, and the ERROR and WARNING counts of both server logs. Cleanup: servers, Chrome, DBs, filestores, the before worktree. Report problems as findings.`, { label: `browser ${T.task} (${M.browser})`, phase: 'Proof', model: M.browser, effort: E.browser, schema: FINDINGS }),
  ])
  tests = proof[0]
  browser = proof[1]
}
// The review and the full-module run are the two gates before a push, so a missing one blocks the push step.
// A missing video only leaves a gap in the HANDOFF.
const MISSING = [!review && 'review', RUN_PROOF && !tests && 'tests'].filter(Boolean)
if (MISSING.length) log(`No answer from: ${MISSING.join(', ')}. No push step; the hand-over asks the owner to run it again.`)
if (RUN_PROOF && !browser) log('No answer from the video agent: the HANDOFF says there is no video.')
// A blocker or major from the final run (a failure the change causes) leaves no push step: Claude fixes it first.
const PROOF_RED = (tests && tests.findings || []).filter(f => f.severity === 'blocker' || f.severity === 'major')
if (PROOF_RED.length) log(`The final full-module run found ${PROOF_RED.length} blocker or major: no push step this round.`)

// Any of these means no push step and no practice run this round.
const BLOCKED = STUCK || MISSING.length > 0 || PROOF_RED.length > 0
const BLOCKED_WHY = MISSING.length
  ? `The ${MISSING.join(' and the ')} agent returned nothing, so the change has not passed ${MISSING.includes('review') ? 'its review' : 'its full-module run'}.`
  : FIX_LOST
    ? `The fix agent returned nothing, so these findings are still open: ${JSON.stringify(toFix.map(f => f.title))}.`
    : STUCK
      ? 'The fix round left findings open that would need another review, and the rule is a redesign after the second fix of a fix.'
      : `The final full-module run found failures the change causes: ${JSON.stringify(PROOF_RED.map(f => f.title))}.`

const TIMING = {
  scout: [scout.started, scout.finished],
  review: review && [review.started, review.finished],
  tests: tests && [tests.started, tests.finished],
  browser: browser && [browser.started, browser.finished],
  fix: fix && [fix.started, fix.finished],
}

const ROUND = `If ${DIR}/review.json is already there from an earlier round (its run step names other scripts than ${CHECK} and ${SEND}, or its decisions are answered and taken), this is a new round: first move that round's answered decisions and its posted or obsolete replies and send steps to ${DIR}/review_archive_<mmdd>.json next to it (mmdd = today, from date -u +%m%d; add to that file when it exists, never drop what it holds), as ${T.kit}/docs/review_schema.md says, so the pages show only what is open now. Keep its chat, the answer of every decision you keep and every done mark you did not set.`

// A voice file shows how the owner writes; without one, the drafts keep the limits review.py check applies.
const DRAFTS = `Every draft you write (each reply and each message the owner sends) must pass python3 ${REVIEW_PY} check with no message warning of any kind. Rewrite the draft until check prints none for it, ${T.voice ? `in the owner's voice (${T.voice})` : 'in short plain sentences: at most 4, no list and no colon'}.`

const REDESIGN = STUCK && !FIX_LOST
const NEXT = BLOCKED
  ? `- next: ${BLOCKED_WHY} Write no run step and do no practice run. ${REDESIGN
    ? 'Write one claude step with id "redesign" whose why says in at most 2 short sentences what is still wrong and that the fix needs a new design'
    : PROOF_RED.length && !MISSING.length && !FIX_LOST
      ? 'Write one claude step with id "proof-fix" whose why says in at most 2 short sentences which tests fail and that Claude fixes them before any push'
      : 'Write one claude step with id "rerun" whose why says in at most 2 short sentences which agent did not answer and that the workflow must run again before anything is pushed'}; then one send step per message the owner would send, if any.`
  : `- next: the steps that move the task on, in order:
  1. one run step with id "push": label (at most 8 plain words, what the script does), "send": the send script, "check": the check script, "does": at most 3 plain lines on what goes out and where, "practice": null, and one part per send line of the script, same ids and labels, in the same order (commit, upload, pr);
  2. one send step for each message the owner sends by hand (a note to the tester${TESTER ? ` ${TESTER}` : ''}, a reply to a reviewer), with who gets it, where, the draft file, gist and verify;
  3. one wait step for what comes after, such as "the tests to go green" or "the reviewer". The todo refresh or the owner closes it once that happened.
  No file or script names in a label or a does line.`

const PRACTICE_STEP = BLOCKED
  ?'Skip the practice run: there is no run step this round.'
  : `Then run the practice run on the scripts as they are now, which is only the check script: ${PRACTICE}
Record it: python3 ${REVIEW_PY} practice ${T.task} push --ok --output ${LOG} when the log ends with exit code 0, else the same with --fail in place of --ok, and say in the summary what failed. Never write the practice field by hand, and never run the send script.`

phase('Hand-over')
const handover = await agent(`${COMMON}

${CLOCK_HANDOVER}
Write ${DIR}/HANDOFF_${TAG}.md from the results below, claiming nothing they don't show: what was wrong and why, the target branch, the change, the tests with counts, the mutation, the browser check, the review findings with who would flag each, and what is left for the owner in order (a decision only if the owner alone can take it, as one proposal with yes or no in plain words; then the next steps as the review file lists them).${REDESIGN ? ' Say plainly that the fix round left findings open and list them: the owner decides how to redesign, no agent fixes the fix again.' : ''}${BLOCKED && !REDESIGN ? ` Say plainly at the top: ${BLOCKED_WHY} Nothing may be pushed until the workflow runs again.` : ''}${!browser ? ' The video agent returned nothing: say there is no video, and leave it out of the media.' : ''}${!runFix && toFix.length ? ' The fix round was skipped for this small task: list the open minor findings as notes for the owner.' : ''}
End the HANDOFF with a table of the minutes per phase (Scout, Lead, Check, Fix, Hand-over, and the total), from the start and end times the results give; the Check phase is its slowest agent, a skipped phase shows "skipped", and your own row runs from your start to the moment you write the table, and the total runs from the scout's start to that moment. Times so far: ${JSON.stringify(TIMING)}; the lead's are on the first and last lines of its report.
Results:
${JSON.stringify({ scout, lead, review, tests, browser, fix }, null, 1)}

Then write ${DIR}/review.json, the owner's review pages, in the format of ${T.kit}/docs/review_schema.md (read it whole; start from python3 ${REVIEW_PY} new ${T.task} when no file is there), with absolute paths, written to a temp file in that folder and renamed over it.
${ROUND}
- summary: one or two plain lines, what changed and why. context: the HANDOFF and the main logs and diffs.
- decisions: only what the owner alone can decide, each a question with 2 to 4 options, the recommended one and the effect of each, with media when it helps; none when nothing is left to decide. Every option carries "then": "go" when the scripts on file may run after that answer, "work" when the answer asks for a change first.${scout.verdict === 'decide' && scout.decision ? ` Ask the scout's open decision ("${scout.decision.question}") as one of them, with the option the lead built (${scout.decision.recommended}) as the recommended one and "then": "go" on it.` : ''}
- proof: the tests with their counts; media: first the demo video's frames folder ${DIR}/video/pane_frames titled "Video: <what it shows>" (the pane plays it like a video), then at most two key stills only if they add something; the commit message and PR body files; each drafted reply or message in its own file holding only the text to post, with no heading such as "Draft for ..., not sent" and no quoted line (split a combined draft into one file per reply next to it), posted false. No "command" in proof and no "verdict".
${NEXT}
${DRAFTS}
${PRACTICE_STEP}
Run python3 ${REVIEW_PY} check on the file and fix every problem and every warning it prints; after any change to a script, do the practice run and record it again. Then run python3 ${REVIEW_PY} sync, which marks the todo item; if it says a refresh is under way, say so in the summary.

Return a summary for the owner in at most 8 short lines: what was wrong, the fix and target branch, tests, browser check, any decision they must take, whether the practice run passed (or why there is no push step this round), the review.json path, and the first next step in the words of its label.`, { label: `hand-over ${T.task} (${M.handover})`, phase: 'Hand-over', model: M.handover, effort: E.handover })

return { summary: handover, stuck: STUCK, blocked: BLOCKED, missing: MISSING, size: SIZE, scout, lead, review, tests, browser, fix, timing: TIMING }
