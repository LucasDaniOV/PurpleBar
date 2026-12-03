"""Unit tests for task_db.py. Run: python3 -m unittest discover -s tests/python, from the repo root."""
import os
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), 'skills', 'estimate-task'))
import task_db  # noqa: E402


class TaskDbTest(unittest.TestCase):
    def setUp(self):
        fd, self.db_path = tempfile.mkstemp(suffix=".db")
        os.close(fd)
        os.remove(self.db_path)
        self.conn = task_db.connect(self.db_path)

    def tearDown(self):
        self.conn.close()
        for suffix in ("", "-wal", "-shm"):
            path = self.db_path + suffix
            if os.path.exists(path):
                os.remove(path)

    def test_basic_upsert_and_get(self):
        upserted, errors = task_db.upsert_records(self.conn, [
            {"task_id": 1, "title": "t1", "pipeline_stage": "estimated", "modules": ["account"]},
        ])
        self.conn.commit()
        self.assertEqual(errors, [])
        self.assertEqual(upserted, [1])
        row = self.conn.execute("SELECT title, pipeline_stage, modules_json FROM tasks WHERE task_id=1").fetchone()
        self.assertEqual(row, ("t1", "estimated", '["account"]'))

    def test_partial_upsert_leaves_other_columns_untouched(self):
        task_db.upsert_records(self.conn, [{"task_id": 1, "title": "t1", "pipeline_stage": "estimated"}])
        self.conn.commit()
        task_db.upsert_records(self.conn, [{"task_id": 1, "target_branch": "master"}])
        self.conn.commit()
        row = self.conn.execute("SELECT title, target_branch FROM tasks WHERE task_id=1").fetchone()
        self.assertEqual(row, ("t1", "master"))

    def test_invalid_enum_rejected(self):
        upserted, errors = task_db.upsert_records(self.conn, [
            {"task_id": 1, "difficulty": "HUGE"},
        ])
        self.assertEqual(upserted, [])
        self.assertTrue(any("difficulty" in e for e in errors))

    def test_unknown_field_rejected(self):
        upserted, errors = task_db.upsert_records(self.conn, [
            {"task_id": 1, "not_a_real_field": 1},
        ])
        self.assertEqual(upserted, [])
        self.assertTrue(any("unknown field" in e for e in errors))

    def test_stage_regression_blocked(self):
        task_db.upsert_records(self.conn, [{"task_id": 1, "pipeline_stage": "implemented"}])
        self.conn.commit()
        upserted, errors = task_db.upsert_records(self.conn, [
            {"task_id": 1, "pipeline_stage": "estimated"},
        ])
        self.assertEqual(upserted, [])
        self.assertTrue(any("regression blocked" in e for e in errors))
        row = self.conn.execute("SELECT pipeline_stage FROM tasks WHERE task_id=1").fetchone()
        self.assertEqual(row[0], "implemented")

    def test_stage_regression_allowed_with_force(self):
        task_db.upsert_records(self.conn, [{"task_id": 1, "pipeline_stage": "implemented"}])
        self.conn.commit()
        upserted, errors = task_db.upsert_records(self.conn, [
            {"task_id": 1, "pipeline_stage": "estimated", "force_stage_regression": True},
        ])
        self.conn.commit()
        self.assertEqual(errors, [])
        self.assertEqual(upserted, [1])
        row = self.conn.execute("SELECT pipeline_stage FROM tasks WHERE task_id=1").fetchone()
        self.assertEqual(row[0], "estimated")

    def test_stage_forward_move_allowed(self):
        task_db.upsert_records(self.conn, [{"task_id": 1, "pipeline_stage": "estimated"}])
        self.conn.commit()
        upserted, errors = task_db.upsert_records(self.conn, [
            {"task_id": 1, "pipeline_stage": "planned"},
        ])
        self.assertEqual(errors, [])
        self.assertEqual(upserted, [1])

    def test_set_stage_cmd_blocks_regression_without_force(self):
        task_db.upsert_records(self.conn, [{"task_id": 1, "pipeline_stage": "planned"}])
        self.conn.commit()
        err = task_db._stage_regression_error(self.conn, 1, "fetched", force=False)
        self.assertIsNotNone(err)
        err = task_db._stage_regression_error(self.conn, 1, "fetched", force=True)
        self.assertIsNone(err)

    def test_change_estimate_flattening(self):
        upserted, errors = task_db.upsert_records(self.conn, [
            {"task_id": 1, "change_estimate": {"code_lines": 10, "data_lines": 0, "test_lines": 5}},
        ])
        self.conn.commit()
        self.assertEqual(errors, [])
        row = self.conn.execute("SELECT code_lines, data_lines, test_lines FROM tasks WHERE task_id=1").fetchone()
        self.assertEqual(row, (10, 0, 5))

    def test_new_outcome_columns_round_trip(self):
        upserted, errors = task_db.upsert_records(self.conn, [
            {
                "task_id": 1,
                "task_revision": "2026-08-01T00:00:00Z",
                "base_sha": "deadbeef",
                "plan_hash": "abc123",
                "duration_seconds": 3600,
                "plan_drift": "none",
                "test_failures": 1,
                "review_iterations": 2,
                "human_intervention": None,
            },
        ])
        self.conn.commit()
        self.assertEqual(errors, [])
        row = self.conn.execute(
            "SELECT task_revision, base_sha, plan_hash, duration_seconds, plan_drift, "
            "test_failures, review_iterations, human_intervention FROM tasks WHERE task_id=1"
        ).fetchone()
        self.assertEqual(row, ("2026-08-01T00:00:00Z", "deadbeef", "abc123", 3600, "none", 1, 2, None))

    def test_migrate_columns_adds_missing_column_to_existing_table(self):
        # Simulate a DB created before a column existed in COLUMN_DEFS.
        self.conn.execute("ALTER TABLE tasks RENAME TO tasks_full")
        self.conn.execute("""
            CREATE TABLE tasks (
                task_id INTEGER PRIMARY KEY,
                title TEXT
            )
        """)
        self.conn.execute("DROP TABLE tasks_full")
        self.conn.commit()
        columns_before = {row[1] for row in self.conn.execute("PRAGMA table_info(tasks)")}
        self.assertNotIn("plan_hash", columns_before)

        task_db._migrate_columns(self.conn)
        self.conn.commit()
        columns_after = {row[1] for row in self.conn.execute("PRAGMA table_info(tasks)")}
        for name, _ in task_db.COLUMN_DEFS:
            self.assertIn(name, columns_after)


if __name__ == "__main__":
    unittest.main()
