import { readFile } from "node:fs/promises";
import ts from "typescript";

/** Node strips erasable syntax only; preserve the real ApiError implementation. */
export async function load(url, context, next) {
  if (url.endsWith("/lib/server/auth.ts")) {
    const source = await readFile(new URL(url), "utf8");
    return {
      format: "module",
      source: ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText,
      shortCircuit: true,
    };
  }
  return next(url, context);
}
