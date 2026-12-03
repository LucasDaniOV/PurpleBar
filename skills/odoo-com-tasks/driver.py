#!/usr/bin/env python3
"""XML-RPC driver for odoo.com project tasks. Stdlib only, no deps."""
import argparse
import datetime
import json
import os
import sys
import time
import xmlrpc.client

# The kit may be a plugin folder that sessions watch, so no bytecode is written next to its files.
sys.dont_write_bytecode = True
CONFIG_PATH = os.path.expanduser("~/.config/odoo-tasks/credentials.json")


def configured_project():
    """The odoo.com project id of the todos settings, or 0 when the kit or the setting is missing."""
    tools = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__)))), "tools")
    sys.path.insert(0, tools)
    try:
        import todos_config
        return int(todos_config.load().get("project") or 0)
    except (ImportError, ValueError):
        return 0
    finally:
        sys.path.remove(tools)


DEFAULT_PROJECT_ID = configured_project()
DEFAULT_STATE_LABEL = "approved"
DEFAULT_PRIORITY_LABELS = ["medium", "high", "urgent"]
DEFAULT_CLOSED_LABELS = ["done", "cancelled", "canceled"]
DEFAULT_MONTHS = 3

READ_ONLY_METHODS = {"read", "search_read", "search", "search_count", "fields_get"}

# odoo.com now and then refuses a call while all its database connections are taken.
# Such a call never reached the database, so sending it again is safe.
BUSY_FAULT = "The Connection Pool Is Full"
RETRY_DELAYS = (2, 5)

TASK_FIELDS = [
    "id", "name", "description", "stage_id", "state", "priority",
    "user_ids", "partner_id", "create_date", "write_date",
    "project_id", "tag_ids", "date_deadline",
]


def load_credentials(args):
    creds = {}
    if os.path.exists(CONFIG_PATH):
        with open(CONFIG_PATH) as f:
            creds = json.load(f)
    for key, env in [
        ("url", "ODOO_URL"), ("db", "ODOO_DB"),
        ("login", "ODOO_LOGIN"), ("api_key", "ODOO_API_KEY"),
    ]:
        if os.environ.get(env):
            creds[key] = os.environ[env]
    creds.setdefault("url", "https://www.odoo.com")
    missing = [k for k in ("db", "login", "api_key") if not creds.get(k)]
    if missing:
        sys.exit(
            f"Missing credentials: {', '.join(missing)}.\n"
            f"Set them in {CONFIG_PATH} (json: url/db/login/api_key) "
            f"or via ODOO_URL/ODOO_DB/ODOO_LOGIN/ODOO_API_KEY env vars."
        )
    return creds


def call(func, *args):
    """Run one XML-RPC call, and send it again after a pause while odoo.com has no free database connection."""
    for delay in RETRY_DELAYS:
        try:
            return func(*args)
        except xmlrpc.client.Fault as fault:
            if BUSY_FAULT not in fault.faultString:
                raise
        time.sleep(delay)
    return func(*args)


class Client:
    def __init__(self, creds):
        self.url = creds["url"]
        self.db = creds["db"]
        self.login = creds["login"]
        self.api_key = creds["api_key"]
        common = xmlrpc.client.ServerProxy(f"{self.url}/xmlrpc/2/common")
        self.uid = call(common.authenticate, self.db, self.login, self.api_key, {})
        if not self.uid:
            sys.exit("Authentication failed. Check db/login/api_key.")
        self.models = xmlrpc.client.ServerProxy(f"{self.url}/xmlrpc/2/object")

    def execute(self, model, method, *args, **kwargs):
        if method not in READ_ONLY_METHODS:
            sys.exit(
                f"Refusing to call {model}.{method}: not in the read-only "
                f"whitelist {sorted(READ_ONLY_METHODS)}. This driver is "
                f"get/search only by design."
            )
        return call(
            self.models.execute_kw,
            self.db, self.uid, self.api_key, model, method, list(args), kwargs,
        )

    def selection(self, model, field):
        info = self.execute(model, "fields_get", [field], attributes=["selection"])
        return info[field]["selection"]

    def values_for_labels(self, model, field, labels):
        sel = self.selection(model, field)
        wanted = [l.lower() for l in labels]
        out = []
        for value, label in sel:
            if any(w in label.lower() for w in wanted):
                out.append(value)
        return out


def cmd_whoami(client, args):
    user = client.execute("res.users", "read", [client.uid], ["name", "login", "email"])
    print(json.dumps(user, indent=2))


def cmd_fields(client, args):
    info = client.execute(
        "project.task", "fields_get", [],
        attributes=["string", "type", "selection", "relation"],
    )
    if args.filter:
        info = {k: v for k, v in info.items() if args.filter.lower() in k.lower()}
    print(json.dumps(info, indent=2))


def cmd_selection(client, args):
    sel = client.selection("project.task", args.field)
    print(json.dumps(sel, indent=2))


def cmd_get(client, args):
    fields = args.fields.split(",") if args.fields else TASK_FIELDS
    tasks = client.execute("project.task", "read", args.task_ids, fields)
    print(json.dumps(tasks, indent=2, default=str))


def build_queue_domain(client, args):
    domain = [("project_id", "=", args.project_id)]

    if not args.include_closed:
        closed_values = client.values_for_labels(
            "project.task", "state", DEFAULT_CLOSED_LABELS
        )
        if closed_values:
            domain.append(("state", "not in", closed_values))

    if args.state:
        state_values = client.values_for_labels("project.task", "state", [args.state])
        if not state_values:
            sys.exit(f"No project.task 'state' selection value matches label {args.state!r}.")
        domain.append(("state", "in", state_values))

    if args.priority:
        labels = [p.strip() for p in args.priority.split(",")]
        prio_values = client.values_for_labels("project.task", "priority", labels)
        if not prio_values:
            sys.exit(f"No project.task 'priority' selection value matches labels {labels!r}.")
        domain.append(("priority", "in", prio_values))

    if args.unassigned:
        domain.append(("user_ids", "=", False))

    if args.months:
        threshold = datetime.date.today() - datetime.timedelta(days=30 * args.months)
        domain.append(("create_date", ">=", threshold.strftime("%Y-%m-%d 00:00:00")))

    if args.exclude_tags:
        tag_names = [t.strip() for t in args.exclude_tags.split(",") if t.strip()]
        if tag_names:
            # Negating a domain traversed through a many2many (tag_ids.name) doesn't mean "no related tag matches" in Odoo.
            # It means "at least one related tag doesn't match", so a task with any other tag would still pass.
            # Resolve tag ids first and exclude by id membership on tag_ids directly, where negation works as expected.
            name_domain = []
            for i, name in enumerate(tag_names):
                if i > 0:
                    name_domain.insert(0, "|")
                name_domain.append(("name", "ilike", name))
            tag_ids = client.execute("project.tags", "search", name_domain)
            if tag_ids:
                domain.append(("tag_ids", "not in", tag_ids))

    return domain


def cmd_queue(client, args):
    domain = build_queue_domain(client, args)
    if args.show_domain:
        print(json.dumps(domain), file=sys.stderr)
    fields = args.fields.split(",") if args.fields else TASK_FIELDS
    tasks = client.execute(
        "project.task", "search_read", domain, fields,
        **({"order": args.order} if args.order else {}),
    )
    print(json.dumps(tasks, indent=2, default=str))


def cmd_search(client, args):
    domain = json.loads(args.domain)
    fields = args.fields.split(",") if args.fields else TASK_FIELDS
    tasks = client.execute("project.task", "search_read", domain, fields)
    print(json.dumps(tasks, indent=2, default=str))


LOG_FIELDS = ["date", "author_id", "body", "subject", "message_type"]


def cmd_log(client, args):
    tasks = client.execute("project.task", "read", args.task_ids, ["id", "message_ids"])
    fields = args.fields.split(",") if args.fields else LOG_FIELDS
    result = {}
    for task in tasks:
        msg_ids = task["message_ids"]
        messages = client.execute("mail.message", "read", msg_ids, fields) if msg_ids else []
        if not args.include_tracking:
            messages = [m for m in messages if m.get("message_type") != "tracking"]
        messages.sort(key=lambda m: m.get("date", ""))
        result[task["id"]] = messages
    print(json.dumps(result, indent=2, default=str))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("whoami", help="Verify auth, print current user")

    p = sub.add_parser("fields", help="Dump project.task fields_get")
    p.add_argument("--filter", help="substring filter on field name")

    p = sub.add_parser("selection", help="Dump selection values for a field")
    p.add_argument("field")

    p = sub.add_parser("get", help="Read one or more tasks by id")
    p.add_argument("task_ids", type=int, nargs="+")
    p.add_argument("--fields", help="comma-separated field list")

    p = sub.add_parser("queue", help="Search tasks matching the review-queue preset")
    p.add_argument("--project-id", type=int, default=DEFAULT_PROJECT_ID or None, required=not DEFAULT_PROJECT_ID,
                   help="odoo.com project id (default: the project of the todos settings)")
    p.add_argument("--state", default=DEFAULT_STATE_LABEL,
                    help="label substring to match project.task state selection (default: approved)")
    p.add_argument("--priority", default=",".join(DEFAULT_PRIORITY_LABELS),
                    help="comma-separated label substrings for priority (default: medium,high,urgent)")
    p.add_argument("--months", type=int, default=DEFAULT_MONTHS,
                    help="created within the last N months (default: 3, 0 disables)")
    p.add_argument("--unassigned", dest="unassigned", action="store_true", default=True,
                    help="only tasks with no assignees (default: on)")
    p.add_argument("--allow-assigned", dest="unassigned", action="store_false")
    p.add_argument("--include-closed", action="store_true",
                    help="don't exclude Done/Cancelled states")
    p.add_argument("--exclude-tags", default="newbie,newbies,noobie,noobies",
                    help="comma-separated tag-name substrings to exclude (default: newbie,newbies,noobie,noobies); "
                         "pass '' to disable")
    p.add_argument("--fields", help="comma-separated field list")
    p.add_argument("--order", help="orderby clause, e.g. 'priority desc, create_date desc'")
    p.add_argument("--show-domain", action="store_true", help="print resolved domain to stderr")

    p = sub.add_parser("search", help="Raw search_read with a JSON domain")
    p.add_argument("domain", help="JSON-encoded Odoo domain, e.g. '[[\"project_id\",\"=\",<project id>]]'")
    p.add_argument("--fields", help="comma-separated field list")

    p = sub.add_parser("log", help="Read chatter (mail.message log) for one or more tasks")
    p.add_argument("task_ids", type=int, nargs="+")
    p.add_argument("--fields", help="comma-separated mail.message field list")
    p.add_argument("--include-tracking", action="store_true",
                    help="include stage/state/assignee tracking messages (default: comments/notifications only)")

    args = parser.parse_args()
    creds = load_credentials(args)
    client = Client(creds)

    {
        "whoami": cmd_whoami,
        "fields": cmd_fields,
        "selection": cmd_selection,
        "get": cmd_get,
        "queue": cmd_queue,
        "search": cmd_search,
        "log": cmd_log,
    }[args.cmd](client, args)


if __name__ == "__main__":
    main()
