"""Tests of hooks/agent_end.py, the SubagentStop hook that clears "agent on it" on a todo row.

Run: python3 -m unittest discover -s tests/python, from the repo root.
Each test builds a session folder with agent .meta.json files and a todo list in a temp folder.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HOOK = os.path.join(ROOT, 'hooks', 'agent_end.py')


class AgentEndTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        self.session = os.path.join(self.dir, 'projects', 'p', 's1.jsonl')
        self.agents = os.path.join(self.dir, 'projects', 'p', 's1', 'subagents')
        os.makedirs(self.agents)
        self.todos = os.path.join(self.dir, 'notes', 'todos.json')
        self.log = os.path.join(self.dir, 'notes', 'todos_subagent_stop.log')
        os.makedirs(os.path.dirname(self.todos))

    def tearDown(self):
        self.tmp.cleanup()

    def agent(self, name, description, finished=True, kind='general-purpose'):
        with open(os.path.join(self.agents, f'agent-{name}.meta.json'), 'w', encoding='utf-8') as f:
            json.dump({'description': description, 'finished': finished, 'agentType': kind}, f)

    def items(self, *items):
        with open(self.todos, 'w', encoding='utf-8') as f:
            json.dump({'items': list(items)}, f)

    def end(self, name, *args, todos=True, payload=None):
        env = {'HOME': self.dir, 'TODOS_CONFIG': os.path.join(self.dir, 'none.json'), 'TODOS_HOOK_LOG': self.log}
        if todos:
            env['TODOS_FILE'] = self.todos
        data = payload if payload is not None else json.dumps({'agent_id': name, 'transcript_path': self.session})
        result = subprocess.run([sys.executable, '-I', '-B', HOOK, *args], input=data, env=env, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        with open(self.todos, encoding='utf-8') as f:
            rows = {item['id']: item for item in json.load(f)['items']}
        with open(self.log, encoding='utf-8') as f:
            return rows, f.read().splitlines()[-1]

    def test_the_row_of_the_agent_task_is_cleared(self):
        self.agent('a1', 'do todo 9000001 yourself')
        self.items({'id': 'r1', 'tasks': ['9000001'], 'delegated': True, 'run': '/tmp/x/tasks/a1.output'}, {'id': 'r2', 'tasks': ['9000002'], 'delegated': True})
        rows, line = self.end('a1', '--via', 'plugin')
        self.assertNotIn('delegated', rows['r1'])
        self.assertNotIn('run', rows['r1'])
        self.assertTrue(rows['r2']['delegated'])
        self.assertIn('via plugin: ', line)
        self.assertIn('cleared delegated on r1', line)

    def test_each_quiet_exit_writes_a_line_too(self):
        self.agent('a1', 'look around')
        self.items({'id': 'r1', 'tasks': ['9000001'], 'delegated': True})
        rows, line = self.end('a1')
        self.assertTrue(rows['r1']['delegated'])
        self.assertIn('via settings: ', line)
        self.assertIn('no task number in it', line)

    def test_another_agent_on_the_task_keeps_the_row(self):
        self.agent('a1', 'do todo 9000001 yourself')
        self.agent('a2', 'tests of 9000001', finished=False)
        self.items({'id': 'r1', 'tasks': ['9000001'], 'delegated': True})
        rows, line = self.end('a1', '--via', 'plugin')
        self.assertTrue(rows['r1']['delegated'])
        self.assertIn('another agent still works on the same task', line)

    def test_workflow_rows_and_page_agents_stay(self):
        self.agent('a1', 'do todo 9000001 yourself')
        self.agent('a3', 'review page of 9000001', kind='todos:review')
        self.items({'id': 'r1', 'tasks': ['9000001'], 'delegated': True, 'run': '/tmp/x/tasks/wab12.output'})
        rows, line = self.end('a1')
        self.assertTrue(rows['r1']['delegated'])
        self.assertIn('no delegated row', line)
        rows, line = self.end('a3')
        self.assertIn('todos:review agent ended, skipped', line)

    def test_no_meta_and_no_list(self):
        self.items({'id': 'r1', 'tasks': ['9000001'], 'delegated': True})
        _, line = self.end('nobody')
        self.assertIn('no meta found', line)
        self.agent('a1', 'do todo 9000001 yourself')
        os.remove(self.todos)
        env = {'HOME': self.dir, 'TODOS_CONFIG': os.path.join(self.dir, 'none.json'), 'TODOS_HOOK_LOG': self.log, 'TODOS_FILE': self.todos}
        data = json.dumps({'agent_id': 'a1', 'transcript_path': self.session})
        subprocess.run([sys.executable, '-I', '-B', HOOK], input=data, env=env, text=True, check=True)
        with open(self.log, encoding='utf-8') as f:
            self.assertIn('no todo list yet', f.read().splitlines()[-1])

    def test_bad_input_is_logged_and_exits_zero(self):
        self.items()
        _, line = self.end('a1', payload='{not json')
        self.assertIn('error JSONDecodeError', line)

    def test_notes_folder_from_the_settings(self):
        notes = os.path.join(self.dir, 'elsewhere')
        os.makedirs(notes)
        config = os.path.join(self.dir, 'config.json')
        with open(config, 'w', encoding='utf-8') as f:
            json.dump({'notesDir': notes}, f)
        with open(os.path.join(notes, 'todos.json'), 'w', encoding='utf-8') as f:
            json.dump({'items': [{'id': 'r1', 'tasks': ['9000001'], 'delegated': True}]}, f)
        self.agent('a1', 'do todo 9000001 yourself')
        data = json.dumps({'agent_id': 'a1', 'transcript_path': self.session})
        subprocess.run([sys.executable, '-I', '-B', HOOK, '--via', 'plugin'], input=data, env={'HOME': self.dir, 'TODOS_CONFIG': config}, text=True, check=True)
        with open(os.path.join(notes, 'todos.json'), encoding='utf-8') as f:
            self.assertNotIn('delegated', json.load(f)['items'][0])
        with open(os.path.join(notes, 'todos_subagent_stop.log'), encoding='utf-8') as f:
            self.assertIn('via plugin: ', f.read())


if __name__ == '__main__':
    unittest.main()
