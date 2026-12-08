
const fs = require("node:fs");
const crypto = require("node:crypto");
const cp = require("node:child_process");
const assert = require("node:assert/strict");

const root = "research/multilingual";
const repo = `${root}/cardcorpus`;

const expectedHash =
  "45e5031d445b7813d0ccf416ce973b969793505afd3c7c6be5118348491faef3";

const expectedCommit =
  "28ee9506f4c291c3f219600c0231a0724744f6b3";

const reportPath =
  `${root}/cardcorpus-evidence/cardcorpus-evidence-v1-${expectedHash}.json`;

const bytes = fs.readFileSync(reportPath);

assert.equal(
  crypto.createHash("sha256").update(bytes).digest("hex"),
  expectedHash,
  "Evidence report fingerprint mismatch"
);

const report = JSON.parse(bytes.toString("utf8"));

const commit = cp.execFileSync(
  "git",
  ["-C", repo, "rev-parse", "HEAD"],
  { encoding: "utf8" }
).trim();

assert.equal(commit, expectedCommit);
assert.equal(report.sourceCommit, expectedCommit);

assert(
  Array.isArray(report.detailPaths),
  "Missing detailPaths array"
);

const paths = [...new Set(report.detailPaths)].sort();

assert.equal(paths.length, 301);

for (const file of paths) {
  assert(
    /^v1\/sets\/(english|japanese|zh-hans|zh-hant)\/[a-z0-9-]+\.json$/.test(file),
    `Unexpected path: ${file}`
  );
}

const patterns = paths.map(file => `/${file}`);

console.log("PASS Evidence report fingerprint");
console.log("PASS Pinned source commit");
console.log("PASS 301 unique acquisition paths");
console.log("Acquiring targeted set detail files...");

cp.execFileSync(
  "git",
  ["-C", repo, "sparse-checkout", "add", "--stdin"],
  {
    input: patterns.join("\n") + "\n",
    stdio: ["pipe", "inherit", "inherit"]
  }
);

let acquired = 0;
let totalBytes = 0;

for (const file of paths) {
  const fullPath = `${repo}/${file}`;

  assert(
    fs.existsSync(fullPath),
    `Missing detail file: ${file}`
  );

  const data = fs.readFileSync(fullPath);
  const parsed = JSON.parse(data.toString("utf8"));

  const expectedId = file
    .replace(/^v1\/sets\//, "")
    .replace(/\.json$/, "");

  assert.equal(
    parsed.id,
    expectedId,
    `Set identity mismatch: ${file}`
  );

  totalBytes += data.length;
  acquired++;
}

console.log(JSON.stringify({
  sourceCommit: commit,
  requestedFiles: paths.length,
  acquiredFiles: acquired,
  validJsonFiles: acquired,
  totalMegabytes: Number(
    (totalBytes / 1024 / 1024).toFixed(2)
  ),
  databaseWrites: 0,
  paidProviderCalls: 0
}, null, 2));

console.log("TARGETED ACQUISITION PASSED");

const samples = [
  "v1/sets/english/base-set.json",
  "v1/sets/japanese/pokemon-jungle.json"
];

for (const file of samples) {
  if (!paths.includes(file)) {
    console.log(`Sample not in acquisition list: ${file}`);
    continue;
  }

  const data = JSON.parse(
    fs.readFileSync(`${repo}/${file}`, "utf8")
  );

  console.log(JSON.stringify({
    file,
    keys: Object.keys(data),
    id: data.id,
    name: data.name,
    language: data.language,
    links: data.links ?? null
  }, null, 2));
}
