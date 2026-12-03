"""Collects the live state of every open pull request that involves the given GitHub login in the odoo organisation.

Usage: python3 "$TODOS_KIT/tools/waiting_sweep/prs.py" [<GitHub login>]
Without a login it takes the one gh is signed in with.
"""
import json
import os
import re
import subprocess
import sys

NO_GH = "gh is not installed; c in the todos pane shows the fix."


def own_login():
    """The GitHub login gh is signed in with."""
    try:
        done = subprocess.run(["gh", "api", "user", "--jq", ".login"], capture_output=True, text=True, check=False)
    except FileNotFoundError:
        sys.exit(NO_GH)
    if done.returncode or not done.stdout.strip():
        sys.exit("gh is not signed in (gh auth login, then gh auth setup-git); or give the GitHub login as the argument.")
    return done.stdout.strip()


ME = sys.argv[1] if len(sys.argv) > 1 else own_login()
OUT = os.path.join(os.environ.get("SWEEP_OUT", "."), "prs.json")
BOTS = {"robodoo", "fw-bot", "C3POdoo", "github-actions", "odoo-bot"}

QUERY = """
query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      number title url isDraft state createdAt updatedAt baseRefName headRefName headRefOid mergeable reviewDecision body
      author{login}
      labels(first:20){nodes{name}}
      commits(last:1){nodes{commit{committedDate statusCheckRollup{state contexts(first:80){nodes{__typename ... on StatusContext{context state description targetUrl createdAt}}}}}}}
      reviews(last:50){nodes{author{login} state submittedAt body}}
      reviewThreads(first:80){nodes{isResolved isOutdated path line comments(last:2){nodes{author{login} createdAt body}}}}
      comments(last:30){nodes{author{login} createdAt body}}
      reviewRequests(first:10){nodes{requestedReviewer{__typename ... on User{login} ... on Team{name}}}}
      timelineItems(last:40,itemTypes:[HEAD_REF_FORCE_PUSHED_EVENT]){nodes{... on HeadRefForcePushedEvent{createdAt}}}
    }
  }
}"""


def gh(*args):
    try:
        res = subprocess.run(["gh", *args], capture_output=True, text=True)
    except FileNotFoundError:
        sys.exit(NO_GH)
    if res.returncode:
        print("gh failed:", " ".join(args)[:120], res.stderr[:300], file=sys.stderr)
        return None
    return res.stdout


def search(qualifier):
    out = gh("api", "-X", "GET", "search/issues", "-f", f"q=is:pr is:open org:odoo {qualifier}", "-f", "per_page=100",
             "--jq", ".items[] | [.repository_url, (.number|tostring)] | @tsv")
    found = set()
    for line in (out or "").splitlines():
        repo_url, number = line.split("\t")
        found.add(("/".join(repo_url.split("/")[-2:]), int(number)))
    return found


def clean(body, n=260):
    body = re.sub(r"<!--.*?-->", " ", body or "", flags=re.S)
    body = re.sub(r"!\[[^\]]*\]\([^)]*\)", "[img]", body)
    return re.sub(r"\s+", " ", body).strip()[:n]


sets = {
    "mine": search(f"author:{ME}"),
    "review_requested": search(f"review-requested:{ME}"),
    "assigned": search(f"assignee:{ME}"),
    "mentions": search(f"mentions:{ME} -author:{ME}"),
}
all_prs = sorted(set().union(*sets.values()))
result = []
for repo, number in all_prs:
    owner, name = repo.split("/")
    raw = gh("api", "graphql", "-f", f"query={QUERY}", "-F", f"owner={owner}", "-F", f"name={name}", "-F", f"number={number}")
    if not raw:
        continue
    pr = json.loads(raw)["data"]["repository"]["pullRequest"]
    commit = pr["commits"]["nodes"][0]["commit"]
    rollup = commit["statusCheckRollup"] or {"state": None, "contexts": {"nodes": []}}
    latest = {}
    for ctx in rollup["contexts"]["nodes"]:
        if ctx.get("context"):
            latest[ctx["context"]] = ctx
    pushes = [e["createdAt"] for e in pr["timelineItems"]["nodes"] if e]
    last_push = max([commit["committedDate"], *pushes])
    reviews = {}
    for rv in pr["reviews"]["nodes"]:
        login = (rv["author"] or {}).get("login")
        if login and login != ME and login not in BOTS and rv["state"] != "COMMENTED":
            reviews[login] = (rv["state"], rv["submittedAt"])
    open_threads = []
    for th in pr["reviewThreads"]["nodes"]:
        if th["isResolved"]:
            continue
        last = th["comments"]["nodes"][-1]
        open_threads.append({
            "path": th["path"], "line": th["line"], "outdated": th["isOutdated"],
            "last_author": (last["author"] or {}).get("login"), "last_date": last["createdAt"], "last": clean(last["body"], 300),
        })
    my_dates = [c["createdAt"] for c in pr["comments"]["nodes"] if (c["author"] or {}).get("login") == ME]
    my_dates += [rv["submittedAt"] for rv in pr["reviews"]["nodes"] if (rv["author"] or {}).get("login") == ME]
    my_last = max([last_push, *my_dates]) if pr["author"]["login"] == ME else (max(my_dates) if my_dates else "")
    humans_after = [
        {"author": c["author"]["login"], "date": c["createdAt"], "text": clean(c["body"], 320)}
        for c in pr["comments"]["nodes"]
        if c["author"] and c["author"]["login"] not in BOTS and c["author"]["login"] != ME and c["createdAt"] > my_last
    ]
    human_reviews_after = [
        {"author": rv["author"]["login"], "date": rv["submittedAt"], "state": rv["state"], "text": clean(rv["body"], 320)}
        for rv in pr["reviews"]["nodes"]
        if rv["author"] and rv["author"]["login"] not in BOTS and rv["author"]["login"] != ME and rv["submittedAt"] > my_last
    ]
    bot = [c for c in pr["comments"]["nodes"] if c["author"] and c["author"]["login"] in BOTS]
    task = re.findall(r"(?i)task[- :#]*(?:id)?[- :#]*(\d{6,8})", pr["title"] + " " + (pr["body"] or ""))
    result.append({
        "repo": repo, "number": number, "title": pr["title"], "url": pr["url"], "author": pr["author"]["login"],
        "base": pr["baseRefName"], "head": pr["headRefName"], "sha": pr["headRefOid"][:11], "draft": pr["isDraft"],
        "created": pr["createdAt"], "updated": pr["updatedAt"], "last_push": last_push, "mergeable": pr["mergeable"],
        "review_decision": pr["reviewDecision"], "labels": [lb["name"] for lb in pr["labels"]["nodes"]],
        "ci_state": rollup["state"],
        "ci_bad": sorted(f"{k}={v['state']}" for k, v in latest.items() if v["state"] in ("FAILURE", "ERROR")),
        "ci_pending": sorted(k for k, v in latest.items() if v["state"] in ("PENDING", "EXPECTED")),
        "reviews": reviews,
        "requested": [(r["requestedReviewer"] or {}).get("login") or (r["requestedReviewer"] or {}).get("name") for r in pr["reviewRequests"]["nodes"]],
        "open_threads": open_threads, "humans_after_me": humans_after, "reviews_after_me": human_reviews_after,
        "last_bot": {"author": bot[-1]["author"]["login"], "date": bot[-1]["createdAt"], "text": clean(bot[-1]["body"], 420)} if bot else None,
        "tasks": sorted(set(task)), "why": sorted(k for k, v in sets.items() if (repo, number) in v),
    })

json.dump(result, open(OUT, "w"), indent=1)
print(f"{len(result)} open PRs:", {k: len(v) for k, v in sets.items()})
for p in sorted(result, key=lambda p: (p["author"] != ME, p["updated"]), reverse=False):
    print(f"\n{p['repo']}#{p['number']} [{p['base']}] {p['title'][:78]}")
    print(f"   by {p['author']} | {','.join(p['why'])} | task {','.join(p['tasks']) or '-'} | sha {p['sha']} | last push {p['last_push'][:16]} | updated {p['updated'][:16]}{' | DRAFT' if p['draft'] else ''}")
    print(f"   CI {p['ci_state']} bad={p['ci_bad'] or '-'} pending={p['ci_pending'] or '-'} | mergeable {p['mergeable']} | decision {p['review_decision'] or '-'} | labels {p['labels'] or '-'}")
    print(f"   reviews {p['reviews'] or '-'} | requested {p['requested'] or '-'}")
    for th in p["open_threads"]:
        print(f"   THREAD {th['path']}:{th['line']}{' (outdated)' if th['outdated'] else ''} last {th['last_author']} {th['last_date'][:10]}: {th['last'][:200]}")
    for c in p["reviews_after_me"]:
        print(f"   REVIEW-AFTER-ME {c['author']} {c['date'][:16]} {c['state']}: {c['text'][:220]}")
    for c in p["humans_after_me"]:
        print(f"   COMMENT-AFTER-ME {c['author']} {c['date'][:16]}: {c['text'][:220]}")
    if p["last_bot"]:
        print(f"   BOT {p['last_bot']['author']} {p['last_bot']['date'][:16]}: {p['last_bot']['text'][:330]}")
