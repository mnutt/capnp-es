# Browser generation

Use `--browser` by itself to keep all declarations. The standard runtime then
uses ESM exports from `capnp-es/utils` for accessors and a shared function for
the three schema ID properties. Use the matching runtime version. Schemas with
a custom `$Ts.importPath` keep the original helper calls and inline IDs so their
runtime needs no new exports. Normal generation remains the default.

## Bundling and RPC dispatch

For ordinary imports, start with `--browser` and no roots. Import the symbols
you use by name. The generator emits all declarations, so different entry
points can use different subsets. Preserve ESM, native class fields and
`@__PURE__` comments until the bundler runs. The annotations cover metadata
and method table construction. Concrete list constructors are cached on
first use, which also supports references to classes defined later.

In this mode, constructing a client or server registers its dispatch table
and those of its superclasses. This covers bootstrap, generated servers and
callbacks. Importing a module alone no longer populates the registry.
If you forward untyped capabilities or look up an interface by ID before
constructing a client or server, register it explicitly during startup.

```ts
import { Registry } from "capnp-es";
import { SharedShell } from "./generated/shell.js";

Registry.ensureRegistered(SharedShell.Client);
```

Default generation, custom runtime imports and builds with explicit roots
retain import-time registration for emitted interfaces.

## Lazy interface references

Use `--browser` with a repeatable `--lazy-interface` for a capability whose
implementation is only needed on a lazy route. Select the **returned interface**
by its generated TypeScript path and export name. Use the matching compiler
and runtime.

```sh
npx capnp-es --browser --lazy-interface='shell.ts#AdminConfiguration' \
  -ots:generated shell.capnp
```

The equivalent `compileAll` options are
`{ browser: true, lazyInterfaces: ["shell.ts#AdminConfiguration"] }`.

Import the selected interface in the dynamically loaded route. A pipeline
getter for that interface now takes the class as a required argument. It
still returns a typed client immediately, so calls can be pipelined before
the first RPC resolves. The generated client carries its schema ID as a
literal type. The getter also checks the ID at runtime before creating the
pipeline, including when called from JavaScript.

```ts
// In the admin route, loaded with import("./admin.js")
import { AdminConfiguration } from "./generated/shell.js";

const service = connection.account
  .adminConfiguration()
  .getService(AdminConfiguration);
```

If you await the RPC first, use the same getter on the resolved result.
Both forms construct and register the client automatically, preserving any
existing method dispatch table for the same ID.

```ts
const result = await connection.account.adminConfiguration();
const service = result.getService(AdminConfiguration);
```

If a schema already has a field named `getService`, the resolved result
uses `$getService` for the method. Direct property reads such as
`result.service` still need a registered client. To use them before
constructing a client or server, call
`Registry.ensureRegistered(AdminConfiguration.Client)` in the route.
An absent `serviceOrNull` returns `null` without registration. Field setters
and unselected interfaces retain their existing signatures.

For interfaces in another schema the compiler uses type-only references.
Within a schema it can emit modules under `__capnp_lazy__/shell/` and
re-export them through `shell.ts`. Reserve `__capnp_lazy__` for the compiler
and deploy the directory with the public module. The compiler checks for
collisions with requested and imported schemas. The `moduleSpecifier` hook
sees the actual `fromPath` and `toPath` of each generated schema import
and re-export. Use these paths when mapping fragments of the same schema.

Shared runtime dependencies stay in the common module. The bundler controls
chunk loading, so keep value imports of the selected interface out of the
eager entry. Inheritance, static references from enclosing types and explicit
`--root` registration can keep an interface eager. Custom runtime imports
retain their original bindings.

## Selecting exports

Use one or more `--root` flags to select generated exports. This is independent
of `--browser`. For example, from a checkout of this repository:

```sh
npx capnp-es --browser -ots:generated --src-prefix=test/fixtures \
  --root='import-interface.ts#ReturnCapability' \
  test/fixtures/import-interface.capnp test/fixtures/simple-interface.capnp
```

Each root uses the generated module path after `--src-prefix` removal, followed
by `#` and the exported TypeScript name. Use the `.ts` path even for JS or
declaration output. Quote shell arguments containing `$`, such as
`'import-interface.ts#ReturnCapability$Client'`. Direct invocation of
`capnpc-ts` accepts the same flags. For programmatic use, pass the binary
`capnpc -o-` output to the compiler.

```ts
import { compileAll } from "capnp-es/compiler";

const { files } = await compileAll(request, {
  ts: true,
  browser: true,
  roots: ["import-interface.ts#ReturnCapability"],
});
```

- Include each schema you want generated in the same compiler request. The
  selector follows references between requested files. Other imports still
  need to be available separately, as in full generation.
- Selection runs on the generated TypeScript before JS or declaration emit.
  It follows runtime and type references, including aliases, specializations,
  list initializers and recursive types. It preserves metadata, defaults,
  ownership methods, client and server classes, pipelines and registrations
  for retained interfaces. Choosing a client also retains its interface.
- Include additional roots for types discovered dynamically, for example via
  an `AnyPointer` or an interface ID. Ensure your application imports the
  module that registers each such interface and that the bundler retains the
  registration. Omit `roots` when the required set is unknown.
- Use a separate output directory for a partial build. The compiler writes
  selected files and leaves unrelated files from previous builds in place.

## Bundle measurements

With Sandstorm's Rust shell schemas, Rollup kept 33 of 662 exports from
`shell.ts` when the entry re-exported only `SharedShell`. The same entry
with an explicit root retained the same 33 exports. Sizes include the
runtime and are in bytes.

| Browser generation         | Entry                 | Minified |   Gzip |
| -------------------------- | --------------------- | -------: | -----: |
| Before declaration changes | SharedShell           |  422,845 | 61,361 |
| Automatic                  | SharedShell           |   87,398 | 20,672 |
| Explicit root              | SharedShell           |   87,387 | 20,673 |
| Automatic                  | SharedShell and Shell |  417,164 | 60,142 |

These are isolated entry points. A build that uses both interfaces still
needs most of the schema. The comparison uses the same runtime throughout.
The input was `rust-shell/schema/{shell,fixture}.capnp` at Sandstorm
`78d3c36e8`. TypeScript was stripped with esbuild 0.27.3 targeting ESNext,
bundled as ESM with Rollup 4.55.1, minified with esbuild targeting ES2022
and compressed with Node 24.22.2 gzip at the default level.

For comparison, the following esbuild-only entries re-export `Message` and
one generated symbol. Sizes are gzip bytes for browser ESM, ES2022,
minification, no source maps and Node gzip level 9. The input included
`playground/addressbook.capnp` and Sandstorm's `src/sandstorm` schemas.

| Export               | Default | Browser | Browser with one root |
| -------------------- | ------: | ------: | --------------------: |
| AddressBook          |  14,406 |  12,826 |                12,826 |
| HttpStatusDescriptor |  45,159 |  11,392 |                11,405 |
| WebSession$Client    |  45,147 |  28,540 |                28,571 |

The regression tests in `test/compiler/browser.spec.ts` check Rollup's
retained exports, dispatch through inherited interfaces, callbacks,
pipelining, serialization, ownership transfer, generics and reflection.
