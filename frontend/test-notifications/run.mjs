// Runs the notification host tests (reminder re-arming, notification follow-ups).
// Each file runs in its own Node process: they install module hooks
// (node:module registerHooks, Node >= 22.15) that are process-wide.
//
//   node test-notifications/run.mjs        (TZ defaults to Asia/Karachi)
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILES = ["rearm.test.mjs", "followups.test.mjs"];
const env = { ...process.env, TZ: process.env.TZ || "Asia/Karachi" };

let passed = 0;
for (const file of FILES) {
  console.log(`\n=== ${file} (TZ=${env.TZ}) ===`);
  const r = spawnSync(process.execPath, [path.join(HERE, file)], { stdio: "inherit", env });
  if (r.status === 0) passed += 1;
  else console.log(`FAILED: ${file} (exit ${r.status ?? r.signal})`);
}
console.log(`\nNOTIFICATION_TESTS: ${passed}/${FILES.length} files passed`);
process.exitCode = passed === FILES.length ? 0 : 1;
