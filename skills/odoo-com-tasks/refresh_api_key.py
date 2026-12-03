#!/usr/bin/env python3
"""Checks or refreshes the odoo.com API key used by odoo-com-tasks.

Odoo makes no API key over XML-RPC, since res.users.apikeys needs a web session and a password check.
This script checks that the current key still signs in.
It also swaps in a new key you made by hand at https://www.odoo.com/my/security (New API Key).

Usage:
    refresh_api_key.py                 # checks the current key and says valid or invalid.
    refresh_api_key.py --set KEY       # checks KEY, then saves it when it works.
    refresh_api_key.py --set -         # reads the new key from stdin, so it stays out of the shell history.
    refresh_api_key.py --set - --login you@example.com [--db odoo]
                                       # for the first key, also writes the odoo.com sign-in email and database.
"""
import argparse
import datetime
import getpass
import json
import os
import shutil
import sys
import xmlrpc.client

CONFIG_PATH = os.path.expanduser("~/.config/odoo-tasks/credentials.json")


def load_credentials(login=None, db=None):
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
    if login:
        creds["login"] = login
    if db:
        creds["db"] = db
    # A first key has no file yet, so the values come from the prompt; odoo.com's database is named odoo.
    if not creds.get("login"):
        if not sys.stdin.isatty():
            sys.exit(f"Missing the odoo.com sign-in email: pass --login, or set it in {CONFIG_PATH} or ODOO_LOGIN.")
        creds["login"] = input("odoo.com sign-in email: ").strip()
    creds.setdefault("db", "odoo")
    if not creds["login"]:
        sys.exit("No login given.")
    return creds


def try_authenticate(url, db, login, api_key):
    common = xmlrpc.client.ServerProxy(f"{url}/xmlrpc/2/common")
    try:
        uid = common.authenticate(db, login, api_key, {})
    except (xmlrpc.client.Fault, OSError) as exc:
        return None, str(exc)
    return uid, None


def save_key(creds, new_key):
    creds = dict(creds)
    creds["api_key"] = new_key
    os.makedirs(os.path.dirname(CONFIG_PATH), exist_ok=True)
    if os.path.exists(CONFIG_PATH):
        stamp = datetime.datetime.now().strftime("%Y%m%d%H%M%S")
        backup_path = f"{CONFIG_PATH}.bak.{stamp}"
        shutil.copy2(CONFIG_PATH, backup_path)
        print(f"Backed up old credentials to {backup_path}")
    # The file is created readable by its owner only, so the key is never readable by others, not even for a moment.
    fd = os.open(CONFIG_PATH, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(creds, f, indent=2)
    os.chmod(CONFIG_PATH, 0o600)
    print(f"Saved new key to {CONFIG_PATH}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--set", metavar="KEY", help="new key to validate and save; '-' reads from stdin/prompt")
    parser.add_argument("--login", help="the odoo.com sign-in email, for a first key")
    parser.add_argument("--db", help="the odoo.com database (default: odoo)")
    args = parser.parse_args()

    creds = load_credentials(args.login, args.db)
    url, db, login = creds["url"], creds["db"], creds["login"]

    current_key = creds.get("api_key")
    if current_key:
        uid, err = try_authenticate(url, db, login, current_key)
        if uid:
            print(f"Current key valid. Authenticated as uid {uid} on {db}@{url}.")
        else:
            print(f"Current key invalid or expired: {err or 'authentication failed'}")
    else:
        print("No api_key currently set.")

    if not args.set:
        if not current_key or not uid:
            print(
                "\nTo get a new key: log in at https://www.odoo.com/my/security, "
                "open 'Account Security', click 'New API Key', give it a description, "
                "then run this script again with --set."
            )
        sys.exit(0 if current_key and uid else 1)

    new_key = args.set
    if new_key == "-":
        new_key = getpass.getpass("Paste new API key: ").strip()
    if not new_key:
        sys.exit("No key provided.")

    uid, err = try_authenticate(url, db, login, new_key)
    if not uid:
        sys.exit(f"New key failed to authenticate: {err or 'authentication failed'}")

    print(f"New key valid. Authenticated as uid {uid} on {db}@{url}.")
    save_key(creds, new_key)


if __name__ == "__main__":
    main()
