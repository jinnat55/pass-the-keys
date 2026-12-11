// Pure functions: no DOM, so they run in the browser and in node tests.

export const KINDS = [
  { id: "core", label: "Core build", hands: true, hint: "logic, algorithms, sensors, wiring" },
  { id: "interface", label: "Interface", hands: true, hint: "screens, styles, front end" },
  { id: "tests", label: "Testing", hands: true, hint: "tests, debugging, checking" },
  { id: "setup", label: "Setup", hands: true, hint: "tools, config, installs, deploys" },
  { id: "docs", label: "Docs and slides", hands: false, hint: "README, slides, posters, reports" },
  { id: "coord", label: "Organising", hands: false, hint: "notes, emails, scheduling, pitching" },
];
export const KIND = Object.fromEntries(KINDS.map((k) => [k.id, k]));

export function kindOfPath(path) {
  const p = path.toLowerCase();
  const name = p.split("/").pop();
  if (/(^|\/)(tests?|__tests__|spec)\//.test(p) || /(^test_|_test\.|\.test\.|\.spec\.)/.test(name) || /Test\.(java|kt)$/.test(path)) return "tests";
  if (/^(requirements.*\.txt|package\.json|pyproject\.toml|setup\.(py|cfg)|cargo\.toml|go\.mod|gemfile|pom\.xml|build\.gradle(\.kts)?|dockerfile|makefile|cmakelists\.txt|platformio\.ini|\.gitignore|\.env\.example|tsconfig.*\.json|manifest\.in|vite\.config\..*|webpack\.config\..*)$/.test(name) ||
      p.startsWith(".github/") || /\.(ya?ml|toml|ini|cfg|lock)$/.test(name)) return "setup";
  if (/(^|\/)(docs?|slides|presentation|report)\//.test(p) || /^(readme|license|changelog|contributing)/.test(name) ||
      /\.(md|mdx|txt|rst|pdf|pptx?|key|docx?|odt|tex)$/.test(name)) return "docs";
  if (/\.(html?|css|scss|sass|less|svg|vue|svelte|jsx|tsx|storyboard|xib|png|jpe?g|gif|fig)$/.test(name) ||
      /(^|\/)(components|views|screens|pages|styles|ui|layouts?)\//.test(p)) return "interface";
  return "core";
}

const zero = () => Object.fromEntries(KINDS.map((k) => [k.id, 0]));
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

// A commit is one piece of work. It is split over the kinds of files it touched
// (by lines changed) and shared equally with co-authors.
export function commitShares(commit, overrides = {}) {
  const weight = zero();
  for (const f of commit.files) weight[overrides[f.path] || kindOfPath(f.path)] += f.add + f.del || 1;
  const total = sum(weight);
  if (!total) return weight;
  for (const k in weight) weight[k] /= total;
  return weight;
}

export function summarise(data, { overrides = {}, offline = data.offline || [] } = {}) {
  const people = data.people.map((name, id) => ({
    id, name, work: zero(), history: zero(), total: 0, handsShare: 0, coreShare: 0,
    linesOwned: 0, linesLost: 0, linesTaken: 0,
  }));
  for (const c of data.commits) {
    const who = [c.author, ...(c.coauthors || [])];
    const shares = commitShares(c, overrides);
    for (const id of who) for (const k in shares) people[id].work[k] += shares[k] / who.length;
  }
  for (const item of offline) if (people[item.person] && item.kind) people[item.person].work[item.kind] += 1;

  const files = data.files.map((f) => {
    const owners = Object.entries(f.owners).map(([id, n]) => ({ id: Number(id), n })).sort((a, b) => b.n - a.n);
    for (const o of owners) people[o.id].linesOwned += o.n;
    // On a tie the creator keeps the key.
    const top = owners.find((o) => o.id === f.first && o.n === owners[0].n) || owners[0];
    return { ...f, kind: overrides[f.path] || kindOfPath(f.path), owner: top.id, owners };
  });

  const flows = new Map();
  for (const t of data.takeovers || []) {
    people[t.from].linesLost += t.lines;
    people[t.to].linesTaken += t.lines;
    const key = `${t.from}>${t.to}`;
    const flow = flows.get(key) || { from: t.from, to: t.to, lines: 0, paths: [] };
    flow.lines += t.lines;
    flow.paths.push({ path: t.path, lines: t.lines });
    flows.set(key, flow);
  }

  for (const p of people) {
    p.total = sum(p.work);
    const hands = KINDS.filter((k) => k.hands).reduce((a, k) => a + p.work[k.id], 0);
    p.handsShare = p.total ? hands / p.total : 0;
    p.coreShare = p.total ? p.work.core / p.total : 0;
  }
  return { people, files, flows: [...flows.values()].sort((a, b) => b.lines - a.lines) };
}

// Early half against late half of one person's commits and offline-free history.
export function drift(data, person, overrides = {}) {
  const mine = data.commits.filter((c) => c.author === person || (c.coauthors || []).includes(person))
    .sort((a, b) => a.time - b.time);
  if (mine.length < 4) return null;
  const half = Math.floor(mine.length / 2);
  const hands = (list) => list.reduce((a, c) => {
    const s = commitShares(c, overrides);
    return a + KINDS.filter((k) => k.hands).reduce((x, k) => x + s[k.id], 0);
  }, 0) / list.length;
  return { early: hands(mine.slice(0, half)), late: hands(mine.slice(-half)) };
}

export function headline(summary, me) {
  const p = summary.people[me];
  if (!p) return "";
  const lost = summary.flows.filter((f) => f.from === me);
  const pct = (x) => Math.round(x * 100);
  if (lost.length) {
    const top = lost[0];
    return `${top.lines} lines ${p.name} wrote were later removed or rewritten by ${summary.people[top.to].name}.`;
  }
  const others = summary.people.filter((o) => o.id !== me && o.total);
  const avg = others.reduce((a, o) => a + o.handsShare, 0) / (others.length || 1);
  if (p.total && avg - p.handsShare > 0.15) {
    return `${pct(p.handsShare)}% of ${p.name}'s work was hands-on building. Teammates average ${pct(avg)}%.`;
  }
  return `${pct(p.handsShare)}% of ${p.name}'s work was hands-on building, with no lines rewritten by teammates.`;
}
