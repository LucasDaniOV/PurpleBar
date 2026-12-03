import type { EngineInterface } from 'claude-code'

// The settings of the pane: the three userConfig options of the manifest, the settings file beside the mirror, and the values derived from them.
// Install and /config ask for the login, the repos folder and the project; every other setting has a default and goes in the settings file.
// Every other file of the mod reads them through settings(), and every script of the kit reads their mirror through tools/todos_config.py.
// tests/config_defaults.ts pins the mirror of the defaults, and the Python side asserts the same file.

export type Mix = { label: string; line: string; note: string }

export type Settings = {
  home: string
  // The stable link to the kit, which prompts and scripts name, since an installed plugin moves at each update.
  kit: string
  // The plugin's own folder as the engine names it, empty where it names none, as in a test that does not answer process.hookEnv.
  pluginRoot: string
  // The plugin's own folder, else the kit link: the pane runs its own scripts from here.
  root: string
  mirrorPath: string
  // The JSON file the person writes the settings beyond the three of /config into.
  settingsFile: string
  // The person's own picture for the head of the list, beside the settings file and never part of the repo.
  logoFile: string
  login: string
  prefix: string
  reposDir: string
  worktrees: string
  notesDir: string
  stateDir: string
  project: number
  mixes: Mix[]
  transcriptDirs: string[]
  ports: string
  opener: string
  editor: string
  guard: boolean
  venv: string
  pythonPath: string
  showNewbieTasks: boolean
  estimateStore: string
  // The next three shape the prompts only, so the mirror leaves them out.
  // False leaves "Follow the todos:pane skill." out of every prompt, for a person whose own skills answer the pane.
  skillLine: boolean
  // False leaves the line that names the todos:handover workflow out of the hand-over brief.
  handoverWorkflow: boolean
  // The person's own name for a kit file or name the prompts give, used word for word in its place.
  names: Record<string, string>
  // The mix entries left out, each with why, for one toast at the start.
  dropped: string[]
}

type Env = { HOME?: string; USER?: string; CLAUDE_CONFIG_DIR?: string; XDG_CONFIG_HOME?: string; XDG_DATA_HOME?: string }
type Facts = { root?: string; venvExists?: boolean }

export const VERSION = 1
export const PLUGIN = 'todos 0.2.0'
export const DEFAULT_MIXES = [
  'Opus only | Opus only: the lead agent and every helper agent run on Opus.',
  'Opus lead, mixed helpers | mix: the lead on Opus, reviews on Opus, mechanical runs on Sonnet or Haiku.',
  'Sonnet only | Sonnet only: the lead agent and every helper agent run on Sonnet.',
]
const DEFAULT_PORTS = '8781-8789'
// The three settings of /config with their manifest defaults: a value that differs from its default wins over the settings file.
const CONFIG_DEFAULTS: Record<string, unknown> = { login: '', reposDir: '~/src', project: 0 }
// Every key the settings file may hold, with the kind of value it takes.
const FILE_KINDS: Record<string, string> = {
  login: 'text', reposDir: 'text', project: 'number', notesDir: 'text', stateDir: 'text', mixes: 'list', transcriptDirs: 'list', ports: 'text',
  opener: 'text', editor: 'text', guard: 'boolean', venv: 'text', pythonPath: 'text', showNewbieTasks: 'boolean', skillLine: 'boolean',
  handoverWorkflow: 'boolean', names: 'object',
}
const KIND_WORDS: Record<string, string> = { text: 'a text', number: 'a number', list: 'a list', boolean: 'true or false', object: 'an object' }
const kindOf = (value: unknown) =>
  Array.isArray(value) ? 'list' : value === null ? 'null' : typeof value === 'string' ? 'text' : typeof value === 'object' ? 'object' : typeof value
// What the prompts name, each of which the names setting may replace: kit files by their path in the kit, then two names.
export const NAME_KEYS = [
  'tools/todos_refresh.py', 'tools/todos_merge.py', 'tools/candidates_refresh.py', 'tools/review/review.py', 'docs/review_schema.md',
  'skills/odoo-com-tasks/driver.py', 'todos:estimate-task', 'shared browser',
]
// One digit picks a mix, so at most nine are offered.
const MOST_MIXES = 9

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

// A path with ~ written out, and without a trailing slash.
export const expandWith = (home: string, path: string) => {
  const one = path.trim()
  const full = one === '~' ? home : one.startsWith('~/') ? home + one.slice(1) : one
  return full.replace(/(.)\/+$/, '$1')
}

// A path under the home folder written with ~, as the prompts name it.
export const tildeWith = (home: string, path: string) => (home !== '' && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)

// The scratch database prefix: the login, else the system user, else todos, as a safe lowercase name.
export const prefixOf = (login: string, user: string) => `${(login || user || 'todos').toLowerCase().replace(/[^a-z0-9_]/g, '_')}_`

// Each entry is label | line or label | line | note; one with no line is left out and named in dropped.
export const parseMixes = (lines: unknown) => {
  const mixes: Mix[] = []
  const dropped: string[] = []
  for (const entry of Array.isArray(lines) ? lines : []) {
    const raw = String(entry)
    if (raw.trim() === '') {
      continue
    }
    const [label = '', line = '', ...rest] = raw.split(' | ').map(part => part.trim())
    if (label === '' || line === '') {
      dropped.push(`The model mix "${raw.trim()}" has no line after " | ", so it was left out.`)
      continue
    }
    mixes.push({ label, line, note: rest.join(' | ').trim() })
  }
  if (mixes.length > MOST_MIXES) {
    dropped.push(`Only the first ${MOST_MIXES} model mixes are offered.`)
  }
  return { mixes: mixes.slice(0, MOST_MIXES), dropped }
}

const xdgOf = (home: string, value: string | undefined, fallback: string) => (value?.startsWith('/') ? value : `${home}/${fallback}`)

// The values of the settings file, with each one /config sets to another value than its default in its place.
export const mergeOptions = (options: Record<string, unknown>, file: Record<string, unknown> = {}) => {
  const merged: Record<string, unknown> = { ...file }
  for (const [key, value] of Object.entries(options)) {
    const fallback = CONFIG_DEFAULTS[key]
    const isDefault = value === undefined || value === null || String(value).trim() === String(fallback)
    if (!isDefault || !(key in merged)) {
      merged[key] = value
    }
  }
  return merged
}

// Only text values for known names count, so a typo never lands in a prompt.
const namesOf = (value: unknown) => {
  const names: Record<string, string> = {}
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, one] of Object.entries(value as Record<string, unknown>)) {
      if (NAME_KEYS.includes(key) && text(one) !== '') {
        names[key] = text(one)
      }
    }
  }
  return names
}

// The whole computation, with no engine call, so the tests and the Python reader can pin it.
// The settings file comes from the caller, since only loadSettings reads files.
export const settingsFrom = (given: Record<string, unknown>, env: Env, facts: Facts = {}, file: Record<string, unknown> = {}): Settings => {
  const options = mergeOptions(given, file)
  const home = env.HOME ?? ''
  const expand = (path: string) => expandWith(home, path)
  const reposDir = expand(text(options.reposDir) || '~/src')
  const notesDir = text(options.notesDir) !== '' ? expand(text(options.notesDir)) : `${reposDir}/notes`
  const stateDir = text(options.stateDir) !== '' ? expand(text(options.stateDir)) : `${notesDir}/state`
  const configDir = expand(env.CLAUDE_CONFIG_DIR || '~/.claude')
  const extra = (Array.isArray(options.transcriptDirs) ? options.transcriptDirs : []).map(one => expand(String(one))).filter(one => one !== '')
  // The extra folders to read workflow records from come first, then the projects folder of Claude Code.
  const transcriptDirs = [...new Set([...extra, `${configDir}/projects`])]
  const parsed = parseMixes(options.mixes)
  const mixes = parsed.mixes.length > 0 ? parsed : parseMixes(DEFAULT_MIXES)
  const venv = text(options.venv) !== '' ? expand(text(options.venv)) : facts.venvExists ? `${reposDir}/odoo-venv` : ''
  const opener = text(options.opener) || 'xdg-open'
  const login = text(options.login)
  const kit = `${xdgOf(home, env.XDG_DATA_HOME, '.local/share')}/todos-pane/kit`
  const configHome = `${xdgOf(home, env.XDG_CONFIG_HOME, '.config')}/todos-pane`
  return {
    home,
    kit,
    pluginRoot: facts.root ?? '',
    root: facts.root || kit,
    mirrorPath: `${configHome}/config.json`,
    settingsFile: `${configHome}/settings.json`,
    // One picture per login, so a new login gets a drawing of its own.
    logoFile: `${configHome}/logo-${prefixOf(login, '').slice(0, -1)}.png`,
    login,
    prefix: prefixOf(login, env.USER ?? ''),
    reposDir,
    worktrees: `${reposDir}/worktrees`,
    notesDir,
    stateDir,
    project: Number(options.project) || 0,
    mixes: mixes.mixes,
    transcriptDirs,
    ports: text(options.ports) || DEFAULT_PORTS,
    opener,
    editor: text(options.editor) || opener,
    guard: options.guard === undefined ? true : !!options.guard,
    venv,
    pythonPath: text(options.pythonPath),
    showNewbieTasks: !!options.showNewbieTasks,
    estimateStore: `${reposDir}/task_estimates.db`,
    skillLine: options.skillLine === undefined ? true : !!options.skillLine,
    handoverWorkflow: options.handoverWorkflow === undefined ? true : !!options.handoverWorkflow,
    names: namesOf(options.names),
    dropped: parsed.dropped,
  }
}

// The settings file as an object, and a line for each problem: text that is no JSON object, or keys it cannot hold.
export const parseSettingsFile = (path: string, body: string | undefined) => {
  if (body === undefined || body.trim() === '') {
    return { values: {} as Record<string, unknown>, problems: [] as string[] }
  }
  let values: unknown
  try {
    values = JSON.parse(body)
  } catch (error) {
    return { values: {}, problems: [`The settings file ${path} is not valid JSON, so its values are left out: ${String(error)}`] }
  }
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    return { values: {}, problems: [`The settings file ${path} holds no JSON object, so its values are left out.`] }
  }
  const known: Record<string, unknown> = {}
  const unknown: string[] = []
  const wrong: string[] = []
  for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
    const kind = FILE_KINDS[key]
    if (kind === undefined) {
      unknown.push(key)
    } else if (kindOf(value) !== kind) {
      wrong.push(`${key} (${KIND_WORDS[kind]})`)
    } else {
      known[key] = value
    }
  }
  const names = known.names ? Object.keys(known.names as object).filter(key => !NAME_KEYS.includes(key)) : []
  return {
    values: known,
    problems: [
      unknown.length > 0 ? `The settings file ${path} holds keys the pane does not know, left out: ${unknown.join(', ')}.` : '',
      wrong.length > 0 ? `The settings file ${path} holds values of the wrong kind, left out: ${wrong.join(', ')}.` : '',
      names.length > 0 ? `The names of the settings file ${path} hold keys the pane does not know, left out: ${names.join(', ')}.` : '',
    ].filter(line => line !== ''),
  }
}

// What the scripts read, in the order tests/config_defaults.ts has it; no secret is ever part of it.
export const mirrorOf = (s: Settings) => ({
  version: VERSION,
  plugin: PLUGIN,
  kit: s.kit,
  login: s.login,
  prefix: s.prefix,
  reposDir: s.reposDir,
  worktrees: s.worktrees,
  notesDir: s.notesDir,
  stateDir: s.stateDir,
  project: s.project,
  mixes: s.mixes,
  transcriptDirs: s.transcriptDirs,
  ports: s.ports,
  opener: s.opener,
  editor: s.editor,
  guard: s.guard,
  venv: s.venv,
  pythonPath: s.pythonPath,
  showNewbieTasks: s.showNewbieTasks,
  estimateStore: s.estimateStore,
})

let options: Record<string, unknown> = {}
// The values of the settings file read at the last session start.
let fileValues: Record<string, unknown> = {}
let current: Settings = settingsFrom({}, {})

export const settings = () => current

// A path under the home folder, written with ~.
export const tilde = (path: string) => tildeWith(current.home, path)

// A path with ~ written out, for the files API, which expands nothing.
export const expandPath = (path: string) => expandWith(current.home, path)

// register keeps the options, and every session start computes the settings again from them.
export const useOptions = (given: Record<string, unknown> | undefined) => {
  options = given ?? {}
  current = settingsFrom(options, { HOME: current.home }, {}, fileValues)
}

// A kit file or name as the prompts give it: the person's own name from the settings, else the kit's.
export const named = (key: string) => current.names[key] ?? (key.includes('/') ? `${tildeWith(current.home, current.kit)}/${key}` : key)

// The task's page on odoo.com, in the project when one is set.
export const taskUrl = (id: string) =>
  current.project > 0 ? `https://www.odoo.com/odoo/project/${current.project}/tasks/${id}` : `https://www.odoo.com/odoo/project.task/${id}`

// Each read is its own call, since the engine reads the names off the source.
// A call the engine refuses counts as unset, so a test that answers none still loads.
async function readEnv($: EngineInterface): Promise<Env> {
  const get = (value: Promise<string | undefined>) => value.catch(() => undefined)
  return {
    HOME: await get($.env.get('HOME')),
    USER: await get($.env.get('USER')),
    CLAUDE_CONFIG_DIR: await get($.env.get('CLAUDE_CONFIG_DIR')),
    XDG_CONFIG_HOME: await get($.env.get('XDG_CONFIG_HOME')),
    XDG_DATA_HOME: await get($.env.get('XDG_DATA_HOME')),
  }
}

// Two names of one folder count once.
async function realFolders($: EngineInterface, folders: string[]): Promise<string[]> {
  const seen = new Set<string>()
  const kept: string[] = []
  for (const folder of folders) {
    const real = folders.length < 2 ? folder : ((await $.fs.stat(folder, { resolve: true }).catch(() => undefined))?.realPath ?? folder)
    if (!seen.has(real)) {
      seen.add(real)
      kept.push(folder)
    }
  }
  return kept
}

// The kit link names the plugin folder this session runs, so it is moved only when it names another one.
async function pointKit($: EngineInterface, s: Settings): Promise<string> {
  const [link, root] = await Promise.all([
    $.fs.stat(s.kit, { resolve: true }).catch(() => undefined),
    $.fs.stat(s.root, { resolve: true }).catch(() => undefined),
  ])
  if (link?.isLink && link.realPath !== undefined && link.realPath === (root?.realPath ?? s.root)) {
    return ''
  }
  const result = await $.process
    .run(['sh', '-c', 'mkdir -p "$(dirname "$2")" && ln -sfn "$1" "$2"', 'sh', s.root, s.kit], { timeoutMs: 15000 })
    .catch((reason: unknown) => ({ exitCode: -1, stdout: '', stderr: String(reason) }))
  return result.exitCode === 0 ? '' : `The kit link ${s.kit} was not made: ${(result.stderr || result.stdout).trim() || `exit ${result.exitCode}`}.`
}

// The mirror is written only when a value changed, so a session start that changes nothing writes nothing.
async function writeMirror($: EngineInterface, s: Settings, now: number): Promise<string> {
  const mirror = mirrorOf(s)
  const before = await $.fs
    .read(s.mirrorPath)
    .then(text => JSON.parse(text) as Record<string, unknown>)
    .catch(() => undefined)
  if (before) {
    delete before.written
    if (JSON.stringify(before) === JSON.stringify(mirror)) {
      return ''
    }
  }
  const body = JSON.stringify({ ...mirror, written: new Date(now).toISOString() }, null, 1) + '\n'
  return $.fs.write(s.mirrorPath, body).then(
    () => '',
    (reason: unknown) => `The settings mirror ${s.mirrorPath} was not written, so scripts read older values: ${String(reason)}`,
  )
}

// Runs at each session start: the environment, the plugin folder, then the link, the mirror and the two variables every Bash child gets.
// Nothing here throws, since a hook that throws unloads the mod; each problem comes back as a line for a toast.
// The link, the mirror and the variables need the plugin folder, which a test names only when it answers process.hookEnv.
export async function loadSettings($: EngineInterface): Promise<string[]> {
  const env = await readEnv($)
  const hookEnv = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  const root = hookEnv.CLAUDE_PLUGIN_ROOT ?? ''
  const where = settingsFrom(options, env, { root }).settingsFile
  const file = parseSettingsFile(tildeWith(env.HOME ?? '', where), await $.fs.read(where).catch(() => undefined))
  fileValues = file.values
  const first = settingsFrom(options, env, { root }, fileValues)
  const venvExists = first.venv === '' ? await $.fs.exists(`${first.reposDir}/odoo-venv`).catch(() => false) : false
  const next = settingsFrom(options, env, { root, venvExists }, fileValues)
  next.transcriptDirs = await realFolders($, next.transcriptDirs)
  current = next
  const problems = [...file.problems, ...next.dropped]
  if (root === '') {
    return problems
  }
  problems.push(await pointKit($, next))
  problems.push(await writeMirror($, next, await $.clock.now().catch(() => 0)))
  await $.env.set('TODOS_KIT', next.kit).catch(() => undefined)
  await $.env.set('TODOS_CONFIG', next.mirrorPath).catch(() => undefined)
  return problems.filter(line => line !== '')
}

// The workspace rules the system prompt carries while the guard setting is on.
export const rulesSection = (s: Settings) =>
  [
    `Workspace rules of the todos kit (the long form: ${tildeWith(s.home, s.kit)}/docs/house_rules.md):`,
    '- Never push, post, comment, open or edit a pull request, or write to odoo.com. Such steps stay drafts, and the person sends them.',
    '- Write a script that pushes or posts with the Write tool and never run it; the person runs it.',
    '- Read odoo.com only through the todos:odoo-com-tasks skill.',
    `- Scratch databases are named ${s.prefix}<task>_<purpose>; drop them with scratch-clean db, and never drop a ${s.prefix}tpl_* database.`,
    '- Delete scratch files and folders with scratch-clean dir, never with rm -rf.',
    '- A browser runs headless only (odoo-browser or the video kit), never in a window on the screen, and odoo-browser-login is for the person alone.',
  ].join('\n')
