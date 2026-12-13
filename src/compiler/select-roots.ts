import {
  moduleSpecifierResolutionKey,
  type ModuleSpecifierResolution,
} from "./generators/index";
import { normalize } from "node:path/posix";
import ts from "typescript";
import { SOURCE_COMMENT } from "./constants";

// Work on generated declarations so that specializations, aliases and type-only
// dependencies follow the same rules as ordinary schema types.
export function selectRoots(
  files: Map<string, string>,
  roots: readonly string[],
  resolutions: ReadonlyMap<string, ModuleSpecifierResolution>,
) {
  if (roots.length === 0) throw new Error("Expected at least one schema root");
  const program = generatedProgram(files);
  const checker = program.getTypeChecker();
  const modules = new Map<string, Map<string, ts.Statement[]>>();
  const kept = new Set<ts.Statement>();
  const imports = new Set<ts.ImportSpecifier>();
  const pending: ts.Statement[] = [];

  for (const file of program.getSourceFiles()) {
    const names = new Map<string, ts.Statement[]>();
    modules.set(normalize(file.fileName), names);
    for (const statement of file.statements) {
      if (ts.isImportDeclaration(statement)) continue;
      const name = owner(statement);
      const group = names.get(name) ?? [];
      group.push(statement);
      names.set(name, group);
    }
  }

  function include(path: string, name: string) {
    const names = modules.get(normalize(path));
    const group = names?.get(name);
    if (!group)
      throw new Error(`Unknown schema root or dependency: ${path}#${name}`);
    for (const statement of group) {
      if (kept.has(statement)) continue;
      kept.add(statement);
      pending.push(statement);
    }
    // A capability used as a client may also be passed back as a server.
    const iface = name.replace(/\$(?:Client|Server(?:\$Target)?)$/, "");
    if (iface !== name && names?.has(iface)) include(path, iface);
  }

  for (const root of roots) {
    const split = root.lastIndexOf("#");
    if (split <= 0)
      throw new Error(`Expected generated.ts#Export, got ${root}`);
    include(root.slice(0, split), root.slice(split + 1));
  }

  function visit(node: ts.Node) {
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      for (const decl of symbol?.declarations ?? []) {
        const path = decl.getSourceFile().fileName;
        if (ts.isImportSpecifier(decl)) {
          imports.add(decl);
          const spec = decl.parent.parent.parent.moduleSpecifier;
          if (ts.isStringLiteral(spec)) {
            const resolution = resolutions.get(
              moduleSpecifierResolutionKey(path, spec.text),
            );
            if (
              resolution?.kind === "schema" &&
              modules.has(normalize(resolution.toPath))
            )
              include(resolution.toPath, (decl.propertyName ?? decl.name).text);
          }
        } else if (
          ts.isVariableDeclaration(decl) &&
          ts.isSourceFile(decl.parent.parent.parent)
        ) {
          include(path, node.text);
        } else if (
          ts.isSourceFile(decl.parent) &&
          !ts.isImportDeclaration(decl)
        ) {
          include(path, node.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  while (pending.length > 0) visit(pending.pop()!);

  const printer = ts.createPrinter();
  for (const file of program.getSourceFiles()) {
    if (!file.statements.some((s) => kept.has(s))) {
      files.delete(file.fileName);
      continue;
    }
    const statements: ts.Statement[] = [];
    for (const s of file.statements) {
      if (ts.isImportDeclaration(s)) {
        const clause = s.importClause;
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          const used = bindings.elements.filter((i) => imports.has(i));
          if (used.length === 0) continue;
          const updated = ts.factory.updateImportClause(
            clause,
            clause.isTypeOnly,
            clause.name,
            ts.factory.updateNamedImports(bindings, used),
          );
          statements.push(
            ts.factory.updateImportDeclaration(
              s,
              s.modifiers,
              updated,
              s.moduleSpecifier,
              s.attributes,
            ),
          );
        } else statements.push(s);
      } else if (kept.has(s) || owner(s) === "_capnpFileId") statements.push(s);
    }
    files.set(
      file.fileName,
      SOURCE_COMMENT +
        printer.printFile(ts.factory.updateSourceFile(file, statements)),
    );
  }
}

// List initializers and registry calls must survive whenever their owner does.
// Fail closed if the generator gains a new kind of top-level side effect.
export function owner(s: ts.Statement): string {
  if (
    ts.isClassDeclaration(s) ||
    ts.isInterfaceDeclaration(s) ||
    ts.isTypeAliasDeclaration(s)
  )
    return s.name!.text;
  if (ts.isVariableStatement(s))
    return s.declarationList.declarations[0].name.getText();
  if (ts.isExpressionStatement(s)) {
    const expr = s.expression;
    if (ts.isBinaryExpression(expr) && ts.isPropertyAccessExpression(expr.left))
      return expr.left.expression.getText();
    if (
      ts.isCallExpression(expr) &&
      expr.expression.getText() === "$.Registry.register"
    )
      return expr.arguments[1].getText();
  }
  throw new Error(`Unsupported generated declaration: ${s.getText()}`);
}

export function generatedProgram(files: Map<string, string>) {
  const options = {
    noLib: true,
    noResolve: true,
    types: [],
    target: ts.ScriptTarget.Latest,
  };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (path) => {
    const text = files.get(path);
    return text === undefined
      ? undefined
      : ts.createSourceFile(
          path,
          text.slice(SOURCE_COMMENT.length),
          options.target,
          true,
        );
  };
  return ts.createProgram([...files.keys()], options, host);
}
