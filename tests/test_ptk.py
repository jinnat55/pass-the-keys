"""Exporter tests on tiny real git repositories. Run: python3 -m unittest discover -s tests"""
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
import ptk  # noqa: E402


class Repo:
    def __init__(self, path):
        self.path = path
        self.git("init", "-q", "-b", "main")
        self.git("config", "commit.gpgsign", "false")
        self.git("config", "core.hooksPath", "/dev/null")
        self.clock = 1_700_000_000

    def git(self, *args, env=None):
        subprocess.run(["git", "-C", self.path, *args], check=True, capture_output=True, env=env)

    def commit(self, who, files, message="change", email=None, rename=None):
        if rename:
            self.git("mv", *rename)
        for name, text in files.items():
            with open(os.path.join(self.path, name), "w") as fh:
                fh.write(text)
        self.clock += 60
        email = email or f"{who.lower()}@x.org"
        env = dict(os.environ, GIT_AUTHOR_NAME=who, GIT_AUTHOR_EMAIL=email,
                   GIT_COMMITTER_NAME=who, GIT_COMMITTER_EMAIL=email,
                   GIT_AUTHOR_DATE=f"{self.clock} +0000", GIT_COMMITTER_DATE=f"{self.clock} +0000")
        self.git("add", "-A", env=env)
        self.git("commit", "-q", "-m", message, env=env)


def lines(prefix, n):
    return "".join(f"{prefix}_{i} = {i}\n" for i in range(n))


class ExporterTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Repo(self.tmp.name)

    def export(self):
        data = ptk.export(self.tmp.name)
        ids = {n: i for i, n in enumerate(data["people"])}
        return data, ids

    def test_takeover_counts_exact_lines(self):
        self.repo.commit("Ana", {"a.py": lines("a", 10)})
        text = lines("a", 6) + lines("b", 4)  # last 4 of Ana's lines rewritten
        self.repo.commit("Ben", {"a.py": text})
        data, ids = self.export()
        self.assertEqual(data["takeovers"], [{"from": ids["Ana"], "to": ids["Ben"], "path": "a.py", "lines": 4}])
        f = data["files"][0]
        self.assertEqual(f["first"], ids["Ana"])
        self.assertEqual(f["owners"], {str(ids["Ana"]): 6, str(ids["Ben"]): 4})

    def test_own_edits_and_pair_work_are_not_takeovers(self):
        self.repo.commit("Ana", {"a.py": lines("a", 5)})
        self.repo.commit("Ana", {"a.py": lines("z", 5)})
        self.repo.commit("Ben", {"a.py": lines("q", 5)}, "pair\n\nCo-authored-by: Ana <ana@x.org>")
        data, ids = self.export()
        self.assertEqual(data["takeovers"], [])
        self.assertEqual(data["commits"][-1]["coauthors"], [ids["Ana"]])

    def test_documents_never_count_as_takeovers(self):
        self.repo.commit("Ana", {"notes.md": lines("a", 5)})
        self.repo.commit("Ben", {"notes.md": lines("b", 5)})
        data, _ = self.export()
        self.assertEqual(data["takeovers"], [])

    def test_whitespace_only_change_is_not_a_takeover(self):
        self.repo.commit("Ana", {"a.py": "if True:\n    x = 1\n"})
        self.repo.commit("Ben", {"a.py": "if True:\n        x = 1\n"})
        data, _ = self.export()
        self.assertEqual(data["takeovers"], [])

    def test_rename_keeps_creator(self):
        self.repo.commit("Ana", {"a.py": lines("a", 8)})
        self.repo.commit("Ben", {}, rename=("a.py", "b.py"))
        data, ids = self.export()
        self.assertEqual([f["path"] for f in data["files"]], ["b.py"])
        self.assertEqual(data["files"][0]["first"], ids["Ana"])
        self.assertEqual(data["takeovers"], [])

    def test_same_email_is_one_person_and_no_email_is_exported(self):
        self.repo.commit("Ana", {"a.py": "a = 1\n"}, email="ana@x.org")
        self.repo.commit("ana-laptop", {"b.py": "b = 1\n"}, email="ana@x.org")
        data, _ = self.export()
        self.assertEqual(data["people"], ["Ana"])
        self.assertNotIn("ana@x.org", str(data))

    def test_not_a_repo_fails_clearly(self):
        with tempfile.TemporaryDirectory() as empty, self.assertRaises(RuntimeError):
            ptk.export(empty)


if __name__ == "__main__":
    unittest.main()
