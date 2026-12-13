// Based on https://github.com/jdiaz5513/capnp-ts (MIT - Julián Díaz)

import ts from "typescript";
import { splitLazyInterfaces } from "./split-lazy-interfaces";
import { selectRoots } from "./select-roots";
import { discoverSpecializations, generateSpecializations } from "./generics";
import { dirname, join, normalize, relative } from "node:path/posix";
import * as s from "../capnp/schema.ts";
import { Message } from "../serialization/message.ts";
import * as E from "./errors";
import {
  CodeGeneratorContext,
  CodeGeneratorFileContext,
  type ModuleSpecifierResolution,
  moduleSpecifierResolutionKey,
} from "./generators/index.ts";
import { RUNTIME_MODULE_NAME, SOURCE_COMMENT } from "./constants";
import { loadRequestedFile, lookupNode } from "./node-util.ts";
import { generateFileId } from "./generators/file-id.ts";
import { generateConcreteListInitializer } from "./generators/list.ts";
import { generateNode } from "./generators/index.ts";
import {
  generateNestedImports,
  generateSpecializationImports,
  generateCapnpImport,
} from "./generators/imports.ts";
import type { CompileAllOptions } from "./options";

export type {
  CompileAllOptions,
  ModuleSpecifierContext,
  ModuleSpecifierResolver,
  RuntimeModuleSpecifierContext,
  SchemaModuleSpecifierContext,
} from "./options";

/**
 * Compiles Cap'n Proto schema files into TypeScript/JavaScript code.
 *
 * @see `src/capnp/_capnp/schema.capnp`
 *
 * @param codeGenRequest - Buffer containing the Cap'n Proto CodeGeneratorRequest message
 * @param opts - Compilation options
 * @param opts.ts - Whether to generate TypeScript (.ts) files
 * @param opts.js - Whether to generate JavaScript (.js) files
 * @param opts.dts - Whether to generate TypeScript declaration (.d.ts) files
 * @param opts.tsconfig - Custom TypeScript compiler options
 * @param opts.moduleSpecifier - Customizes generated runtime and schema import specifiers
 * @param opts.traversalLimit - Compiler traversal budget in bytes (default 1 GiB)
 * @returns Object containing the compilation context and generated files
 * @returns.ctx - The CodeGeneratorContext used during compilation
 * @returns.files - Map of file paths to their generated content
 */
export async function compileAll(
  codeGenRequest: Buffer,
  opts?: CompileAllOptions,
): Promise<{ ctx: CodeGeneratorContext; files: Map<string, string> }> {
  // Load requested files into context
  // Compilation repeatedly visits the same schema graph. Its budget is separate
  // from the smaller default used when decoding runtime RPC messages.
  const traversalLimit = opts?.traversalLimit ?? 1024 * 1024 * 1024;
  if (!Number.isSafeInteger(traversalLimit) || traversalLimit < 1) {
    throw new RangeError("traversalLimit must be a positive safe integer");
  }
  const message = new Message(codeGenRequest, false);
  message._capnp.traversalLimit = traversalLimit;
  const req = message.getRoot(s.CodeGeneratorRequest);
  const ctx = new CodeGeneratorContext(req, opts);
  ctx.files = req.requestedFiles.map((file) => loadRequestedFile(ctx, file));

  // Compile files in memory
  const files = new Map<string, string>(
    ctx.files.map((file) => [file.tsPath, compileFile(file)]),
  );

  if (opts?.roots)
    selectRoots(files, opts.roots, ctx.moduleSpecifierResolutions);

  if (ctx.lazyInterfaceIds.size > 0) splitLazyInterfaces(ctx, files);

  // Transpile .d.ts and .js files
  tsCompile(
    files,
    opts?.dts === true,
    opts?.js === true,
    opts?.tsconfig,
    ctx.moduleSpecifierResolutions,
  );

  // Remove .ts entries if ts option was not set
  if (!opts?.ts) {
    for (const [fileName] of files) {
      if (fileName.endsWith(".ts") && !fileName.endsWith(".d.ts")) {
        files.delete(fileName);
      }
    }
  }

  return {
    ctx,
    files,
  };
}

/**
 * Compiles a single Cap'n Proto schema file into TypeScript code.
 * Generates imports, file ID, and type definitions for all nodes in the schema.
 *
 * @param ctx - File context containing schema information and compilation state
 * @param ctx.file - The schema file being compiled
 * @param ctx.tsPath - Output TypeScript file path
 * @param ctx.statements - Collection of TypeScript statements to be written
 * @param ctx.concreteLists - List type definitions to be generated
 *
 * @returns Generated TypeScript source code as a string, including source header comment
 */
export function compileFile(ctx: CodeGeneratorFileContext) {
  discoverSpecializations(ctx);
  generateCapnpImport(ctx);
  generateNestedImports(ctx);
  generateFileId(ctx);
  generateSpecializations(ctx);

  const nestedNodes = lookupNode(ctx, ctx.file).nestedNodes.map((n) =>
    lookupNode(ctx, n),
  );

  for (const node of nestedNodes) {
    generateNode(ctx, node);
  }

  for (const [fullClassName, field] of ctx.concreteLists) {
    generateConcreteListInitializer(ctx, fullClassName, field);
  }

  generateSpecializationImports(ctx);

  const sourceFile = ts.createSourceFile(
    ctx.tsPath,
    ctx.codeParts.map((p) => p.toString()).join(""),
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.TS,
  );

  return SOURCE_COMMENT + ts.createPrinter().printFile(sourceFile);
}

export function printSourceFiles(ctx: CodeGeneratorContext): string[] {
  return ctx.files.map((ctx) => compileFile(ctx));
}

/**
 * Compiles TypeScript files in memory.
 * Uses provided compiler options and declarations, throws an error if compilation fails.
 *
 * @param files Map of file names to file content.
 * @param dts Whether to generate .d.ts files.
 * @param js Whether to generate .js files.
 * @param tsconfig TypeScript compiler options.
 */
function tsCompile(
  files: Map<string, string>,
  dts: boolean,
  js: boolean,
  tsconfig?: ts.CompilerOptions,
  moduleSpecifierResolutions?: ReadonlyMap<string, ModuleSpecifierResolution>,
): void {
  if (!dts && !js) {
    return;
  }

  const compileOptions: ts.CompilerOptions = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext,
    noEmitOnError: false,
    noFallthroughCasesInSwitch: true,
    preserveConstEnums: true,
    noImplicitReturns: true,
    noUnusedLocals: false,
    noUnusedParameters: false,
    removeComments: false,
    skipLibCheck: true,
    sourceMap: false,
    strict: true,
    ...tsconfig,
    emitDeclarationOnly: dts && !js,
    declaration: dts,
  };

  const compilerHost = ts.createCompilerHost(compileOptions);
  compilerHost.writeFile = (fileName: string, declaration: string) => {
    files.set(fileName, declaration);
  };
  const resolveInMemoryFile = (filename: string): string | undefined => {
    const candidates = [filename, relative(process.cwd(), filename)];
    for (const candidate of candidates) {
      if (files.has(candidate)) {
        return candidate;
      }
      if (candidate.endsWith(".js")) {
        const tsFilename = candidate.replace(/\.js$/, ".ts");
        if (files.has(tsFilename)) {
          return tsFilename;
        }
      }
    }
    return undefined;
  };
  const _fileExists = compilerHost.fileExists;
  compilerHost.fileExists = (filename) => {
    if (resolveInMemoryFile(filename)) {
      return true;
    }
    return _fileExists(filename);
  };
  const _readFile = compilerHost.readFile;
  compilerHost.readFile = (filename) => {
    const inMemoryFile = resolveInMemoryFile(filename);
    if (inMemoryFile) {
      return files.get(inMemoryFile);
    }
    return _readFile(filename);
  };

  const lookupModuleSpecifierResolution = (
    containingFile: string,
    moduleName: string,
  ): ModuleSpecifierResolution | undefined => {
    const candidates = [
      containingFile,
      relative(process.cwd(), containingFile),
    ];
    for (const candidate of candidates) {
      const resolution = moduleSpecifierResolutions?.get(
        moduleSpecifierResolutionKey(candidate, moduleName),
      );
      if (resolution) {
        return resolution;
      }
    }
    return undefined;
  };

  const resolveRuntimeModule = (
    moduleName: string,
    containingFile: string,
  ): ts.ResolvedModuleFull | undefined => {
    if (moduleName === RUNTIME_MODULE_NAME) {
      const resolvedFileName = join(process.cwd(), "src/index.ts");
      if (_fileExists(resolvedFileName)) {
        return {
          resolvedFileName,
          extension: ts.Extension.Ts,
        };
      }
    }

    const runtimeModulePrefix = `${RUNTIME_MODULE_NAME}/`;
    if (moduleName.startsWith(runtimeModulePrefix)) {
      const resolvedFileName = join(
        process.cwd(),
        "src",
        `${moduleName.slice(runtimeModulePrefix.length)}.ts`,
      );
      if (_fileExists(resolvedFileName)) {
        return {
          resolvedFileName,
          extension: ts.Extension.Ts,
        };
      }
    }

    return ts.resolveModuleName(
      moduleName,
      containingFile,
      compileOptions,
      compilerHost,
    ).resolvedModule;
  };

  compilerHost.resolveModuleNames = (moduleNames, containingFile) =>
    moduleNames.map((moduleName) => {
      const moduleSpecifierResolution = lookupModuleSpecifierResolution(
        containingFile,
        moduleName,
      );
      if (moduleSpecifierResolution?.kind === "schema") {
        const resolvedFileName = resolveInMemoryFile(
          moduleSpecifierResolution.toPath,
        );
        if (resolvedFileName) {
          return {
            resolvedFileName,
            extension: ts.Extension.Ts,
          };
        }
      } else if (moduleSpecifierResolution?.kind === "runtime") {
        const resolvedModule = resolveRuntimeModule(
          moduleSpecifierResolution.originalSpecifier,
          containingFile,
        );
        if (resolvedModule) {
          return resolvedModule;
        }
      }

      if (moduleName.startsWith(".") && moduleName.endsWith(".js")) {
        const resolvedModule = normalize(
          join(dirname(containingFile), moduleName),
        ).replace(/\.js$/, ".ts");
        const resolvedFileName = resolveInMemoryFile(resolvedModule);
        if (resolvedFileName) {
          return {
            resolvedFileName,
            extension: ts.Extension.Ts,
          };
        }
      }

      return resolveRuntimeModule(moduleName, containingFile);
    });

  const program = ts.createProgram(
    [...files.keys()],
    compileOptions,
    compilerHost,
  );

  // Imported runtime sources participate in type checking only.
  const emitResult = [...files.keys()].flatMap((path) => {
    const file = program.getSourceFile(path);
    return file ? program.emit(file).diagnostics : [];
  });

  const allDiagnostics = [...ts.getPreEmitDiagnostics(program), ...emitResult];
  if (allDiagnostics.length > 0) {
    for (const diagnostic of allDiagnostics) {
      const message = ts.flattenDiagnosticMessageText(
        diagnostic.messageText,
        "\n",
      );
      if (diagnostic.file && diagnostic.start) {
        const { line, character } =
          diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
        console.log(
          `${diagnostic.file.fileName}:${line + 1}:${character + 1} ${message}`,
        );
      } else {
        console.log(`==> ${message}`);
      }
    }
    throw new Error(E.GEN_TS_EMIT_FAILED);
  }
}
