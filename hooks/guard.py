#!/usr/bin/env python3
"""PreToolUse hook: checks each Bash and Monitor call of Claude and its agents before it runs.

The person's own ! commands are no tool calls, so this hook never sees them.
It denies pushing and posting: git push, GitHub writes through gh, and running a script that pushes or posts.
A script that pushes or posts may run only with DRY=1 in front, and only when the script itself checks DRY.
It does nothing while the guard setting is off, and it stays on when the settings cannot be read.
"""
import json
import os
import re
import shlex
import sys

# The kit may be a plugin folder that sessions watch, so no bytecode is written next to its files.
sys.dont_write_bytecode = True
KIT = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.path.insert(0, os.path.join(KIT, 'tools'))
sys.path.insert(0, os.path.join(KIT, 'tools', 'review'))
import todos_config  # noqa: E402
from send_patterns import GH_WRITE, GIT_PUSH, gh_api_writes  # noqa: E402

# What a script must contain to count as pushing or posting.
WRITES = (GIT_PUSH, GH_WRITE)
DRY_GUARD = re.compile(r"\bDRY\b")
DRY_RUN = re.compile(r"(?:^|[\s;&|(\"'])DRY=1\b")
HEREDOC = re.compile(r"(?<!<)<<-?(?!<)\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")
ASSIGNMENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=")
COUNT = re.compile(r"\d+(?:\.\d+)?[smhd]?")
OPERATORS = ";&|()<>\n"
SEPARATOR = re.compile(r"[;&|()\n]")
SHELLS = {"bash", "sh", "zsh"}
# Words that run the next word as a command of its own.
WRAPPERS = {"source", ".", "exec", "timeout", "nohup", "setsid", "env", "time", "nice", "ionice", "stdbuf", "xargs", "sudo",
            "command", "builtin", "if", "while", "until", "then", "do", "else", "elif", "!", "{", "}"}
OWNER = " Pushing and posting are the person's own steps: hand over the command or script instead."
MENTION = (" This check reads the whole command text, so a command that only mentions it is blocked too."
           " To write a push script or a hand-over that names it, use the Write or Edit tool.")


def deny(reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}))
    sys.exit(0)


def strip_heredocs(text):
    """Drop heredoc bodies, since they are a program's input and not shell commands."""
    kept, ends = [], []
    for line in text.split("\n"):
        if ends:
            if line.strip() == ends[0]:
                ends.pop(0)
            continue
        kept.append(line)
        ends.extend(match.group(2) for match in HEREDOC.finditer(line))
    return "\n".join(kept)


def tokens(text):
    """Split a shell text into words and operator runs, without expanding anything."""
    try:
        lexer = shlex.shlex(text, posix=True, punctuation_chars=OPERATORS)
        lexer.whitespace = " \t\r"
        lexer.whitespace_split = True
        lexer.commenters = ""
        return list(lexer)
    except ValueError:
        # Unbalanced quotes: split on operators and spaces, keeping the quotes.
        return [part for part in re.split(r"([;&|()\n]+)|\s+", text) if part]


def simple_commands(text):
    """Yield each simple command of a shell text as its list of words."""
    current, skip = [], False
    for item in tokens(strip_heredocs(text)):
        if skip:
            skip = False
        elif item and all(char in OPERATORS for char in item):
            if SEPARATOR.search(item):
                if current:
                    yield current
                current = []
            else:
                # A redirection: the next word is its file, not an argument.
                skip = True
        else:
            current.append(item)
    if current:
        yield current


def programs(words, depth):
    """Yield the program and arguments a simple command runs, looking through wrappers and shell -c scripts."""
    for at, word in enumerate(words):
        name = os.path.basename(word)
        if ASSIGNMENT.match(word) or COUNT.fullmatch(word) or word.startswith("-") or name in WRAPPERS:
            continue
        if name == "eval":
            if depth < 3:
                yield from walk(" ".join(words[at + 1:]), depth + 1)
            return
        if name in SHELLS:
            rest = words[at + 1:]
            for index, option in enumerate(rest):
                if not option.startswith("-"):
                    break
                if not option.startswith("--") and "c" in option[1:]:
                    if depth < 3 and index + 1 < len(rest):
                        yield from walk(rest[index + 1], depth + 1)
                    return
            continue
        yield word, words[at + 1:]
        return


def walk(text, depth=0):
    """Yield the program and arguments of every command a shell text runs."""
    for words in simple_commands(text):
        yield from programs(words, depth)


def check_script(path, dry):
    """Deny running a script that pushes or posts, unless DRY=1 is set and the script checks DRY."""
    try:
        with open(path, errors="replace") as f:
            text = f.read(200000)
    except OSError:
        # A script that cannot be read is judged by its name.
        if re.search(r"push|_prs?\b|post|send", os.path.basename(path)):
            deny("Blocked: %s looks like a push script and cannot be read to check its DRY guard." % path + OWNER)
        return
    if not (any(pattern.search(text) for pattern in WRITES) or gh_api_writes(text)):
        return
    if not dry:
        deny("Blocked: %s pushes or posts; only a DRY=1 run of it is allowed." % path + OWNER)
    if not DRY_GUARD.search(text):
        deny("Blocked: %s pushes or posts and has no DRY guard, so DRY=1 would not stop it." % path + OWNER)


def main():
    if todos_config.load().get("guard") is False:
        return
    try:
        data = json.load(sys.stdin)
    except ValueError:
        return
    command = str((data.get("tool_input") or {}).get("command") or "")
    if not command:
        return
    if GIT_PUSH.search(command):
        deny("Blocked: git push." + OWNER + MENTION)
    if GH_WRITE.search(command) or gh_api_writes(command):
        deny("Blocked: a GitHub write through gh." + OWNER + MENTION)
    dry = bool(DRY_RUN.search(command))
    cwd = str(data.get("cwd") or os.getcwd())
    try:
        found = list(walk(command))
    except Exception:
        # A command this hook cannot read is judged by its text alone.
        if re.search(r"push\w*\.sh", command) and not dry:
            deny("Blocked: the command may run a push script and could not be read." + OWNER)
        return
    for program, args in found:
        if program == "cd":
            cwd = os.path.join(cwd, os.path.expanduser(args[0])) if args else os.path.expanduser("~")
        elif program.endswith(".sh"):
            check_script(os.path.join(cwd, os.path.expanduser(program)), dry)


if __name__ == "__main__":
    main()
