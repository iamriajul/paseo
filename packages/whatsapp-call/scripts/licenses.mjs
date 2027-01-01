// Prints the licence text of every crate that is compiled into the program, for the release. The
// licences ask for it. Run from the crate's directory after `cargo fetch`.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright)/i;
// Crates that carry the C library they compile, with its own licence, in a subdirectory.
const BUNDLED = { "opusic-sys": ["opus"], "libsqlite3-sys": ["sqlite3"], ring: ["third_party/fiat"] };

const metadata = JSON.parse(
  execFileSync(
    "cargo",
    [
      "metadata",
      "--format-version=1",
      "--locked",
      "--filter-platform=x86_64-unknown-linux-gnu",
    ],
    { encoding: "utf8", maxBuffer: 1 << 28 },
  ),
);
const packages = new Map(metadata.packages.map((entry) => [entry.id, entry]));
const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));

const shipped = new Set();
const queue = [metadata.resolve.root];
while (queue.length > 0) {
  const id = queue.pop();
  if (shipped.has(id)) continue;
  shipped.add(id);
  for (const dependency of nodes.get(id).deps) {
    if (dependency.dep_kinds.some(({ kind }) => kind !== "dev")) queue.push(dependency.pkg);
  }
}
shipped.delete(metadata.resolve.root);

function licenseFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => LICENSE_FILE.test(name))
    .map((name) => join(directory, name))
    .filter((path) => statSync(path).isFile());
}

function licensesOf(entry) {
  let directory = dirname(entry.manifest_path);
  const bundled = (BUNDLED[entry.name] ?? []).flatMap((name) =>
    licenseFiles(join(directory, name)),
  );
  let own = licenseFiles(directory);
  // A crate from a git repository keeps its licence at the top of the checkout.
  while (own.length === 0 && entry.source?.startsWith("git+") && directory.includes("/checkouts/")) {
    directory = dirname(directory);
    own = licenseFiles(directory);
  }
  return [...own, ...bundled].map((path) => readFileSync(path, "utf8").trim());
}

const cratesByText = new Map();
for (const id of shipped) {
  const entry = packages.get(id);
  const label = `${entry.name} ${entry.version} (${entry.license ?? "see text"})`;
  const texts = licensesOf(entry);
  const fallback = `No licence file in the package. Source: ${entry.repository ?? entry.source}`;
  for (const text of texts.length > 0 ? texts : [fallback]) {
    cratesByText.set(text, [...(cratesByText.get(text) ?? []), label]);
  }
}

console.log("paseo-whatsapp-call contains the following third-party software.\n");
for (const [text, crates] of [...cratesByText].sort(([, a], [, b]) => a[0].localeCompare(b[0]))) {
  console.log(`${"=".repeat(80)}\n${crates.sort().join("\n")}\n${"-".repeat(80)}\n${text}\n`);
}
