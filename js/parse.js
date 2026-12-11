// Read the two inputs people can bring: team.json from ptk.py, or a pasted git log.

export const LOG_COMMAND = "git log --no-merges --numstat --format='@%aN|%at|%s'";
const SKIP = /(^|\/)(node_modules|vendor|dist|build|target|__pycache__)\/|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Cargo\.lock)$|\.(min\.js|min\.css|map)$/;
const MAX_PEOPLE = 12;

// Larger histories (class repos, forks of open source) keep the 11 most active
// authors; everyone else shares one "Others" colour.
export function foldAuthors(d) {
  if (d.people.length <= MAX_PEOPLE) return d;
  const count = d.people.map(() => 0);
  for (const c of d.commits) for (const id of [c.author, ...(c.coauthors || [])]) count[id]++;
  const keep = count.map((n, id) => [n, id]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, MAX_PEOPLE - 1).map((x) => x[1]).sort((a, b) => a - b);
  const others = keep.length;
  const to = d.people.map((_, id) => (keep.includes(id) ? keep.indexOf(id) : others));
  const owners = (o) => Object.entries(o).reduce((a, [id, n]) => ({ ...a, [to[id]]: (a[to[id]] || 0) + n }), {});
  return {
    ...d,
    people: [...keep.map((id) => d.people[id]), "Others"],
    me: undefined,
    commits: d.commits.map((c) => ({ ...c, author: to[c.author], coauthors: [...new Set((c.coauthors || []).map((x) => to[x]))].filter((x) => x !== to[c.author]) })),
    files: d.files.map((f) => ({ ...f, first: to[f.first], owners: owners(f.owners) })),
    takeovers: (d.takeovers || []).map((t) => ({ ...t, from: to[t.from], to: to[t.to] })).filter((t) => t.from !== t.to),
    offline: (d.offline || []).map((o) => ({ ...o, person: to[o.person] })),
    warnings: [`${d.people.length} authors found: the 11 most active are shown, the rest are grouped as Others.`, ...(d.warnings || [])],
  };
}

export function parseGitLog(text) {
  const people = [];
  const id = (name) => {
    const found = people.findIndex((p) => p.toLowerCase() === name.toLowerCase());
    return found >= 0 ? found : people.push(name) - 1;
  };
  const commits = [];
  let commit = null;
  for (const raw of text.split(/\r?\n/)) {
    const head = raw.match(/^@(.*?)\|(\d+)\|(.*)$/);
    if (head) {
      commit = { sha: String(commits.length), author: id(head[1].trim() || "unknown"), coauthors: [], time: Number(head[2]), subject: head[3].slice(0, 140), files: [] };
      commits.push(commit);
      continue;
    }
    const row = raw.match(/^(\d+)\t(\d+)\t(.+)$/);
    if (row && commit) {
      const path = row[3].replace(/\{[^{}]* => ([^{}]*)\}/, "$1").replace(/^.* => /, "").replace("//", "/");
      if (!SKIP.test(path)) commit.files.push({ path, add: Number(row[1]), del: Number(row[2]) });
    }
  }
  if (!commits.length) throw new Error(`No commits found. Run this in your project folder and paste everything it prints: ${LOG_COMMAND}`);
  commits.sort((a, b) => a.time - b.time);

  // A log cannot say who owns each line today, so lines added stand in for it.
  const files = new Map();
  for (const c of commits) {
    for (const f of c.files) {
      const file = files.get(f.path) || { path: f.path, first: c.author, added: {} };
      if (f.add) file.added[c.author] = (file.added[c.author] || 0) + f.add;
      files.set(f.path, file);
    }
  }
  const list = [...files.values()]
    .map(({ path, first, added }) => ({ path, first, owners: added, lines: Object.values(added).reduce((a, b) => a + b, 0) }))
    .filter((f) => f.lines > 0)
    .sort((a, b) => a.path.localeCompare(b.path));
  return foldAuthors({ format: "pass-the-keys/1", source: "log", project: "Your team", people, commits, files: list, takeovers: [], offline: [] });
}

const isIndex = (v, n) => Number.isInteger(v) && v >= 0 && v < n;

export function parseTeamJson(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new Error("That file is not valid JSON. Drop the team.json written by ptk.py."); }
  const bad = () => new Error("This JSON is not a Pass the Keys export. Create it with: python3 ptk.py your-repo -o team.json");
  if (!d || d.format !== "pass-the-keys/1" || !Array.isArray(d.people) || !Array.isArray(d.commits) || !Array.isArray(d.files)) throw bad();
  const n = d.people.length;
  if (!n) throw bad();
  const ok = d.people.every((p) => typeof p === "string") &&
    d.commits.every((c) => isIndex(c.author, n) && (c.coauthors || []).every((x) => isIndex(x, n)) && Array.isArray(c.files)) &&
    d.files.every((f) => typeof f.path === "string" && isIndex(f.first, n) && f.owners && Object.keys(f.owners).length && Object.keys(f.owners).every((k) => isIndex(Number(k), n))) &&
    (d.takeovers || []).every((t) => isIndex(t.from, n) && isIndex(t.to, n));
  if (!ok) throw bad();
  return foldAuthors({ ...d, takeovers: d.takeovers || [], offline: (d.offline || []).filter((o) => isIndex(o.person, n)) });
}

export function parseAny(text) {
  return text.trimStart().startsWith("{") ? parseTeamJson(text) : parseGitLog(text);
}
