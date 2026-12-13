import { basename, dirname, join, normalize } from "node:path/posix";
import ts from "typescript";
import { SOURCE_COMMENT } from "./constants";
import {
  type CodeGeneratorContext,
  moduleSpecifierResolutionKey,
} from "./generators";
import { resolveGeneratedImport } from "./generators/imports";
import { getFullClassName, schemaDisplayNameToTsPath } from "./node-util";
import { generatedProgram, owner } from "./select-roots";

// Rollup places all retained declarations in a module in the same chunk.
// Keep the public module as a re-export so a lazy route can import from the
// original path without moving its interface into the initial chunk.
export function splitLazyInterfaces(
  ctx: CodeGeneratorContext,
  files: Map<string, string>,
) {
  // Include imported schemas and files omitted by --root. Their bindings
  // may already exist on disk from another compiler invocation.
  const reserved = new Set(
    ctx.nodes
      .filter((n) => n._isFile)
      .map((n) =>
        normalize(schemaDisplayNameToTsPath(n.displayName)).toLowerCase(),
      ),
  );
  const program = generatedProgram(files);
  const checker = program.getTypeChecker();
  for (const file of ctx.files) {
    const path = file.tsPath;
    const source = program.getSourceFile(path);
    if (!source || !file.standardBrowser) continue;
    const targets = [...ctx.lazyInterfaceIds]
      .filter((id) => file.localNodeIds.has(id))
      .map((id) => getFullClassName(ctx.nodeById.get(id)!));
    if (targets.length === 0) continue;

    // Each edge records whether its target is needed at runtime.
    const edges = new Map<string, Map<string, boolean>>();
    const imports: ts.ImportDeclaration[] = [];
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) {
        imports.push(statement);
        continue;
      }
      const name = owner(statement);
      const refs = edges.get(name) ?? new Map<string, boolean>();
      edges.set(name, refs);
      function visit(node: ts.Node, typeOnly = false) {
        if (ts.isIdentifier(node)) {
          for (const decl of checker.getSymbolAtLocation(node)?.declarations ??
            []) {
            const top = ts.isVariableDeclaration(decl)
              ? decl.parent.parent
              : decl;
            if (top.parent !== source || !ts.isStatement(top)) continue;
            const ref = owner(top);
            if (ref !== name) refs.set(ref, !typeOnly || !!refs.get(ref));
          }
        }
        ts.forEachChild(node, (child) =>
          visit(child, typeOnly || ts.isTypeNode(node)),
        );
      }
      visit(statement);
    }
    const shared = "shared";
    const parts = new Map<string, string>();
    function assign(name: string, part: string) {
      const existing = parts.get(name);
      if (existing === shared || existing === part || !edges.has(name)) return;
      if (existing) part = shared;
      parts.set(name, part);
      for (const [ref, value] of edges.get(name)!) {
        if (value) assign(ref, part);
      }
    }
    for (const name of targets) {
      assign(name, name);
      assign(name + "$Server$Target", name);
    }
    // Any other export is still available eagerly. Move dependencies used
    // outside a single lazy interface into the common module exactly once.
    for (const name of edges.keys()) if (!parts.has(name)) assign(name, shared);
    const groups = new Set(parts.values());
    if (
      groups.size < 2 ||
      (groups.size === 2 &&
        [...parts.values()].filter((p) => p === shared).length === 1)
    )
      continue;
    const directory = join(
      dirname(path),
      "__capnp_lazy__",
      basename(path, ".ts"),
    );
    const filename = (part: string) =>
      join(directory, part === shared ? "shared.ts" : `interface-${part}.ts`);
    const specifier = (from: string, part: string) =>
      JSON.stringify(
        resolveGeneratedImport(
          ctx,
          from,
          filename(part),
          file.schemaDisplayName,
        ),
      );
    for (const part of groups) {
      const output = filename(part);
      if (reserved.has(output.toLowerCase()))
        throw new Error(`Lazy interface output collides with ${output}`);
      reserved.add(output.toLowerCase());
      const dependencies = new Map<string, Map<string, boolean>>();
      const body = [];
      for (const statement of source.statements) {
        if (ts.isImportDeclaration(statement)) continue;
        const name = owner(statement);
        if (parts.get(name) !== part) continue;
        body.push(statement.getFullText().trim());
        for (const [ref, value] of edges.get(name)!) {
          const target = parts.get(ref)!;
          if (target === part) continue;
          const refs = dependencies.get(target) ?? new Map<string, boolean>();
          refs.set(ref, value || !!refs.get(ref));
          dependencies.set(target, refs);
        }
      }
      // Imports copied from the public module now have a different origin.
      const header = imports.map((statement) => {
        const spec = statement.moduleSpecifier;
        if (!ts.isStringLiteral(spec))
          throw new Error("Expected a module specifier");
        const resolution = ctx.moduleSpecifierResolutions.get(
          moduleSpecifierResolutionKey(path, spec.text),
        );
        if (!resolution)
          throw new Error(
            `Missing module resolution for ${spec.text} in ${path}`,
          );
        const target =
          resolution.kind === "schema"
            ? resolveGeneratedImport(
                ctx,
                output,
                resolution.toPath,
                resolution.schemaDisplayName,
              )
            : ctx.resolveModuleSpecifier(
                { ...resolution, fromPath: output },
                resolution,
              );
        return `import ${statement.importClause!.getText()} from ${JSON.stringify(target)};`;
      });
      for (const [target, refs] of dependencies) {
        const spec = specifier(output, target);
        for (const value of [true, false]) {
          const names = [...refs]
            .filter(([, runtime]) => runtime === value)
            .map(([name]) => name);
          if (names.length > 0)
            header.push(
              `import${value ? "" : " type"} { ${names.join(", ")} } from ${spec};`,
            );
        }
      }
      files.set(output, SOURCE_COMMENT + [...header, ...body, ""].join("\n"));
    }
    files.set(
      path,
      SOURCE_COMMENT +
        [...groups]
          .map((part) => `export * from ${specifier(path, part)};\n`)
          .join(""),
    );
  }
}
