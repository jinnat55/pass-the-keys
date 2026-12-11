// Accuracy of the note classifier on phrases that are not in the example bank.
// Needs: npm i (see package.json), then: node eval/run_eval.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pipeline, env } from "@huggingface/transformers";
import { makeClassifier, keywordKind } from "../js/classify.js";

env.allowRemoteModels = false;
env.localModelPath = fileURLToPath(new URL("../vendor/model/", import.meta.url));
const run = await pipeline("feature-extraction", "minilm", { dtype: "q8" });
const classify = await makeClassifier(async (t) => (await run(t, { pooling: "mean", normalize: true })).tolist());
const tests = JSON.parse(readFileSync(new URL("./test_phrases.json", import.meta.url)));

const out = { phrases: tests.length, model: 0, keywords: 0, sure: 0, sureCorrect: 0, misses: [] };
for (const [want, text] of tests) {
  const got = await classify(text);
  if (got.kind === want) out.model++; else out.misses.push({ text, want, got: got.kind, flagged: !got.sure });
  if (got.sure) { out.sure++; if (got.kind === want) out.sureCorrect++; }
  if (keywordKind(text).kind === want) out.keywords++;
}
console.log(out);
writeFileSync(new URL("./results.json", import.meta.url), JSON.stringify(out, null, 1) + "\n");
