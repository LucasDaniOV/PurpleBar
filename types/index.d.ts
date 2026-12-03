export type Todo = {
  id: string
  rank: number
  effort: string
  tasks: string[]
  name: string
  prs: string[]
  action: string
  optional?: boolean
  isNew?: boolean
  done?: boolean
  removed?: boolean
  delegated?: boolean
  ready?: boolean
  waiting?: boolean
  details?: string
  links?: string[]
  review?: string
  decisions?: number
  // The owner brought the row back with u, so it never marks itself done again.
  kept?: boolean
  // The step of Claude's handed over last on this row, so no session starts it again.
  // by marks the hand-over that wrote it, so of two sessions that claim the row at once only one sends the prompt.
  started?: { key: string; by: string }
  // The output file of the workflow run that works on the row, empty while the run goes on.
  run?: string
  // The task carries the MVP tag on odoo.com: the row comes first and wears a bold badge.
  mvp?: boolean
}

export type TodoFile = { checked?: string; checkedAt?: string; note?: string; items: Todo[] }

// The review file an agent writes at <notesDir>/task-<id>/review.json, and the pane answers in.
// Version 2 adds only optional fields, so every version 1 file stays valid.
export type ReviewMedia = { title?: string; frames?: string; image?: string; caption?: string }

// An answer asks for more work when its option says work, or when it is another answer with text.
// The agent that did that work sets taken to its UTC time, and a new answer from the pane carries none.
export type ReviewAnswer = { option: string; text: string; at: string; taken?: string | null }

// An option without then means go.
export type ReviewOption = { id: string; label: string; effect?: string; then?: 'go' | 'work' }

export type ReviewDecision = {
  id: string
  question: string
  context?: string
  media?: ReviewMedia[]
  options?: ReviewOption[]
  recommended?: string
  answer?: ReviewAnswer | null
}

export type ReviewChat = { role: 'user' | 'claude'; text: string; at: string }

// Who marked a step done: the send script right after its send, or the owner with d.
export type ReviewDone = { at: string; by: 'script' | 'owner' }

// The practice run is the check script, which sends nothing.
// The hash covers the check script and the send script as they were then.
export type ReviewPractice = { at: string; ok: boolean; hash: string; output?: string }

// One send inside a send script, marked done on its own so a script that stopped halfway shows what went out.
export type ReviewPart = { id: string; label: string; done?: ReviewDone | null }

// An optional step never becomes the current step and never keeps a task open.
export type StepBase = { id: string; label: string; tail?: string; done?: ReviewDone | null; optional?: boolean }

// The owner runs the send script, which runs the check script first.
export type RunStep = StepBase & { kind: 'run'; send: string; check?: string; does?: string[]; practice?: ReviewPractice | null; parts?: ReviewPart[] }

// The owner sends the draft by hand and marks it sent.
// gist: what the message asks or says in one line, shown in place of the whole text until f.
// verify: for each claim of the message, where the owner can check it before sending; it is never sent.
// post: where the pane posts the draft on GitHub when the owner presses p twice; without it the owner sends it by hand.
export type SendPost = { kind: 'github-reply' | 'github-comment' | 'github-pr-body'; repo: string; pr: number; reply_to?: number }
export type SendStep = StepBase & { kind: 'send'; to: string; where: string; draft: string; gist?: string; verify?: string[]; post?: SendPost }

export type ClaudeStep = StepBase & { kind: 'claude'; why: string }

export type WaitStep = StepBase & { kind: 'wait'; when: string }

// Something only the owner does by hand that is neither a message nor a script, such as a click on runbot.
// how says what to do in plain words, and link where to do it.
export type DoStep = StepBase & { kind: 'do'; how: string; link?: string }

export type ReviewStep = RunStep | SendStep | ClaudeStep | WaitStep | DoStep

export type Review = {
  task: string
  updated: string
  summary?: string
  context?: string[]
  decisions?: ReviewDecision[]
  proof?: {
    tests?: { name: string; result: string; note?: string }[]
    media?: ReviewMedia[]
    commit?: string
    pr_body?: string
    replies?: { where: string; file: string; posted?: boolean }[]
    // Version 1 only: version 2 names the script in a run step.
    command?: string
  }
  // Version 2: what moves the task on, in order.
  next?: ReviewStep[]
  chat?: Record<string, ReviewChat[]>
  // Version 1 only: the pane no longer reads or writes it.
  verdict?: { status: 'approved' | 'changes'; note: string; at: string } | null
}

// What the pane counts in a send script, one per line that holds such a command.
export type SendCounts = { uploads: number; newPrs: number; prEdits: number; comments: number; others: number }

// What the pane reads from the two scripts of a run step: their hash as of now and the sends found in the send script.
// sends is the first line of the check script that could send, which blocks the step.
// gate is why review.py ready refuses the push, '' when it says ready, and missing when the pane did not ask it.
export type RunProof = { hash: string; counts: SendCounts | null; error: string; sends?: string; gate?: string }

// The one thing that moves a review on, as the Next step page and the row tail show it.
export type CurrentStep =
  | { kind: 'blocked'; open: number; first: string }
  | { kind: 'claude'; why: string[]; step?: ClaudeStep }
  | { kind: 'run'; step: RunStep; isRunnable: boolean; why: string; isGated?: boolean }
  | { kind: 'send'; step: SendStep }
  | { kind: 'do'; step: DoStep }
  | { kind: 'wait'; step: WaitStep }
  | { kind: 'done' }
  | { kind: 'none' }

// A row's tail and color as its review gives them, kept per todo id.
// since is when a row began to wait or did its last step, so a refresh that came later may know more than its steps.
export type RowStep = { text: string; tint: 'red' | 'yellow' | 'green' | ''; kind: CurrentStep['kind']; since?: string }

// The open review: its file, the page shown, which field is open there, and a stamp each write moves on.
export type ReviewView = { item: string; path: string; task: string; page: string; mode: string; media: number; paused: boolean; note: string; stamp: number }

export type ReviewAsk = { path: string; page: string; status: 'thinking' | 'done' | 'failed'; at: string; agentId?: string; error?: string }

export type Candidate = {
  id: string
  name: string
  priority: string
  rank?: number
  created: string
  tags: string[]
  difficulty?: string | null
  estimate?: string | null
  estimatedAt?: string | null
  readiness?: string | null
  clarity?: number | null
  removed?: boolean
  estimating?: string
}

export type CandidateFile = { checked?: string; checkedAt?: string; newbieLeftOut?: number; removedIds?: string[]; items: Candidate[] }

// One row of the connections view, as tools/connections.py writes it.
export type Connection = { name: string; status: 'ok' | 'missing' | 'failed'; details: string; fix: string }
// The last connection check: its rows, its time, whether it called the network, and why it failed when it did.
export type Connections = { rows: Connection[]; tested: string; full: boolean; error: string }

declare module 'claude-code' {
  interface PluginState {
    todos: {
      list: Shaped<TodoFile>
      cands: Shaped<CandidateFile>
      history: Shaped<string[]>
      error: string
      cursor: string
      expanded: string
      choosing: string
      picking: string
      writing: string
      refreshing: string
      candRefreshing: string
      review: Shaped<ReviewView>
      asks: Shaped<Record<string, ReviewAsk>>
      // The todo id whose "no review yet" page is shown in place of the list.
      noReview: string
      // Each open row's current step, by todo id, as the last tick read it from the review file.
      steps: Shaped<Record<string, RowStep>>
      // The ids of delegated rows for which the last tick saw no agent in this session.
      idle: Shaped<string[]>
      // The page whose whole draft is shown, keyed by review path and page.
      whole: string
      // The send step whose p was pressed once, keyed by task and step.
      armed: string
      // What the last post said, keyed by task and step.
      postNote: Shaped<{ key: string; text: string; label: string; url: string }>
      // The last answer of tools/connections.py.
      connections: Shaped<Connections>
      // Whether the connections view stands in place of the list.
      showConnections: boolean
      // Whether a connection check runs now.
      testingConnections: boolean
      // Whether tools/logo.mjs draws the picture of the header now.
      drawingLogo: boolean
    }
  }
}
