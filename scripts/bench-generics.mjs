// Reproduce with: node scripts/bench-generics.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir, cpus } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { build, transform } from "esbuild";
import { createJiti } from "jiti";

const root = resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, {
  alias: { "capnp-es": join(root, "src/index.ts") },
});
const { compileAll } = await jiti.import(
  join(root, "src/compiler/compiler.ts"),
);
const directory = mkdtempSync(join(tmpdir(), "capnp-generics-bench-"));
const union = (type) => `union { value @0 :${type}; error @1 :Text; }`;
const sizes = [];
for (const count of [1, 5, 20]) {
  for (const mode of ["erased", "specialized", "concrete"]) {
    const payloads = Array.from(
      { length: count },
      (_, i) => `struct State${i} { ready @0 :Bool; }`,
    ).join("\n");
    const results =
      mode === "concrete"
        ? Array.from(
            { length: count },
            (_, i) => `struct Result${i} { ${union(`State${i}`)} }`,
          ).join("\n")
        : `struct Result(T) { ${union("T")} }`;
    const fields = Array.from({ length: count }, (_, i) => {
      let type = "Result";
      if (mode === "concrete") type = `Result${i}`;
      if (mode === "specialized") type = `Result(State${i})`;
      return `result${i} @${i} :${type};`;
    }).join("\n");
    const path = join(directory, "size.capnp");
    writeFileSync(
      path,
      `@0xd8ee94a2f825b6d2;\n${payloads}\n${results}\nstruct Uses { ${fields} }\n`,
    );
    const request = execFileSync("capnp", [
      "compile",
      "-o-",
      `--src-prefix=${directory}`,
      path,
    ]);
    const { files } = await compileAll(request, { ts: true });
    const source = files.get("size.ts");
    const { code: js } = await transform(source, {
      loader: "ts",
      format: "esm",
      target: "es2022",
    });
    const { code: minified } = await transform(source, {
      loader: "ts",
      format: "esm",
      target: "es2022",
      minify: true,
    });
    sizes.push({
      count,
      mode,
      ts: Buffer.byteLength(source),
      js: Buffer.byteLength(js),
      minified: Buffer.byteLength(minified),
      gzip: gzipSync(minified).length,
    });
  }
}

// Bundle once; the timed loops execute ordinary JavaScript, not a TS loader.
const bundle = join(directory, "runtime.mjs");
await build({
  stdin: {
    contents:
      'export * from "./test/fixtures/generic-use.ts"; export { Result } from "./test/fixtures/generic-result.ts"; export { Message } from "./src/index.ts";',
    resolveDir: root,
    loader: "ts",
  },
  alias: { "capnp-es": join(root, "src/index.ts") },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: bundle,
});
const { ConcreteResult, Installer$Client } = await import(
  pathToFileURL(bundle).href
);
const Specialized = Installer$Client.methods[1].ResultsClass;
const tasks = [
  ...["read", "write", "allocate"].flatMap((action) =>
    ["concrete", "specialized", "control"].map((variant) => ({
      action,
      variant,
    })),
  ),
  { action: "manual", variant: "erased" },
];
const processRuns = [];
// Seeded Fisher-Yates shuffle balances order without sharing VM/JIT/GC state.
let seed = 0x51a7;
function random() {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 2 ** 32;
}
for (let round = 0; round < 3; round++) {
  const order = [...tasks];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  for (const { action, variant } of order) {
    const result = execFileSync(
      process.execPath,
      [
        join(root, "scripts/bench-generics-worker.mjs"),
        bundle,
        action,
        variant,
      ],
      { encoding: "utf8" },
    );
    processRuns.push({ round, ...JSON.parse(result) });
  }
}
const runtime = tasks.map(({ action, variant }) => {
  const medians = processRuns
    .filter((run) => run.action === action && run.variant === variant)
    .map((run) => run.medianNs)
    .sort((a, b) => a - b);
  return {
    action,
    variant,
    medianNs: medians[1],
    minProcessMedianNs: medians[0],
    maxProcessMedianNs: medians[2],
  };
});
const methodsEqual = ["value", "_initValue"].every((name) => {
  const left = Object.getOwnPropertyDescriptor(ConcreteResult.prototype, name);
  const right = Object.getOwnPropertyDescriptor(Specialized.prototype, name);
  return ["get", "set", "value"].every(
    (key) => String(left[key]) === String(right[key]),
  );
});
const output = {
  methodology:
    "Three fresh processes per case, shuffled order; 15 samples after five warmups per process. Control uses the same concrete constructor and worker code.",
  methodsEqual,
  node: process.version,
  cpu: cpus()[0].model,
  sizes,
  runtime,
  processRuns,
};
console.log(JSON.stringify(output, null, 2));
