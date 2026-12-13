import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { build, transformSync } from "esbuild";
import { rollup } from "rollup";
import { expect, test } from "vitest";
import { compileAll } from "capnp-es/compiler";

function request(...names: string[]) {
  return execFileSync("capnpc", [
    "-o-",
    ...names.map((name) => `test/fixtures/${name}.capnp`),
  ]);
}

test("selection validates roots and retains full generation by default", async () => {
  const input = request("simple-interface", "import-interface");
  const full = await compileAll(input, { ts: true });
  expect(full.files.get("test/fixtures/simple-interface.ts")).toContain(
    "$.utils.",
  );
  for (const roots of [
    [],
    ["bad"],
    ["test/fixtures/simple-interface.ts#Missing"],
  ]) {
    await expect(compileAll(input, { ts: true, roots })).rejects.toThrow(
      /root|Export/,
    );
  }
  const { files } = await compileAll(input, {
    ts: true,
    browser: true,
    roots: ["test/fixtures/import-interface.ts#ReturnCapability$Client"],
  });
  expect(files.get("test/fixtures/import-interface.ts")).toContain(
    "class ReturnCapability$Server ",
  );
  expect(files.get("test/fixtures/simple-interface.ts")).toContain(
    "class SimpleInterface$Server ",
  );
  expect(files.get("test/fixtures/simple-interface.ts")).toContain(
    "capnp-es/utils",
  );
  expect(files.get("test/fixtures/simple-interface.ts")).toContain(
    "$.Registry.register(SimpleInterface$Client.interfaceId",
  );
});

test("browser output retains generic aliases, ownership, callbacks and inherited pipelines", async () => {
  const { files } = await compileAll(
    request(
      "generic-dependency",
      "generic-result",
      "generic-use",
      "sandstorm-powerbox-flow",
      "simple-interface",
    ),
    {
      ts: true,
      js: true,
      dts: true,
      browser: true,
      tsconfig: { baseUrl: process.cwd() },
      roots: [
        "test/fixtures/generic-use.ts#Uses",
        "test/fixtures/sandstorm-powerbox-flow.ts#SessionContext",
      ],
    },
  );
  expect(files.size).toBe(12);
  expect(files.get("test/fixtures/generic-use.d.ts")).toContain(
    "get value(): InstallationState;",
  );
  expect(files.get("test/fixtures/generic-use.ts")).not.toContain(
    "class Installer",
  );
  const rpc = files.get("test/fixtures/sandstorm-powerbox-flow.ts");
  expect(rpc).toContain('from "./capnp-runtime-shim.js"');
  expect(rpc).not.toContain("capnp-es/utils");
  expect(rpc).not.toContain("class AppHooks");

  // Bundle the in-memory output and the transport together so the test uses
  // only registrations from this generation, independent of other fixtures.
  const bundle = await build({
    stdin: {
      contents: `
      export { TestRPC } from "./test/integration/rpc.utils";
      export { Message } from "capnp-es";
      export { Uses } from "./test/fixtures/generic-use.ts";
      export { SessionContext, Node } from "./test/fixtures/sandstorm-powerbox-flow.ts";
    `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    external: ["node:worker_threads"],
    minify: true,
    plugins: [
      {
        name: "generated",
        setup(b) {
          b.onLoad({ filter: /fixtures\/.*\.ts$/ }, ({ path }) => {
            const name = relative(process.cwd(), path);
            if (name.endsWith("capnp-runtime-shim.ts")) return;
            const contents = files.get(name);
            if (!contents) throw new Error(`Missing selected file ${name}`);
            return { contents, loader: "ts" };
          });
        },
      },
    ],
  });
  const url =
    "data:text/javascript;base64," +
    Buffer.from(bundle.outputFiles[0].contents).toString("base64");
  const {
    TestRPC,
    Message,
    Uses,
    SessionContext,
    Node,
  }: typeof import("../integration/rpc.utils") &
    typeof import("capnp-es") &
    Pick<typeof import("../fixtures/generic-use"), "Uses"> &
    Pick<
      typeof import("../fixtures/sandstorm-powerbox-flow"),
      "Node" | "SessionContext"
    > = await import(/* @vite-ignore */ url);
  const message = new Message();
  const uses = message.initRoot(Uses);
  uses._initResults(1).get(0)._initValue().ready = true;
  uses._initEnvelope()._initStamp().version = 42;
  uses._initChain()._initNext()._initValue().ready = true;
  const read = new Message(message.toArrayBuffer(), {
    packed: false,
    readonly: false,
  }).getRoot(Uses);
  expect(read.envelope.stamp.version).toBe(42);
  expect(read.chain.next.value.ready).toBe(true);
  const result = read.results.get(0);
  const value = result._disownValue();
  result.error = "failed";
  result._adoptValue(value);
  expect(result.value.ready).toBe(true);
  expect(Uses._capnp.typeIdHex).toBe(Uses._capnp.typeId.toString(16));
  expect(Uses._capnp.id).toBe(Uses._capnp.typeIdHex);
  expect(Uses._capnp.fields.map((f) => f.name)).toContain("results");

  const transport = new TestRPC();
  const client = transport.connect();
  const server = await transport.accept();
  try {
    let callback = false;
    const target = new Node.Server({
      async stat(_, r) {
        r.isDir = true;
      },
      async save(_, r) {
        r._initObjectId(1).set(0, 42);
      },
    });
    server.initMain(SessionContext, {
      async fulfillRequest(p) {
        callback = (await p.cap.stat().promise()).isDir;
      },
      async claimRequest(_, r) {
        r.cap = target.client();
      },
    });
    const context = client.bootstrap(SessionContext);
    await context
      .fulfillRequest((p) => {
        p.cap = target.client();
      })
      .promise();
    expect(callback).toBe(true);
    const saved = await context.claimRequest().getCap().save().promise();
    expect(saved.objectId.get(0)).toBe(42);
  } finally {
    server.shutdown();
    transport.close();
  }
}, 20000);

test("Rollup drops unrelated declarations and preserves inherited dispatch without roots", async () => {
  const { files } = await compileAll(request("test"), {
    ts: true,
    browser: true,
  });
  const source = files.get("test/fixtures/test.ts")!;
  const schema = transformSync(source, {
    loader: "ts",
    target: "es2022",
    format: "esm",
  }).code;
  const bundle = await rollup({
    input: "entry",
    external: ["capnp-es", "capnp-es/utils"],
    plugins: [
      {
        name: "generated",
        resolveId(id) {
          return id;
        },
        load(id) {
          return id === "entry"
            ? 'export {TestExtends2,TestAllTypes} from "schema";'
            : schema;
        },
      },
    ],
  });
  const {
    output: [chunk],
  } = await bundle.generate({ format: "es" });
  await bundle.close();
  const { renderedExports, removedExports } = chunk.modules.schema;
  expect(renderedExports).toContain("TestInterface$Client");
  expect(removedExports).toEqual(
    expect.arrayContaining([
      "TestMoreStuff$Client",
      "TestDefaults",
      "TestLists",
      "TestPipeline",
    ]),
  );

  const runtime = await build({
    stdin: {
      contents:
        chunk.code +
        `
      export { TestRPC } from "./test/integration/rpc.utils";
      export { Registry, Message } from "capnp-es";
    `,
      resolveDir: process.cwd(),
    },
    platform: "browser",
    format: "esm",
    bundle: true,
    write: false,
    minify: true,
    external: ["node:worker_threads"],
  });
  const url =
    "data:text/javascript;base64," +
    Buffer.from(runtime.outputFiles[0].contents).toString("base64");
  const {
    TestRPC,
    Registry,
    Message,
    TestExtends2,
    TestAllTypes,
  }: typeof import("../integration/rpc.utils") &
    typeof import("capnp-es") &
    Pick<typeof import("../fixtures/test"), "TestExtends2" | "TestAllTypes"> =
    await import(/* @vite-ignore */ url);
  expect(Registry.interfaces.size).toBe(0);
  const list = TestAllTypes._StructList;
  const root = new Message().initRoot(TestAllTypes);
  root._initStructList(1).get(0).int32Field = 17;
  expect(root.structList.get(0).int32Field).toBe(17);
  expect(TestAllTypes._StructList).toBe(list);

  const transport = new TestRPC();
  const client = transport.connect();
  const server = await transport.accept();
  try {
    server.initMain(TestExtends2, {
      async foo(p, r) {
        r.x = String(p.i);
      },
      async bar() {},
      async baz() {},
      async qux() {},
      async corge() {},
      async grault() {},
    });
    expect(Registry.interfaces.size).toBe(3);
    Registry.interfaces.clear();
    const remote = client.bootstrap(TestExtends2);
    expect(Registry.interfaces.size).toBe(3);
    const result = await remote
      .foo((p) => {
        p.i = 42;
      })
      .promise();
    expect(result.x).toBe("42");
  } finally {
    server.shutdown();
    transport.close();
  }
});

test("lazy interface references are type-only across schemas", async () => {
  const input = request("simple-interface", "import-interface");
  const lazyInterfaces = ["test/fixtures/simple-interface.ts#SimpleInterface"];
  await expect(compileAll(input, { lazyInterfaces })).rejects.toThrow(
    /requires --browser/,
  );
  await expect(
    compileAll(input, { browser: true, lazyInterfaces: ["bad"] }),
  ).rejects.toThrow(/Unknown lazy interface/);
  const { files } = await compileAll(input, {
    browser: true,
    lazyInterfaces,
    ts: true,
    js: true,
    dts: true,
  });
  const path = "test/fixtures/import-interface";
  expect(files.get(path + ".ts")).toContain(
    "import type { SimpleInterface, SimpleInterface$Client }",
  );
  expect(files.get(path + ".js")).not.toContain("simple-interface.js");
  const signature =
    "getCapability(type: typeof SimpleInterface): SimpleInterface$Client";
  // The result struct and pipeline both expose the same typed getter.
  expect(files.get(path + ".d.ts")!.split(signature)).toHaveLength(3);
}, 20000);

test("split output avoids separately generated schemas and shares common dependencies", async () => {
  const path = "test/fixtures/lazy/";
  const options = {
    browser: true,
    ts: true,
    lazyInterfaces: ["First", "Second", "Factory_Nested"].map(
      (name) => path + "api.ts#" + name,
    ),
  };
  const { files } = await compileAll(request("lazy/api"), options);
  const dir = path + "__capnp_lazy__/api/";
  expect(files.has(path + "api.shared.ts")).toBe(false);
  expect(files.get(dir + "shared.ts")).toContain('from "../../api.shared.js"');
  expect(files.get(dir + "shared.ts")).toContain("export class Payload ");
  for (const name of ["First", "Second"]) {
    const fragment = files.get(dir + "interface-" + name + ".ts");
    expect(fragment).toContain('import { Payload } from "./shared.js"');
    expect(fragment).not.toContain("class Payload ");
  }
  const remapped = await compileAll(request("lazy/api", "lazy/api.shared"), {
    ...options,
    js: true,
    dts: true,
    roots: [path + "api.ts#Factory", path + "api.ts#Selection"],
    moduleSpecifier(m) {
      return m.kind === "schema"
        ? "schema:/" + m.toPath.replace(/\.ts$/, ".js")
        : "runtime:/" + m.fromPath + "/" + m.originalSpecifier;
    },
  });
  const output = remapped.files;
  expect(output.get(path + "api.shared.js")).toContain("class Options ");
  expect(output.get(path + "api.js")).toContain(
    '"schema:/' + dir + 'interface-First.js"',
  );
  expect(output.get(dir + "interface-First.js")).toContain(
    '"schema:/' + dir + 'shared.js"',
  );
  expect(output.get(dir + "shared.ts")).toContain(
    '"schema:/' + dir + 'interface-Second.js"',
  );
  expect(output.get(dir + "shared.ts")).toContain(
    '"schema:/' + path + 'api.shared.js"',
  );
  expect(output.get(dir + "shared.ts")).toContain(
    '"runtime:/' + dir + 'shared.ts/capnp-es"',
  );
  expect(output.get(dir + "shared.d.ts")).toContain(
    "getService(type: typeof Factory_Nested)",
  );
  expect(output.get(dir + "shared.d.ts")).toContain(
    "$getService(type: typeof First): First$Client",
  );
  expect(output.get(dir + "shared.d.ts")).toContain("get getService(): string");
  expect(output.get(dir + "shared.js")).toMatch(
    /\$getService\(type\) \{[^}]*testWhich\("service"/,
  );
  const ids = ["First", "Second"].map(
    (name) =>
      output
        .get(dir + "interface-" + name + ".d.ts")!
        .match(/readonly interfaceId = (\d+n)/)?.[1],
  );
  expect(ids.every(Boolean)).toBe(true);
  expect(ids[0]).not.toEqual(ids[1]);
}, 20000);

test("a lazy interface in the same schema can be loaded by a route and pipelined", async () => {
  const { files } = await compileAll(request("hash-factory"), {
    browser: true,
    js: true,
    dts: true,
    lazyInterfaces: ["test/fixtures/hash-factory.ts#Hash"],
  });
  const dir = await mkdtemp(join(tmpdir(), "capnp-lazy-"));
  try {
    // Both chunks import the same runtime, just as they would in a browser.
    await build({
      stdin: {
        contents: `
        export { TestRPC } from "./test/integration/rpc.utils";
        export * from "capnp-es";
        export * from "capnp-es/utils";
      `,
        resolveDir: process.cwd(),
      },
      bundle: true,
      format: "esm",
      platform: "browser",
      external: ["node:worker_threads"],
      outfile: join(dir, "runtime.mjs"),
    });
    const bundle = await rollup({
      input: "entry",
      external: ["capnp-es", "capnp-es/utils"],
      plugins: [
        {
          name: "generated",
          resolveId(id, from) {
            if (id.startsWith(".") && from) return join(dirname(from), id);
            return id;
          },
          load(id) {
            if (id === "entry")
              return 'export {TestRPC, Registry, Message} from "capnp-es"; export {HashFactory, HashFactory_NewSha1$Results} from "./hash-factory.js"; export const load = () => import("route");';
            if (id === "route")
              return 'export {Hash} from "./hash-factory.js";';
            return files.get("test/fixtures/" + id);
          },
        },
      ],
    });
    const { output } = await bundle.write({
      dir,
      format: "es",
      entryFileNames: "entry.mjs",
      chunkFileNames: "[name].mjs",
      paths: () => "./runtime.mjs",
    });
    await bundle.close();
    for (const chunk of output) {
      if (chunk.type === "chunk" && !chunk.isDynamicEntry)
        expect(chunk.code).not.toContain("Hash_Write");
    }
    expect(
      output.some(
        (c) =>
          c.type === "chunk" &&
          c.isDynamicEntry &&
          c.code.includes("Hash_Write"),
      ),
    ).toBe(true);
    const url = pathToFileURL(join(dir, "entry.mjs")).href;
    const {
      TestRPC,
      Message,
      Registry,
      HashFactory,
      HashFactory_NewSha1$Results,
      load,
    } = await import(/* @vite-ignore */ url);
    const result = new Message().initRoot(HashFactory_NewSha1$Results);
    expect(result.hashOrNull).toBeNull();
    expect(() => result.hash).toThrow(/ensureRegistered/);
    const transport = new TestRPC();
    const client = transport.connect();
    const server = await transport.accept();
    try {
      const { Hash } = await load();
      const target = new Hash.Server({
        write() {},
        sum() {
          return { hash: new Uint8Array([42]) };
        },
      });
      server.initMain(HashFactory, {
        newSha1() {
          return { hash: target.client() };
        },
      });
      Registry.interfaces.delete(Hash.Client.interfaceId);
      const dispatch = { methods: Hash.Client.methods };
      Registry.register(Hash.Client.interfaceId, dispatch);
      const pending = client.bootstrap(HashFactory).newSha1();
      expect(() => pending.getHash(HashFactory)).toThrow(/Expected Hash/);
      expect(() => pending.getHash()).toThrow(/Expected Hash/);
      const pipelined = pending.getHash(Hash);
      expect(Registry.lookup(Hash.Client.interfaceId)).toBe(dispatch);
      expect((await pipelined.sum()).hash.get(0)).toBe(42);
      const resolved = await pending;
      // Simulate a route reading a result before any client was registered.
      Registry.interfaces.delete(Hash.Client.interfaceId);
      expect(() => resolved.getHash(HashFactory)).toThrow(/Expected Hash/);
      expect(() => resolved.getHash()).toThrow(/Expected Hash/);
      expect(Registry.lookup(Hash.Client.interfaceId)).toBeUndefined();
      const direct = resolved.getHash(Hash);
      expect(direct).toBeInstanceOf(Hash.Client);
      expect((await direct.sum()).hash.get(0)).toBe(42);
      expect(resolved.hash.client).toBe(direct.client);
      expect(resolved.hash).toBeInstanceOf(Hash.Client);
      expect(resolved.hashOrNull).toBeInstanceOf(Hash.Client);
      result.hash = pipelined;
      expect(result.hash.client).toBe(pipelined.client);
      Registry.interfaces.clear();
      expect(() => result.hash).toThrow(/ensureRegistered/);
      Registry.ensureRegistered(Hash.Client);
      expect(result.hash.client).toBe(pipelined.client);
      result.hashOrNull = null;
      expect(result.hashOrNull).toBeNull();
    } finally {
      server.shutdown();
      transport.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 20000);
