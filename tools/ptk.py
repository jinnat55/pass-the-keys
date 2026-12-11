#!/usr/bin/env python3
"""Pass the Keys exporter.

Reads a local git repository and writes team.json for the Pass the Keys web app.
Standard library only. Nothing is uploaded anywhere.

    python3 ptk.py path/to/repo -o team.json

What it measures:
  * every non-merge commit (author, co-authors, files, lines)
  * for each file at HEAD: who created it and who owns its lines now (git blame)
  * "takeovers": lines one person wrote that another person later removed or
    rewrote (git blame on the parent of each commit)

Only names are written. Email addresses are used to merge identities, then dropped.
"""
import argparse
import json
import os
import re
import subprocess
import sys
from collections import Counter, defaultdict

SKIP = re.compile(
    r"(^|/)(node_modules|vendor|dist|build|target|\.next|__pycache__|\.git)/"
    r"|(^|/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock)$"
    r"|\.(min\.js|min\.css|map)$"
)
CODE = re.compile(
    r"\.(py|js|mjs|cjs|ts|jsx|tsx|java|kt|swift|c|h|cc|cpp|hpp|ino|go|rs|rb|php|cs|scala|r|jl|m|sql|sh|ipynb|html|css|scss|vue|svelte|dart)$",
    re.I,
)
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@")


def git(repo, *args):
    out = subprocess.run(
        ["git", "-c", "core.quotepath=off", "-C", repo, *args],
        capture_output=True,
    )
    if out.returncode != 0:
        raise RuntimeError(out.stderr.decode("utf-8", "replace").strip())
    return out.stdout.decode("utf-8", "replace")


class People:
    """Merge identities that share an email or an exact name."""

    def __init__(self):
        self.by_key = {}
        self.names = []

    def get(self, name, email=""):
        name = (name or "unknown").strip()
        keys = ["n:" + name.lower()]
        if email:
            keys.insert(0, "e:" + email.strip().lower())
        found = next((self.by_key[k] for k in keys if k in self.by_key), None)
        if found is None:
            found = len(self.names)
            self.names.append(name)
        for k in keys:
            self.by_key.setdefault(k, found)
        return found


def blame(repo, rev, path, people, start=None, count=None):
    """Return {person_index: number_of_lines} for a file, or a line range."""
    args = ["blame", "--line-porcelain", "-w"]
    if start is not None:
        args += ["-L", f"{start},+{count}"]
    args += [rev, "--", path]
    owners = Counter()
    name = email = ""
    for line in git(repo, *args).split("\n"):
        if line.startswith("author "):
            name = line[7:]
        elif line.startswith("author-mail "):
            email = line[12:].strip("<>")
        elif line.startswith("\t"):
            if line.strip():  # blank lines say nothing about who did the work
                owners[people.get(name, email)] += 1
    return owners


def read_commits(repo, people, limit):
    fmt = "%x01%H%x02%P%x02%aN%x02%aE%x02%at%x02%s%x02%(trailers:key=Co-authored-by,valueonly,separator=%x03)"
    args = ["log", "--no-merges", "--date-order", "--numstat", "-M", f"--format={fmt}"]
    if limit:
        args.append(f"--max-count={limit}")
    commits = []
    # Oldest first, so a person keeps the name they started with.
    for block in reversed(git(repo, *args).split("\x01")[1:]):
        head, *rows = block.split("\n")
        sha, parents, name, email, when, subject, trailers = head.split("\x02")
        author = people.get(name, email)
        coauthors = []
        for trailer in filter(None, trailers.split("\x03")):
            m = re.match(r"\s*(.*?)\s*<(.*?)>", trailer)
            if m:
                other = people.get(m.group(1), m.group(2))
                if other != author and other not in coauthors:
                    coauthors.append(other)
        files = []
        for row in rows:
            parts = row.split("\t")
            if len(parts) != 3 or parts[0] == "-":  # binary files show "-"
                continue
            path, old = rename_paths(parts[2])
            if SKIP.search(path):
                continue
            files.append({"path": path, "old": old, "add": int(parts[0]), "del": int(parts[1])})
        commits.append(
            {"sha": sha, "parent": parents.split(" ")[0] if parents else "", "author": author,
             "coauthors": coauthors, "time": int(when), "subject": subject[:140], "files": files}
        )
    return commits


def rename_paths(spec):
    """numstat writes renames as 'a => b' or 'dir/{a => b}/f'. Return (new, old)."""
    if " => " not in spec:
        return spec, spec
    brace = re.match(r"^(.*)\{(.*) => (.*)\}(.*)$", spec)
    if brace:
        pre, a, b, post = brace.groups()
        return (pre + b + post).replace("//", "/"), (pre + a + post).replace("//", "/")
    a, b = spec.split(" => ", 1)
    return b, a


def takeovers(repo, commits, people, warnings):
    """Lines written by person A that a commit by person B removed or rewrote."""
    totals = Counter()
    for c in commits:
        if not c["parent"]:
            continue
        mine = {c["author"], *c["coauthors"]}  # pair work is not a takeover
        for f in c["files"]:
            if not f["del"] or not CODE.search(f["path"]):
                continue
            paths = [f["old"]] if f["old"] == f["path"] else [f["old"], f["path"]]
            try:
                diff = git(repo, "diff", "-U0", "-w", "--ignore-blank-lines", "-M",
                           c["parent"], c["sha"], "--", *paths)
                for line in diff.split("\n"):
                    m = HUNK.match(line)
                    if not m:
                        continue
                    count = 1 if m.group(2) is None else int(m.group(2))
                    if not count:
                        continue
                    owners = blame(repo, c["parent"], f["old"], people, int(m.group(1)), count)
                    for owner, n in owners.items():
                        if owner not in mine:
                            totals[(owner, c["author"], f["path"])] += n
            except RuntimeError as err:
                warnings.append(f"{c['sha'][:7]} {f['path']}: {err}")
    return [{"from": a, "to": b, "path": p, "lines": n} for (a, b, p), n in sorted(totals.items())]


def current_files(repo, commits, people, warnings):
    tracked = set(filter(None, git(repo, "ls-files", "-z").split("\0")))
    created = {}
    for c in commits:
        for f in c["files"]:
            if f["old"] != f["path"] and f["old"] in created:
                created[f["path"]] = created.pop(f["old"])
            created.setdefault(f["path"], c["author"])
    files = []
    for path in sorted(tracked & set(created)):
        if SKIP.search(path):
            continue
        try:
            owners = blame(repo, "HEAD", path, people)
        except RuntimeError as err:
            warnings.append(f"{path}: {err}")
            continue
        if not owners:
            continue
        files.append({"path": path, "first": created[path], "lines": sum(owners.values()),
                      "owners": {str(k): v for k, v in sorted(owners.items())}})
    return files


def export(repo, limit=1500):
    repo = os.path.abspath(repo)
    git(repo, "rev-parse", "HEAD")  # fails early outside a repo or with no commits
    people, warnings = People(), []
    commits = read_commits(repo, people, limit)
    print(f"ptk: reading {len(commits)} commits; large histories take a few minutes", file=sys.stderr)
    files = current_files(repo, commits, people, warnings)
    taken = takeovers(repo, commits, people, warnings)
    for c in commits:
        c.pop("parent")
        for f in c["files"]:
            f.pop("old")
    shallow = git(repo, "rev-parse", "--is-shallow-repository").strip() == "true"
    if shallow:
        warnings.append("Shallow clone: history is incomplete. Run 'git fetch --unshallow'.")
    return {
        "format": "pass-the-keys/1",
        "source": "exporter",
        "project": os.path.basename(repo),
        "people": people.names,
        "commits": commits,
        "files": files,
        "takeovers": taken,
        "warnings": warnings[:20],
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("repo", nargs="?", default=".")
    ap.add_argument("-o", "--out", default="team.json")
    ap.add_argument("--max-commits", type=int, default=1500)
    args = ap.parse_args(argv)
    try:
        data = export(args.repo, args.max_commits)
    except (RuntimeError, FileNotFoundError) as err:
        sys.exit(f"ptk: {err}")
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"Wrote {args.out}: {len(data['people'])} people, {len(data['commits'])} commits, "
          f"{len(data['files'])} files. Open the web app and drop this file in.")
    for w in data["warnings"]:
        print("  note:", w, file=sys.stderr)


if __name__ == "__main__":
    main()
