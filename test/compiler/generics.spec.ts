import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test, expect, expectTypeOf } from "vitest";
import { compileAll } from "capnp-es/compiler";
import { Message, Pointer, utils } from "capnp-es";
import { TestUseGenerics, TestAllTypes } from "../fixtures/test";
import { Result } from "../fixtures/generic-result";
import {
  Uses,
  First,
  Second,
  InstallationState,
  Installer$Client,
  Installer$Server,
} from "../fixtures/generic-use";

test("specialized fields have concrete types and survive serialization", () => {
  const message = new Message();
  const uses = message.initRoot(Uses);
  uses._initEnvelope()._initStamp().version = 3;
  uses._initData()._initValue(2).set(1, 17);
  uses._initResult()._initValue().ready = true;
  uses._initOther()._initValue().count = 42;
  uses._initText().value = "installed";
  uses._initList()._initValue(2).get(1).ready = true;
  uses._initNested()._initValue()._initValue().ready = true;
  uses._initChain()._initNext()._initValue().ready = true;
  uses._initGrouped().group._initValue().ready = true;
  uses.grouped._initInner()._initValue().ready = true;
  uses._initResults(2).get(1)._initValue().ready = true;

  const read = new Message(message.toArrayBuffer(), {
    packed: false,
    readonly: false,
  }).getRoot(Uses);
  expectTypeOf(read.result.value).toEqualTypeOf<InstallationState>();
  expectTypeOf(read.text.value).toEqualTypeOf<string>();
  expectTypeOf(read.raw.value).toEqualTypeOf<Pointer>();
  expect(read.envelope.stamp.version).toBe(3);
  expect(read.data.value.get(1)).toBe(17);
  expect(read.result.value).toBeInstanceOf(InstallationState);
  expect(read.result.value.ready).toBe(true);
  expect(read.other.value.count).toBe(42);
  expect(read.text.value).toBe("installed");
  expect(read.list.value.get(1).ready).toBe(true);
  expect(read.nested.value.value.ready).toBe(true);
  expect(read.chain.next.value.ready).toBe(true);
  expect(read.grouped.group.value.ready).toBe(true);
  expect(read.grouped.inner.value.ready).toBe(true);
  expect(read.results.get(1).value.ready).toBe(true);

  // Specializations retain their template's wire identity and layout.
  const specialized = Installer$Client.methods[1].ResultsClass;
  expect(specialized._capnp.typeId).toBe(Result._capnp.typeId);
  expect(specialized._capnp.size).toEqual(Result._capnp.size);
  const generic = utils.getAs(Result, read.result);
  expect(utils.getStruct(0, InstallationState, generic).ready).toBe(true);
  const orphan = read.result._disownValue();
  read.result.error = "failed";
  expect(() => read.result.value).toThrow();
  expect(read.result.error).toBe("failed");
  read.result._adoptValue(orphan);
  expect(read.result.value.ready).toBe(true);
});

test("RPC tables distinguish brands and reuse equal specializations", () => {
  const methods = Installer$Client.methods;
  expect(methods[1].ResultsClass).not.toBe(methods[2].ResultsClass);
  expect(methods[1].ResultsClass).toBe(methods[3].ParamsClass);
  const results = new Message().initRoot(methods[1].ResultsClass);
  results._initValue().ready = true;
  expectTypeOf(results.value).toEqualTypeOf<InstallationState>();
  const other = new Message().initRoot(methods[2].ResultsClass);
  other._initValue().count = 7;
  expect(other.value.count).toBe(7);
  // @ts-expect-error A different specialization must not accept InstallationState.
  other.value = results.value;
});

test("generated fixtures match the compiler and compiling is repeatable", async () => {
  const request = execFileSync("capnp", [
    "compile",
    "-o-",
    "test/fixtures/generic-dependency.capnp",
    "test/fixtures/generic-result.capnp",
    "test/fixtures/generic-use.capnp",
  ]);
  const first = await compileAll(request, { ts: true });
  const second = await compileAll(request, { ts: true });
  const emitted = await compileAll(request, { ts: true, js: true, dts: true });
  expect(emitted.files.get("test/fixtures/generic-use.d.ts")).toContain(
    "get value(): InstallationState;",
  );
  expect(emitted.files.has("test/fixtures/generic-use.js")).toBe(true);
  expect([...first.files]).toEqual([...second.files]);
  for (const [path, source] of first.files) {
    expect(
      source.replace(/^\s+/gm, (match) => " ".repeat(match.length / 2)),
    ).toBe(readFileSync(path, "utf8"));
  }
});

test("RPC clients and servers carry specialized params and results", async () => {
  let received = false;
  const client = new Installer$Server({
    async getState(_params, results) {
      results._initResult()._initValue().ready = true;
    },
    async getDirect(_params, results) {
      results._initValue().ready = true;
    },
    async getOther(_params, results) {
      results._initValue().count = 99;
    },
    async putDirect(params) {
      received = params.value.ready;
    },
  }).client();
  expect((await client.getState().promise()).result.value.ready).toBe(true);
  expect((await client.getDirect().promise()).value.ready).toBe(true);
  expect((await client.getOther().promise()).value.count).toBe(99);
  await client
    .putDirect((params) => {
      params._initValue().ready = true;
    })
    .promise();
  expect(received).toBe(true);
  received = false;
  await client.putDirect({ value: { ready: true } }).promise();
  expect(received).toBe(true);
});

test("existing generic defaults and aliases preserve bindings across scopes", () => {
  const root = new Message().initRoot(TestUseGenerics);
  expectTypeOf(root.default.foo).toEqualTypeOf<TestAllTypes>();
  expect(root.default.foo.int16Field).toBe(123);
  expect(root.default.rev.foo).toBe("text");
  expect(root.default.rev.rev.foo.int16Field).toBe(321);
  expect(root.defaultInner.bar).toBe("text");
  expect(root.defaultWrapper.value.foo).toBe("text");
  expect(root.defaultWrapper2.value.value.rev.foo.int16Field).toBe(321);
  expect(root.aliasInner2.innerBound.foo.int16Field).toBe(123);
  expect(root.aliasInner2Bind.baz.toArray()).toEqual([12, 34]);
  expect(root.aliasInner2Text.baz).toBe("text");
  expect(root.useAliases.inner2Bind.innerBound.foo.int16Field).toBe(123);
  expect(root.useAliases.revFoo.toArray()).toEqual([12, 34, 56]);
  expectTypeOf(root.unspecified.foo).toEqualTypeOf<Pointer>();
});

test("enum list bindings have distinct types and constructors", () => {
  const uses = new Message().initRoot(Uses);
  const first = uses._initFirstEnum();
  const second = uses._initSecondEnum();
  expect(first.constructor).not.toBe(second.constructor);
  expectTypeOf(first.value.get(0)).toEqualTypeOf<First>();
  expectTypeOf(second.value.get(0)).toEqualTypeOf<Second>();
  first._initValue(1).set(0, First.ONE);
  second._initValue(1).set(0, Second.THREE);
  expect(second.value.get(0)).toBe(Second.THREE);
});

test("transitive imports use distinct symbols for colliding names", () => {
  const uses = new Message().initRoot(Uses);
  const envelope = uses._initEnvelope();
  envelope._initItem().ready = true;
  envelope._initState().count = 42;
  const read = new Message(uses.segment.message.toArrayBuffer(), false).getRoot(
    Uses,
  );
  expect(read.envelope.item.ready).toBe(true);
  expect(read.envelope.state.count).toBe(42);
  expectTypeOf(read.envelope.state).not.toEqualTypeOf<InstallationState>();
});

test("consumer-only compilation tolerates omitted nested declarations", async () => {
  const request = execFileSync("capnp", [
    "compile",
    "-o-",
    "test/fixtures/generic-use.capnp",
  ]);
  const { files } = await compileAll(request, {
    ts: true,
    js: true,
    dts: true,
  });
  const source = files.get("test/fixtures/generic-use.ts")!;
  expect(source).not.toContain("static get Unused");
  expect(source).toMatch(
    /InstallationState as InstallationState\$Import[0-9a-f]+/,
  );
  expect(source).toContain("get value(): $.List<First>");
  expect(source).toContain("get value(): $.List<Second>");
  expect(files.has("test/fixtures/generic-use.js")).toBe(true);
});
