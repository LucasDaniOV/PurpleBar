"""What sends: the patterns review.py scans scripts with, and the ones the push guard reads commands with.

No settings and no file access, so the guard and review.py can import it safely.
"""
import re

# A line of a script sends when it holds one of these.
# The pane keeps the same list as SEND_PATTERNS in its steps.ts, and both must change together.
SEND_PATTERNS = [re.compile(pattern, flags) for pattern, flags in (
    (r'\bgit\b[^|;&]*\spush\b', 0),
    (r'\bgh\s+pr\s+(create|new)\b', 0),
    (r'\bgh\s+pr\s+(edit|merge|close|reopen|ready)\b', 0),
    (r'\bgh\s+(pr|issue)\s+(comment|review)\b', 0),
    (r'\bgh\s+issue\s+(create|new|edit|close|reopen)\b', 0),
    (r'''\bgh\s+api\b.*\s(-X|--method)[ =]?["']?(POST|PUT|PATCH|DELETE)\b''', re.IGNORECASE),
    (r'\bgh\s+api\b.*\s(-f|-F|--field|--raw-field|--input)\b', 0),
    (r'''\bcurl\b.*\s(-[a-zA-Z]*X|--request)[ =]?["']?(POST|PUT|PATCH|DELETE)\b''', re.IGNORECASE),
    (r'\bcurl\b.*\s(-[a-zA-Z]*[dFT]|--data\S*|--form\S*|--json|--upload-file)\b', 0),
    (r'odoo\.com.*\b(xmlrpc|jsonrpc|execute_kw)\b|\b(xmlrpc|jsonrpc|execute_kw)\b.*odoo\.com|\bmessage_post\b', 0),
)]
# A comment or a line that only prints never sends.
QUIET = re.compile(r'(#|echo\b|say\b|printf\b|die\b|stop\b)')
# A printing line that chains another command is read like any other line.
CHAINS = re.compile(r'(&&|\|\||;|\|)')
# A check script may not send through another script either: no nested script, no practice flag, no send helper.
CHECK_ONLY = re.compile(r'((^|[\s;&|(])(bash|sh|source|\.)\s+\S*\.sh\b|^\S+\.sh\b|\bDRY=|push_lib\.sh|^send\s)')

# The push guard reads every command Claude runs, so it uses narrower patterns than the script scan.
# A read such as gh api graphql -f query=..., a local curl -d to a test server or a grep for message_post must pass.
GIT_PUSH = re.compile(r'\bgit\b(?:\s+(?:-C\s+\S+|-c\s+\S+|--[\w-]+(?:=\S+)?))*\s+push\b')
GH_WRITE = re.compile(r'\bgh\s+(?:pr|issue)\s+(?:create|edit|comment|review|merge|close|reopen|ready|lock|unlock|delete|transfer)\b')
GH_API = re.compile(r'\bgh\s+api\b')
METHOD = re.compile(r'''(?:-X|--method)[\s=]*['"]?(POST|PATCH|PUT|DELETE)\b''', re.IGNORECASE)
GET = re.compile(r'''(?:-X|--method)[\s=]*['"]?GET\b''', re.IGNORECASE)
FIELDS = re.compile(r'\s(?:-f|-F|--field|--raw-field|--input)\b')


def gh_api_writes(text):
    """Whether a gh api call writes: a GraphQL mutation, or REST with a write method or with fields and no GET."""
    if not GH_API.search(text):
        return False
    if 'graphql' in text:
        return bool(re.search(r'\bmutation\b', text))
    return bool(METHOD.search(text)) or (bool(FIELDS.search(text)) and not GET.search(text))


def pushes_or_posts(text):
    """Whether a command or a script text pushes code or writes to GitHub."""
    return bool(GIT_PUSH.search(text) or GH_WRITE.search(text)) or gh_api_writes(text)
