// Decide who drives each upcoming task so that hands-on time is shared fairly.
import { KIND, KINDS } from "./analyze.js";

// Lower is better. Terms, in order of weight:
//   1. hands-on balance: past work plus planned hours should even out
//   2. nobody is overloaded with total hours
//   3. people get what they said they want to practise
//   4. people who have had little core work get core tasks
export function cost(assign, tasks, people) {
  const n = people.length;
  const hands = people.map((p) => p.pastHands);
  const core = people.map((p) => p.pastCore);
  const load = new Array(n).fill(0);
  let wanted = 0;
  assign.forEach((who, i) => {
    const t = tasks[i];
    load[who] += t.hours;
    if (KIND[t.kind].hands) hands[who] += t.hours;
    if (t.kind === "core") core[who] += t.hours;
    if (people[who].wants.includes(t.kind)) wanted += t.hours;
  });
  const spread = (a) => {
    const mean = a.reduce((x, y) => x + y, 0) / a.length;
    return a.reduce((x, y) => x + (y - mean) ** 2, 0) / a.length;
  };
  return 3 * spread(hands) + 2 * spread(load) + 1.5 * spread(core) - 2 * wanted;
}

// Exact search when it is small enough, otherwise greedy followed by moves and swaps.
export function assignTasks(tasks, people) {
  const n = people.length;
  const m = tasks.length;
  if (!n || !m) return [];
  if (n ** m <= 300000) {
    const cur = new Array(m).fill(0);
    let best = null;
    let bestCost = Infinity;
    const walk = (i) => {
      if (i === m) {
        const c = cost(cur, tasks, people);
        if (c < bestCost - 1e-9) { bestCost = c; best = cur.slice(); }
        return;
      }
      for (let p = 0; p < n; p++) { cur[i] = p; walk(i + 1); }
    };
    walk(0);
    return best;
  }
  const assign = [];
  const order = tasks.map((_, i) => i).sort((a, b) => tasks[b].hours - tasks[a].hours);
  const done = [];
  const full = new Array(m).fill(0);
  for (const i of order) {
    done.push(i);
    let pick = 0;
    let low = Infinity;
    for (let p = 0; p < n; p++) {
      full[i] = p;
      const c = cost(done.map((j) => full[j]), done.map((j) => tasks[j]), people);
      if (c < low) { low = c; pick = p; }
    }
    full[i] = pick;
  }
  assign.push(...full);
  for (let pass = 0, changed = true; changed && pass < 50; pass++) {
    changed = false;
    for (let i = 0; i < m; i++) {
      for (let p = 0; p < n; p++) {
        const trial = assign.slice();
        trial[i] = p;
        if (cost(trial, tasks, people) < cost(assign, tasks, people) - 1e-9) { assign[i] = p; changed = true; }
      }
      for (let j = i + 1; j < m; j++) {
        const trial = assign.slice();
        [trial[i], trial[j]] = [trial[j], trial[i]];
        if (cost(trial, tasks, people) < cost(assign, tasks, people) - 1e-9) {
          [assign[i], assign[j]] = [assign[j], assign[i]];
          changed = true;
        }
      }
    }
  }
  return assign;
}

// Past pieces of work are turned into "hours" so history and plan share a scale.
export function planPeople(summary, tasks, wants = {}) {
  const planned = tasks.reduce((a, t) => a + t.hours, 0);
  const past = summary.people.reduce((a, p) => a + p.total, 0);
  const scale = past ? planned / past : 0;
  return summary.people.map((p) => ({
    id: p.id,
    name: p.name,
    wants: wants[p.id] || [],
    pastHands: scale * KINDS.filter((k) => k.hands).reduce((a, k) => a + p.work[k.id], 0),
    pastCore: scale * p.work.core,
    experience: p.work,
  }));
}

// The navigator is the most experienced other person: they advise, hands off.
export function navigatorFor(task, driver, people, used = {}) {
  const others = people.map((p, i) => i).filter((i) => i !== driver);
  if (!others.length) return null;
  return others.sort((a, b) =>
    (used[a] || 0) - (used[b] || 0) || people[b].experience[task.kind] - people[a].experience[task.kind])[0];
}

export function buildPlan(tasks, summary, wants = {}) {
  const people = planPeople(summary, tasks, wants);
  const assign = assignTasks(tasks, people);
  const used = {};
  const rows = tasks.map((t, i) => {
    const driver = assign[i];
    const navigator = KIND[t.kind].hands ? navigatorFor(t, driver, people, used) : null;
    if (navigator !== null) used[navigator] = (used[navigator] || 0) + 1;
    return { ...t, driver, navigator };
  });
  return { rows, people };
}

export function askSentence(rows, summary, me) {
  const mine = rows.filter((r) => r.driver === me && KIND[r.kind].hands).sort((a, b) => b.hours - a.hours);
  if (!mine.length) return "";
  const task = mine[0];
  const partner = task.navigator === null ? "" :
    ` ${summary.people[task.navigator].name}, can you navigate while I type?`;
  return `I want to drive ‘${task.title}’ this sprint.${partner}`;
}
