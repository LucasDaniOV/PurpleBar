#!/usr/bin/env python3
"""Lists the tasks the todos pane shows as "possibly to do": the project of the settings, stage RD Spec, state Approved, nobody assigned.

It writes candidates.json in the notes folder for the pane and keeps the flags the pane set on items that stay listed.
A task the owner removed stays in removedIds, so it stays hidden when it leaves the query and comes back later.
Newbie-tagged tasks stay out unless the showNewbieTasks setting is on.
Parent tasks stay out too: their work lives in their subtasks, which this list shows on their own when nobody took them.
Each item carries its estimate from the estimates store when the todos:estimate-task skill made one.
With --local it skips odoo.com and only reads the estimates again, which is what Claude runs after an estimate.
Without a project id in the settings it lists nothing and says so, with "missing": "project" in the file.
"""
import datetime
import importlib.util
import json
import os
import sqlite3
import sys
import types

# The kit may be a plugin folder that sessions watch, so no bytecode is written next to its files.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import todos_config  # noqa: E402

CONFIG = todos_config.load()
# TODOS_DIR names another notes folder, which the tests use.
OUT = os.path.join(os.environ.get("TODOS_DIR") or CONFIG["notesDir"], "candidates.json")
DRIVER = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "skills", "odoo-com-tasks", "driver.py")
STORE = CONFIG["estimateStore"]
PROJECT = int(CONFIG["project"] or 0)
STAGE = "rd spec"
NEWBIE = () if CONFIG["showNewbieTasks"] else ("newbie", "newbies", "noobie", "noobies")
NO_PROJECT = "Set your odoo.com project id in /config to list the tasks nobody took yet."
# An estimate asked longer ago than this never landed, so its mark goes and the pane can ask again.
ESTIMATE_TIMEOUT = datetime.timedelta(hours=1)


def fetch():
    """Read the matching tasks from odoo.com through the read-only odoo-com-tasks driver."""
    spec = importlib.util.spec_from_file_location("odoo_com_driver", DRIVER)
    driver = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(driver)
    try:
        creds = driver.load_credentials(types.SimpleNamespace())
    except SystemExit:
        sys.exit("No odoo.com key yet: c in the todos pane shows the fix.")
    client = driver.Client(creds)
    stages = client.execute("project.task.type", "search_read", [("project_ids", "in", [PROJECT])], fields=["name"])
    stage_ids = [s["id"] for s in stages if s["name"].strip().lower() == STAGE]
    approved = client.values_for_labels("project.task", "state", ["approved"])
    if not stage_ids or not approved:
        sys.exit("No stage named RD Spec or no Approved state on project %d." % PROJECT)
    priorities = dict(client.selection("project.task", "priority"))
    domain = [("project_id", "=", PROJECT), ("stage_id", "in", stage_ids), ("state", "in", approved), ("user_ids", "=", False)]
    rows = client.execute("project.task", "search_read", domain, fields=["name", "priority", "create_date", "tag_ids", "child_ids"])
    tag_ids = sorted({tag for row in rows for tag in row["tag_ids"]})
    tags = {t["id"]: t["name"] for t in client.execute("project.tags", "read", tag_ids, fields=["name"])} if tag_ids else {}
    items, newbie = [], 0
    for row in rows:
        if row["child_ids"]:
            continue
        names = [tags.get(tag, "") for tag in row["tag_ids"]]
        if any(word in name.lower() for name in names for word in NEWBIE):
            newbie += 1
            continue
        items.append({
            "id": str(row["id"]),
            "name": row["name"],
            "priority": priorities.get(row["priority"], row["priority"]).replace(" priority", ""),
            "rank": int(row["priority"]) if str(row["priority"]).isdigit() else 0,
            "created": (row["create_date"] or "")[:10],
            "tags": names,
        })
    return items, newbie


def estimates(ids):
    """Read the estimate columns of these tasks, or nothing when the store does not exist yet."""
    if not ids or not os.path.exists(STORE):
        return {}
    conn = sqlite3.connect("file:%s?mode=ro" % STORE, uri=True)
    try:
        cur = conn.execute(
            "SELECT task_id, difficulty, summary, analyzed_at, agent_readiness, clarity_score FROM tasks WHERE task_id IN (%s)"
            % ",".join("?" * len(ids)), [int(i) for i in ids])
        return {str(r[0]): {"difficulty": r[1], "estimate": r[2], "estimatedAt": r[3], "readiness": r[4], "clarity": r[5]} for r in cur}
    finally:
        conn.close()


def moment(text):
    """Read an ISO time from the pane or the store, and treat one without a zone as UTC."""
    try:
        value = datetime.datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        return datetime.datetime.min.replace(tzinfo=datetime.timezone.utc)
    return value if value.tzinfo else value.replace(tzinfo=datetime.timezone.utc)


def main():
    # Without a project nothing is asked, and the file says what is missing.
    local = "--local" in sys.argv[1:] or not PROJECT
    # The query runs before the file is read, so a flag the pane sets while odoo.com answers is kept.
    fetched = None if local else fetch()
    try:
        with open(OUT) as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {"items": []}
    previous = {item["id"]: item for item in old.get("items", []) if isinstance(item, dict) and "id" in item}
    # A file from before removedIds existed only has the removed flags.
    removed_ids = list(dict.fromkeys(old.get("removedIds", []) + [key for key, item in previous.items() if item.get("removed")]))
    if local:
        items, newbie = [dict(item) for item in previous.values()], old.get("newbieLeftOut", 0)
    else:
        items, newbie = fetched
    found = estimates([item["id"] for item in items])
    now = datetime.datetime.now(datetime.timezone.utc)
    for item in items:
        before = previous.get(item["id"], {})
        item.update(found.get(item["id"], {"difficulty": None, "estimate": None, "estimatedAt": None, "readiness": None, "clarity": None}))
        if item["id"] in removed_ids:
            item["removed"] = True
        # The pane marks an estimate it asked for, and the mark goes once a newer estimate is in the store.
        asked = before.get("estimating")
        if asked and not (item["estimatedAt"] and moment(item["estimatedAt"]) >= moment(asked)) and now - moment(asked) < ESTIMATE_TIMEOUT:
            item["estimating"] = asked
        else:
            item.pop("estimating", None)
    # Most urgent first, and the newest first inside one priority.
    items.sort(key=lambda item: item.get("created", ""), reverse=True)
    items.sort(key=lambda item: -item.get("rank", 0))
    data = {
        "checkedAt": old.get("checkedAt") if local else now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "checked": old.get("checked") if local else now.astimezone().strftime("%d %b %Y %H:%M"),
        "newbieLeftOut": newbie,
        "removedIds": removed_ids,
        "items": items,
    }
    if not PROJECT:
        data["missing"] = "project"
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    tmp = OUT + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, OUT)
    if not PROJECT:
        print(NO_PROJECT)
        return
    shown = [item for item in items if not item.get("removed")]
    print("%d possibly to do, %d estimated, %d newbie-tagged left out." % (
        len(shown), sum(1 for item in shown if item["estimatedAt"]), newbie))


if __name__ == "__main__":
    main()
