# 🔥 capnp-es

<!-- automd:badges bundlephobia codecov -->

[![npm version](https://img.shields.io/npm/v/capnp-es)](https://npmjs.com/package/capnp-es)
[![npm downloads](https://img.shields.io/npm/dm/capnp-es)](https://npm.chart.dev/capnp-es)
[![bundle size](https://img.shields.io/bundlephobia/minzip/capnp-es)](https://bundlephobia.com/package/capnp-es)
[![codecov](https://img.shields.io/codecov/c/gh/unjs/capnp-es)](https://codecov.io/gh/unjs/capnp-es)

<!-- /automd -->

> [!WARNING]
> This is an alpha-quality software. please use at your own risk ([project status](#status)).

TypeScript implementation of the [Cap'n Proto](https://capnproto.org) serialization protocol.

[Cap’n Proto](https://capnproto.org/) is an insanely fast data interchange format and capability-based RPC system. Think JSON, except binary. Or think [Protocol Buffers](https://github.com/protocolbuffers/protobuf), except faster. Cap’n Proto was built by [Kenton Varda](https://github.com/kentonv) to be used in [Sandstorm](https://capnproto.org/faq.html#sandstorm) and is now heavily used in [Cloudflare](https://capnproto.org/faq.html#cloudflare).

## Usage

### Compiling schema

> [!NOTE]
> Make sure `capnpc` command is available. You can find install instructions [here](https://capnproto.org/install.html) to install it.
> This repository's checked-in standard schemas are regenerated and verified with Cap'n Proto C++ `capnpc` 1.3.0 in CI.

Install `capnp-es` dependency:

```sh
npx nypm install capnp-es
```

You can use `capnp-es` to compile a schema file into typeScript/javascript source code:

```shell
npx capnp-es path/to/myschema.capnp -ojs,ts,dts
```

This will generate `path/to/myschema.{js,ts,dts}`.

Use `npx capnp-es --help` for full usage info.

See [playground](./playground/) for examples and learn more about `.capnp` schema in [language docs](https://capnproto.org/language.html).

### Browser generation

Use `--browser` to let bundlers remove unused schema declarations and runtime
helpers. Import the types you use by name. The compiler retains reflection
metadata, ownership methods and RPC support. Optionally repeat `--root` to
limit the generated files to specific exports and their dependencies.

```sh
npx capnp-es --browser -ots:generated \
  --root='playground/addressbook.ts#AddressBook' playground/addressbook.capnp
```

With the standard runtime, `--browser` alone registers interfaces when a
client or server is constructed. For dispatch by ID before construction,
call `Registry.ensureRegistered(MyInterface.Client)` during startup.
Explicit roots retain import-time registration. Specify each root using the
generated TypeScript path before the output directory prefix.
See [browser generation](./docs/browser-generation.md) for the compiler API,
cross-file imports and bundle measurements.

### Reading Messages

Here's a quick usage example:

```ts
import * as capnp from "capnp-es";
import { MyStruct } from "./myschema.js";

const message = new capnp.Message(buffer);
const struct = message.getRoot(MyStruct);
```

`Message` accepts `ArrayBuffer` and array-buffer views such as `Uint8Array`, `DataView`, and Node `Buffer`. Array-buffer views are copied on read so Node `Buffer` backing-store slack is not exposed to the message.

Messages can be serialized as `ArrayBuffer` or `Uint8Array`:

```ts
const bytes = message.toUint8Array();
const packedBytes = message.toPackedUint8Array();
```

For `Data` pointers, copy and view semantics are explicit:

```ts
const copy = struct.dataField.copyToUint8Array(); // copy
const view = struct.dataField.toUint8Array(); // live segment view
```

### Generated Schema Metadata

Generated struct and interface classes expose stable schema metadata on `_capnp`:

```ts
console.log(MyStruct._capnp.typeId);
console.log(MyStruct._capnp.typeIdHex);
console.log(MyStruct._capnp.fields);
console.log(MyInterface._capnp.methods);
```

RPC method metadata includes the generated param/result classes and field metadata, which is useful for generic tooling without reaching into compiler internals.

### RPC Protocol

Experimental [RPC protocol](https://capnproto.org/rpc.html) support is implemented with complete two-party [level 1](https://capnproto.org/rpc.html#protocol-features) coverage.

Current support matrix:

| Feature                                                                               | Status                  | Notes                                                                                                                                   |
| ------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Core call/return/bootstrap/finish                                                     | Implemented             | Two-party RPC baseline.                                                                                                                 |
| `Release` refcounting                                                                 | Implemented             | Import/export release accounting and cleanup paths covered by runtime tests.                                                            |
| Incoming `Resolve`                                                                    | Implemented             | Resolve-to-cap and resolve-to-exception supported, including race-safe unknown-promise handling.                                        |
| Outgoing `Resolve` (`senderPromise`)                                                  | Implemented             | Exported unresolved pipelines emit exactly one `Resolve(cap \| exception)` on settlement.                                               |
| `Disembargo` loopback (two-party)                                                     | Implemented             | Sender/receiver loopback contexts are supported.                                                                                        |
| `Disembargo` level-3 contexts                                                         | Unsupported             | Currently responds with `Unimplemented`.                                                                                                |
| Unsupported wire messages (`obsoleteSave`/`obsoleteDelete`/`provide`/`accept`/`join`) | Unsupported             | Deterministically echoed as `Unimplemented`.                                                                                            |
| Tail call: `sendResultsTo.yourself`                                                   | Partial                 | Returns `resultsSentElsewhere`; broader forwarding cases remain incomplete.                                                             |
| Tail call: `takeFromOtherQuestion`                                                    | Implemented             | Waiting questions can resolve from in-flight incoming answers.                                                                          |
| Full Level 1 conformance (two-party)                                                  | Implemented             | See `docs/rpc-level1-plan.md` for coverage matrix and known non-level-1 limits.                                                         |
| Level 2 persistence (`Persistent.save()` + restore flow)                              | Implemented (two-party) | `Persistent.save()` + app-defined restorer bootstrap + reconnect/sealing/revocation flows are covered in integration and interop tests. |

See [tests](./test/integration/rpc.spec.ts) and [Level 2 integration tests](./test/integration/rpc-level2.spec.ts) for examples.

Planning and conformance notes:

- Level 1: `docs/rpc-level1-plan.md`
- Level 2: `docs/rpc-level2-plan.md`

Level 2 authoring guidance:

- Define an app/realm-specific SturdyRef schema.
- Expose a bootstrap restorer interface that accepts that SturdyRef (+ optional owner/sealing context) and returns a live capability.
- Treat SturdyRefs as durable app-level tokens; transient per-connection tables are not durable.

### Node RPC Transport

Node-specific RPC transport helpers are available from `capnp-es/node`:

```ts
import { connectNodeRpc, transportFromDuplex } from "capnp-es/node";

const conn = await connectNodeRpc({ path: "/tmp/service.sock" });
const fdConn = await connectNodeRpc({ fd: 3 });
const transport = transportFromDuplex(duplexStream);
```

Supported inputs are Unix socket paths, connected file descriptors, TCP host/port pairs, and existing `Duplex` streams. Transport writes respect stream backpressure, `AbortSignal` is supported, and disconnects are surfaced as typed RPC errors.

Node Buffer helpers are also exported:

```ts
import {
  copyDataToBuffer,
  messageToBuffer,
  viewDataAsBuffer,
} from "capnp-es/node";

const frame = messageToBuffer(message);
const packedFrame = messageToBuffer(message, { packed: true });
const dataCopy = copyDataToBuffer(struct.dataField);
const dataView = viewDataAsBuffer(struct.dataField);
```

`copyDataToBuffer()` returns an independent copy. `viewDataAsBuffer()` returns a live view over the message segment.

### RPC Errors

RPC failures use `CapnpRpcError`:

```ts
import { CapnpRpcError } from "capnp-es";

try {
  await cap
    .method((params) => {
      // fill params
    })
    .promise();
} catch (error) {
  if (error instanceof CapnpRpcError) {
    console.error(error.code, error.remoteReason);
  }
}
```

`code` is one of `"failed"`, `"overloaded"`, `"disconnected"`, or `"unimplemented"`. Remote exceptions preserve the original reason, trace, and exception object when available.

### Generic structs

Bound schema types such as `Result(InstallationState)` generate concrete specialized
classes. Their fields, initializers, and RPC parameter/result types preserve the
binding: `result.value` is an `InstallationState` with real runtime accessors.
Specialization also propagates through nested structs, groups, lists, and imported
templates. Unbound parameters retain the existing `Pointer` API.

Specialization happens at compile time. Each consuming module emits one class per
binding combination and reuses it for repeated references. Classes keep the original
schema ID and wire layout, and use the existing serialization runtime. Generated
class names contain a deterministic suffix; prefer inferred types or indexed access
on the containing generated type over naming those classes directly.

This supports bound generic **structs**, not full specialization of generic RPC
interfaces or implicit method type parameters. Static nested-type aliases still
refer to the original declarations; use the specialized field accessors for bound
nested values. Recursively expanding type arguments are limited to 1,024
specializations per generated file and fail with a compiler diagnostic.

The tradeoff is generated code size. Compare erased bindings, specialized structs,
and equivalent concrete schemas, plus runtime reads, writes, and allocations with:

```sh
node scripts/bench-generics.mjs
```

The script reports raw and minified module sizes, gzip sizes, and runtime medians
with sample ranges. Each operation runs in three fresh Node processes in shuffled
order, with an identical-constructor control to expose measurement variability.
The erased case models the previous untyped API. Size figures include all module
exports and exclude the shared runtime; they are not tree-shaken
application bundle sizes. Runtime measurements use bundled JavaScript and compare
readers over equivalent message contents. The manual-wrapper baseline omits the struct
validation performed by the typed getter. Allocation measurements include message
allocation and garbage collection and can vary substantially between runs. Compare
any apparent overhead with the control results. Recorded measurements are in
[`test/bench/generics-results.json`](test/bench/generics-results.json).

## Status

This project is a rework of [jdiaz5513/capnp-ts](https://github.com/jdiaz5513/capnp-ts/) by [Julián Díaz](https://github.com/jdiaz5513) and is under development.

<details>

<summary>Changes from capnp-ts</summary>

- Internal refactors and simplifications as was playing around.
- Compiler, runtime, and std lib published via a single and compact ESM-only package with subpath exports.
- Compiler updated to use Typescript v5 API
- Output files can be `.ts` (new), `.js` (ESM instead of CJS), and `.d.ts` and has no `.capnp` suffix.
- Compiler API can be used via the `capnp-es/compiler` subpath export programmatically.
- Use native `TextEncoder` and `TextDecoder` for utf8 encoding
- Enums are typed plain JS objects (this way `.ts` files work with strip-only ts loaders without enum support.)
- Compiler CLI can directly accept a path to `.capnp` files and internally use `capnpc`
- Built-in schemas are compiled from source (compiler, compiles itself. so cool right?)
- Use reflection (getter setters) to access structs.
- RPC level-1 merged from [jdiaz5513/capnp-ts#169](https://github.com/jdiaz5513/capnp-ts/pull/169).
- List interface implements [`Array` object](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array) (custom methods removed).
- Pointers had been improved to feel (inspected and serialized) like native JS values as much as possible.
- Basic JSDocs generated for class and getter

</details>

## Contribution

Feedback and PRs are more than welcome. 🙏

<details>

<summary>Local development</summary>

- Clone this repository
- Install the latest LTS version of [Node.js](https://nodejs.org/en/)
- Enable [Corepack](https://github.com/nodejs/corepack) using `corepack enable`
- Install dependencies using `pnpm install`
- Install Cap'n Proto C++ `capnpc` 1.3.0 for reproducible standard-schema regeneration (`pnpm build:std`)
- Run interactive tests using `pnpm dev`

</details>

## License

🔀 Forked from [jdiaz5513/capnp-ts](https://github.com/jdiaz5513/capnp-ts/) by [Julián Díaz](https://github.com/jdiaz5513).

💛 Published under the [MIT](https://github.com/unjs/capnp-es/blob/main/LICENSE) license.
