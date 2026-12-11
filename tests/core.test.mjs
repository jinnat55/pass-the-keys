// Run: node --test tests/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { KINDS, kindOfPath, commitShares, summarise, drift, headline } from "../js/analyze.js";
import { assignTasks, buildPlan, navigatorFor, cost, askSentence } from "../js/planner.js";
import { parseGitLog, parseTeamJson, parseAny, LOG_COMMAND } from "../js/parse.js";
import { keywordKind, scoreKinds } from "../js/classify.js";
import { layout } from "../js/keyboard3d.js";
import { PROTOTYPES } from "../js/prototypes.js";

const demo = parseTeamJson(readFileSync(new URL("../data/demo.json", import.meta.url), "utf8"));
const id = (n) => demo.people.indexOf(n);

test("paths map to kinds of work", () => {
  const cases = { "sensor.py": "core", "src/robot/Drive.java": "core", "web/style.css": "interface", "src/components/Card.js": "interface",
    "tests/test_pump.py": "tests", "app.test.ts": "tests", "requirements.txt": "setup", ".github/workflows/ci.yml": "setup",
    "README.md": "docs", "docs/slides.md": "docs", "latest.py": "core", "contest.py": "core" };
  for (const [path, kind] of Object.entries(cases)) assert.equal(kindOfPath(path), kind, path);
});

test("one commit is one piece of work, split by lines", () => {
  const s = commitShares({ files: [{ path: "a.py", add: 30, del: 0 }, { path: "a.md", add: 5, del: 5 }] });
  assert.equal(s.core, 0.75);
  assert.equal(s.docs, 0.25);
});

test("example team: totals match commits plus offline notes", () => {
  const offline = demo.offline.map((o) => ({ ...o, kind: "coord" }));
  const { people, flows } = summarise(demo, { offline });
  const total = people.reduce((a, p) => a + p.total, 0);
  assert.ok(Math.abs(total - (demo.commits.length + offline.length)) < 1e-9);
  assert.deepEqual(flows.map((f) => [f.from, f.to, f.lines]), [[id("Amara"), id("Dev"), 30]]);
  assert.match(headline(summarise(demo, { offline }), id("Amara")), /30 lines Amara wrote .* by Dev/);
  const d = drift(demo, id("Amara"));
  assert.ok(d.late < d.early);
});

test("a changed file kind moves the work", () => {
  const before = summarise(demo).people[id("Mei")].work;
  const after = summarise(demo, { overrides: { "docs/slides.md": "core" } }).people[id("Mei")].work;
  assert.ok(after.core > before.core && after.docs < before.docs);
});

const person = (over = {}) => ({ wants: [], pastHands: 0, pastCore: 0, experience: Object.fromEntries(KINDS.map((k) => [k.id, 0])), ...over });

test("planner gives hands-on work to the person who had less", () => {
  const assign = assignTasks([{ title: "a", kind: "core", hours: 4 }, { title: "b", kind: "docs", hours: 4 }],
    [person({ pastHands: 20, pastCore: 20 }), person()]);
  assert.deepEqual(assign, [1, 0]);
});

test("heuristic search is close to exact search on large inputs", () => {
  const people = [person({ pastHands: 9 }), person({ pastHands: 1, wants: ["core"] }), person(), person({ pastHands: 4 })];
  const kinds = ["core", "docs", "interface", "tests", "setup", "coord"];
  const tasks = Array.from({ length: 12 }, (_, i) => ({ title: `t${i}`, kind: kinds[i % 6], hours: 1 + (i % 4) }));
  const found = assignTasks(tasks, people); // 4^12 forces the heuristic
  let best = Infinity;
  const cur = new Array(12).fill(0);
  for (let n = 0; n < 4 ** 12; n += 1) {
    let x = n;
    for (let i = 0; i < 12; i++) { cur[i] = x % 4; x = Math.floor(x / 4); }
    best = Math.min(best, cost(cur, tasks, people));
  }
  assert.ok(cost(found, tasks, people) <= best + Math.abs(best) * 0.05 + 1, `${cost(found, tasks, people)} vs ${best}`);
});

test("navigator is never the driver, and a plan covers every task", () => {
  assert.equal(navigatorFor({ kind: "core" }, 0, [person()]), null);
  const { rows } = buildPlan([{ title: "x", kind: "core", hours: 2 }, { title: "y", kind: "coord", hours: 1 }], summarise(demo));
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].navigator, rows[0].driver);
  assert.equal(rows[1].navigator, null);
  assert.match(askSentence(rows, summarise(demo), rows[0].driver), /I want to drive ‘x’/);
});

test("pasted git log: parsed, renamed files followed, lockfiles skipped", () => {
  const d = parseGitLog("@Ana|200|second\n3\t1\tsrc/{old => new}/a.py\n900\t0\tpackage-lock.json\n-\t-\tlogo.png\n\n@Ben|100|first\n10\t0\tsrc/new/a.py\n");
  assert.deepEqual(d.people, ["Ana", "Ben"]);
  assert.deepEqual(d.files, [{ path: "src/new/a.py", first: 1, owners: { 0: 3, 1: 10 }, lines: 13 }]);
  assert.equal(d.takeovers.length, 0);
});

test("the documented git command produces input the parser accepts", () => {
  const args = ["log", "--no-merges", "--numstat", "--format=@%aN|%at|%s"];
  assert.equal(LOG_COMMAND.replaceAll("'", ""), `git ${args.join(" ")}`);
  let text;
  try { text = execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); }
  catch { return; } // not a git checkout (for example a zip download)
  assert.ok(parseAny(text).commits.length >= 1);
});

test("bad input is refused with a helpful message", () => {
  assert.throws(() => parseAny("hello"), /No commits found/);
  assert.throws(() => parseAny("{oops"), /not valid JSON/);
  assert.throws(() => parseAny('{"a":1}'), /not a Pass the Keys export/);
  assert.throws(() => parseTeamJson(JSON.stringify({ ...demo, commits: [{ author: 99, files: [] }] })), /not a Pass the Keys export/);
  assert.throws(() => parseTeamJson(JSON.stringify({ ...demo, files: [{ path: "a", first: 0, owners: {} }] })), /not a Pass the Keys export/);
});

test("keyword fallback and nearest-example scoring", () => {
  assert.equal(keywordKind("made the slides").kind, "docs");
  assert.equal(keywordKind("soldered the board").kind, "core");
  assert.equal(scoreKinds([1, 0], { a: [[1, 0]], b: [[0, 1]] })[0].kind, "a");
});

test("evaluation phrases are not in the example bank", () => {
  const bank = new Set(Object.values(PROTOTYPES).flat());
  const tests = JSON.parse(readFileSync(new URL("../eval/test_phrases.json", import.meta.url), "utf8"));
  assert.ok(tests.every(([, t]) => !bank.has(t)));
});

test("keyboard layout keeps every file and fills rows evenly", () => {
  for (const [count, max] of [[1, 16], [14, 16], [14, 6.5], [200, 16]]) {
    const files = Array.from({ length: count }, (_, i) => ({ path: `f${i}.py`, lines: 1 + ((i * 37) % 300), kind: "core" }));
    const { rows, width, hidden } = layout(files, max);
    assert.equal(rows.flat().filter((k) => k.file).length + hidden, count);
    for (const row of rows) assert.ok(Math.abs(row.reduce((a, k) => a + k.w, 0) - width) < 0.01);
    assert.ok(rows.flat().every((k) => k.w >= 0.59));
  }
});

test("more than 12 authors are folded into Others", () => {
  const log = Array.from({ length: 20 }, (_, i) => `@P${i}|${i}|m\n1\t0\tf${i}.py`).join("\n");
  const d = parseGitLog(log);
  assert.equal(d.people.length, 12);
  assert.equal(d.people.at(-1), "Others");
  assert.equal(d.files.length, 20);
  assert.match(d.warnings[0], /20 authors/);
  parseTeamJson(JSON.stringify(d));
});
