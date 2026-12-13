import type { CodeGeneratorContext, CodeGeneratorFileContext } from ".";
import { TS_FILE_ID } from "../constants";
import {
  getFullClassName,
  hasNode,
  lookupNode,
  schemaDisplayNameToTsPath,
} from "../node-util";
import * as util from "../util";
import type * as schema from "../../capnp/schema";
import { dirname, relative } from "node:path/posix";

/**
 * Generates the import statement for the capnp-es runtime library.
 *
 * This function checks for a custom import path annotation in the schema file.
 * If found, it uses that path instead of the default 'capnp-es' import.
 *
 * The import path can be customized using the ts.importPath annotation:
 *
 * ```capnp
 * using Ts = import "/capnp/ts.capnp";
 * $Ts.importPath("../custom/path/to/capnp-es");
 * ```
 *
 * @param ctx - The code generator context containing file and annotation information
 */
export function generateCapnpImport(ctx: CodeGeneratorFileContext): void {
  // Look for the special importPath annotation on the file to see if we need a different import path for capnp-es.
  const fileNode = lookupNode(ctx, ctx.file);
  const tsFileId = util.hexToBigInt(TS_FILE_ID);
  // This may be undefined if ts.capnp is not imported; fine, we'll just use the default.
  const tsAnnotationFile = ctx.nodes.find((n) => n.id === tsFileId);
  // We might not find the importPath annotation; that's definitely a bug but let's move on.
  const tsImportPathAnnotation = tsAnnotationFile?.nestedNodes.find(
    (n) => n.name === "importPath",
  );
  // There may not necessarily be an import path annotation on the file node. That's fine.
  const importAnnotation =
    tsImportPathAnnotation &&
    fileNode.annotations.find((a) => a.id === tsImportPathAnnotation.id);
  const originalSpecifier =
    importAnnotation === undefined ? "capnp-es" : importAnnotation.value.text;
  const importPath = ctx.context.resolveModuleSpecifier(
    {
      kind: "runtime",
      fromPath: ctx.tsPath,
      originalSpecifier,
    },
    {
      kind: "runtime",
      originalSpecifier,
    },
  );

  ctx.codeParts.push(`import * as $ from '${importPath}';`);
  if (ctx.context.options.browser && !importAnnotation) {
    ctx.standardBrowser = true;
    const originalSpecifier = "capnp-es/utils";
    const utilsPath = ctx.context.resolveModuleSpecifier(
      { kind: "runtime", fromPath: ctx.tsPath, originalSpecifier },
      { kind: "runtime", originalSpecifier },
    );
    ctx.codeParts.push(`import * as $utils from ${JSON.stringify(utilsPath)};`);
  }
}

/**
 * Generates TypeScript import statements for nested types defined in Cap'n Proto schema files.
 *
 * @param ctx - The file context containing import information and statements
 * @param ctx.imports - List of schema files to import from
 * @param ctx.statements - Collection of TypeScript statements being generated
 */
export function generateNestedImports(ctx: CodeGeneratorFileContext): void {
  const importedSuperclassIds = collectImportedSuperclassIds(ctx);

  for (const imp of ctx.imports) {
    const { name } = imp;
    const importNode = lookupNode(ctx, imp);
    const typeImports: string[] = [];
    const imports = getImportNodes(ctx, importNode)
      .flatMap((node) => {
        const fullClassName = getFullClassName(node);
        const localName = getFullClassName(node, ctx);
        const specifier = (suffix = "") =>
          importSpecifier(fullClassName + suffix, localName + suffix);
        if (node._isInterface) {
          // The client is required for imported interfaces. Superclass server
          // target names are used in TypeScript interface clauses and should
          // not be emitted as runtime imports.
          const imports = [specifier(), specifier("$Client")];
          if (
            ctx.isLazyInterface(node.id) &&
            !importedSuperclassIds.has(node.id)
          ) {
            typeImports.push(...imports);
            return [];
          }
          if (importedSuperclassIds.has(node.id)) {
            imports.push(`type ${specifier("$Server$Target")}`);
          }
          return imports;
        }
        return specifier();
      })
      .sort()
      .join(", ");

    if (imports.length === 0 && typeImports.length === 0) {
      continue;
    }

    const importPath = resolveSchemaImport(ctx, importNode.displayName, name);
    if (typeImports.length > 0) {
      ctx.codeParts.push(
        `import type { ${typeImports.sort().join(", ")} } from "${importPath}";`,
      );
    }
    if (imports)
      ctx.codeParts.push(`import { ${imports} } from "${importPath}";`);
  }
}

function collectImportedSuperclassIds(
  ctx: CodeGeneratorFileContext,
): Set<bigint> {
  const ids = new Set<bigint>();
  for (const nodeId of ctx.localNodeIds) {
    const node = ctx.nodeById.get(nodeId);
    if (!node?._isInterface) {
      continue;
    }

    for (const superclass of node.interface.superclasses) {
      if (!ctx.localNodeIds.has(superclass.id)) {
        ids.add(superclass.id);
      }
    }
  }
  return ids;
}

export function resolveGeneratedImport(
  ctx: CodeGeneratorContext,
  fromPath: string,
  toPath: string,
  schemaDisplayName: string,
): string {
  const path = relative(dirname(fromPath), toPath.replace(/\.ts$/, ".js"));
  const originalSpecifier = path.startsWith("../") ? path : "./" + path;
  const resolution = { kind: "schema" as const, toPath, schemaDisplayName };
  return ctx.resolveModuleSpecifier(
    { ...resolution, fromPath, originalSpecifier },
    resolution,
  );
}

/**
 * Recursively collects structs, enums, and interfaces from a schema node and its nested nodes.
 *
 * @param ctx - The file context containing schema information
 * @param node - The root node to start collecting imports from
 * @param visitedIds - The ids of the nodes that have been visited (internal use)
 * @returns Array of transitively imported nodes
 */
export function getImportNodes(
  ctx: CodeGeneratorFileContext,
  node: schema.Node,
  visitedIds = new Set<bigint>(),
): schema.Node[] {
  visitedIds.add(node.id);

  // Filter out the node that are not available in the current context.
  const nestedNodes = node.nestedNodes.filter(({ id }) => hasNode(ctx, id));

  // Filter out visited nodes.
  const newNestedNodes = nestedNodes.filter(({ id }) => !visitedIds.has(id));

  // Only consider structs, enums, and interfaces.
  const nodes = newNestedNodes
    .map(({ id }) => lookupNode(ctx, id))
    .filter((node) => node._isStruct || node._isEnum || node._isInterface);

  // Recurse on the nested nodes.
  return nodes.concat(
    nodes.flatMap((node) => getImportNodes(ctx, node, visitedIds)),
  );
}

/** Specializing an imported template can expose types from its own imports. */
export function generateSpecializationImports(
  ctx: CodeGeneratorFileContext,
): void {
  if (ctx.specializations.size === 0) return;
  const available = new Set(ctx.localNodeIds);
  for (const imp of ctx.imports) {
    for (const node of getImportNodes(ctx, lookupNode(ctx, imp)))
      available.add(node.id);
  }
  for (const id of ctx.referencedTypes) {
    if (available.has(id)) continue;
    const node = lookupNode(ctx, id);
    let file = node;
    while (!file._isFile && file.scopeId !== 0n)
      file = lookupNode(ctx, file.scopeId);
    if (!file._isFile)
      throw new Error(`Cannot find defining file for ${node.displayName}`);
    const name = getFullClassName(node);
    const localName = getFullClassName(node, ctx);
    const names = node._isInterface
      ? `${importSpecifier(name, localName)}, ${importSpecifier(name + "$Client", localName + "$Client")}`
      : importSpecifier(name, localName);
    const path = resolveSchemaImport(
      ctx,
      file.displayName,
      file.displayName.startsWith("capnp/")
        ? "/" + file.displayName
        : file.displayName,
    );
    const typeOnly = ctx.isLazyInterface(id) ? " type" : "";
    ctx.codeParts.unshift(
      `import${typeOnly} { ${names} } from ${JSON.stringify(path)};`,
    );
    available.add(id);
  }
}

function importSpecifier(exported: string, local: string): string {
  return exported === local ? exported : `${exported} as ${local}`;
}

function resolveSchemaImport(
  ctx: CodeGeneratorFileContext,
  displayName: string,
  name: string,
): string {
  let importPath: string;
  if (name.startsWith("/capnp/")) {
    const originalSpecifier = `capnp-es/capnp/${name.slice(7).replace(/\.capnp$/, "")}`;
    importPath = ctx.context.resolveModuleSpecifier(
      {
        kind: "runtime",
        fromPath: ctx.tsPath,
        originalSpecifier,
      },
      {
        kind: "runtime",
        originalSpecifier,
      },
    );
  } else {
    const toPath = schemaDisplayNameToTsPath(displayName);
    importPath = resolveGeneratedImport(
      ctx.context,
      ctx.tsPath,
      toPath,
      displayName,
    );
  }

  return importPath;
}
