// Sort a short note about offline work into a kind of work.
// Primary: MiniLM sentence embeddings compared with example phrases, on device.
// Fallback (model unavailable): keyword rules.
import { PROTOTYPES } from "./prototypes.js";

const KEYWORDS = [
  ["tests", /\b(test(ed|ing|s)?|debug\w*|bug|crash|error|qa|trial)/i],
  ["setup", /\b(install\w*|set ?up|config\w*|deploy\w*|server|linux|repository|dependenc\w*)/i],
  ["interface", /\b(screen|ui|css|front ?end|layout|mockup|figma|button|page)/i],
  ["docs", /\b(slide\w*|poster|report|readme|document\w*|video|script|logo|write[- ]?up)/i],
  ["coord", /\b(note\w*|meet\w*|e-?mail\w*|schedul\w*|organi[sz]\w*|pitch\w*|present\w*|budget|book\w*|deadline)/i],
  ["core", /\b(code[ds]?|coding|program\w*|algorithm|wire[ds]?|wiring|solder\w*|circuit|sensor|motor|model|api|function|built|build)/i],
];

export function keywordKind(text) {
  const hit = KEYWORDS.find(([, re]) => re.test(text));
  return { kind: hit ? hit[0] : "coord", sure: false, engine: "keywords" };
}

const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

// Score each kind by the mean of its three closest examples.
export function scoreKinds(vector, bank) {
  return Object.entries(bank).map(([kind, vectors]) => {
    const top = vectors.map((v) => dot(vector, v)).sort((a, b) => b - a).slice(0, 3);
    return { kind, score: top.reduce((a, b) => a + b, 0) / top.length };
  }).sort((a, b) => b.score - a.score);
}

// embed(list of strings) must return a list of unit-length vectors.
export async function makeClassifier(embed) {
  const bank = {};
  for (const [kind, phrases] of Object.entries(PROTOTYPES)) bank[kind] = await embed(phrases);
  return async (text) => {
    const [vector] = await embed([text]);
    const ranked = scoreKinds(vector, bank);
    // A small lead or a weak match means: show it, but ask the person to check.
    const sure = ranked[0].score - ranked[1].score >= 0.04 && ranked[0].score >= 0.3;
    return { kind: ranked[0].kind, sure, engine: "model", ranked };
  };
}

let loading;

// Browser only. Everything is served from this site's own vendor folder.
export function loadModel(base = new URL("../vendor/", import.meta.url).href) {
  loading ||= (async () => {
    const { pipeline, env } = await import(`${base}transformers/transformers.min.js`);
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    // A path, not a full URL: the library treats full URLs as remote and skips them.
    env.localModelPath = `${new URL(base).pathname}model/`;
    env.useBrowserCache = false;
    env.backends.onnx.wasm.numThreads = 1;
    env.backends.onnx.wasm.wasmPaths = {
      mjs: `${base}transformers/ort-wasm-simd-threaded.asyncify.mjs`,
      wasm: `${base}transformers/ort-wasm-simd-threaded.asyncify.wasm`,
    };
    const run = await pipeline("feature-extraction", "minilm", { dtype: "q8", device: "wasm" });
    return makeClassifier(async (texts) => (await run(texts, { pooling: "mean", normalize: true })).tolist());
  })();
  loading.catch(() => { loading = undefined; });
  return loading;
}
