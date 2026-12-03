// The mirror of the default settings for HOME /home/dev with no other variable, which the mod tests and tests/python/test_config.py both assert.
// Its value is plain JSON, since the test engine loads only code files and Python parses the text after the export line start.
export default {
 "version": 1,
 "plugin": "todos 0.2.0",
 "kit": "/home/dev/.local/share/todos-pane/kit",
 "login": "",
 "prefix": "todos_",
 "reposDir": "/home/dev/src",
 "worktrees": "/home/dev/src/worktrees",
 "notesDir": "/home/dev/src/notes",
 "stateDir": "/home/dev/src/notes/state",
 "project": 0,
 "mixes": [
  {
   "label": "Opus only",
   "line": "Opus only: the lead agent and every helper agent run on Opus.",
   "note": ""
  },
  {
   "label": "Opus lead, mixed helpers",
   "line": "mix: the lead on Opus, reviews on Opus, mechanical runs on Sonnet or Haiku.",
   "note": ""
  },
  {
   "label": "Sonnet only",
   "line": "Sonnet only: the lead agent and every helper agent run on Sonnet.",
   "note": ""
  }
 ],
 "transcriptDirs": [
  "/home/dev/.claude/projects"
 ],
 "ports": "8781-8789",
 "opener": "xdg-open",
 "editor": "xdg-open",
 "guard": true,
 "venv": "",
 "pythonPath": "",
 "showNewbieTasks": false,
 "estimateStore": "/home/dev/src/task_estimates.db"
}
