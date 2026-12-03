"""Lists every open odoo.com task assigned to the logged-in user, with tags and the latest chatter."""
import html
import json
import os
import re
import sys

# The kit may be a plugin folder that sessions watch, so no bytecode is written next to its files.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__)))), "skills", "odoo-com-tasks"))
import driver  # noqa: E402


class _Args:
    pass


client = driver.Client(driver.load_credentials(_Args()))
closed = client.values_for_labels("project.task", "state", driver.DEFAULT_CLOSED_LABELS)
fields = [
    "id", "name", "stage_id", "state", "priority", "tag_ids", "project_id", "user_ids",
    "create_date", "write_date", "date_last_stage_update", "date_deadline", "message_ids",
]
tasks = client.execute(
    "project.task", "search_read",
    [("user_ids", "in", [client.uid]), ("state", "not in", closed), ("active", "=", True)],
    fields, order="priority desc, write_date desc",
)
tag_ids = sorted({t for task in tasks for t in task["tag_ids"]})
tags = {t["id"]: t["name"] for t in client.execute("project.tags", "read", tag_ids, ["name"])} if tag_ids else {}
states = dict(client.selection("project.task", "state"))
prios = dict(client.selection("project.task", "priority"))


def text(body):
    body = re.sub(r"<[^>]+>", " ", body or "")
    return re.sub(r"\s+", " ", html.unescape(body)).strip()


out = []
for task in tasks:
    msg_ids = task["message_ids"][:12]
    msgs = client.execute(
        "mail.message", "read", msg_ids, ["date", "author_id", "body", "message_type"],
    ) if msg_ids else []
    msgs.sort(key=lambda m: m["date"])
    log = []
    for m in msgs:
        author = m["author_id"][1] if m["author_id"] else "?"
        body = text(m["body"])
        log.append({"date": m["date"], "author": author, "type": m["message_type"], "text": body[:400]})
    out.append({
        "id": task["id"], "name": task["name"], "project": task["project_id"][1] if task["project_id"] else None,
        "stage": task["stage_id"][1] if task["stage_id"] else None, "state": states.get(task["state"], task["state"]),
        "priority": prios.get(task["priority"], task["priority"]), "tags": [tags.get(t, str(t)) for t in task["tag_ids"]],
        "created": task["create_date"], "written": task["write_date"], "stage_since": task["date_last_stage_update"],
        "deadline": task["date_deadline"], "n_messages": len(task["message_ids"]), "log": log,
    })

json.dump(out, open(os.path.join(os.environ.get("SWEEP_OUT", "."), "tasks.json"), "w"), indent=1)
print(f"{len(out)} open tasks assigned to uid {client.uid}")
for t in out:
    print(f"\n#{t['id']} [{t['priority']}] {t['name'][:80]}")
    print(f"   {t['project']} | stage {t['stage']} (since {t['stage_since'][:10] if t['stage_since'] else '?'}) | state {t['state']} | tags {', '.join(t['tags']) or '-'} | written {t['written'][:16]}")
    for m in t["log"][-4:]:
        print(f"   {m['date'][:16]} {m['author'][:28]} [{m['type']}]: {m['text'][:230]}")
