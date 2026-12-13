import { execFileSync } from "node:child_process";
import { relative } from "node:path";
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
