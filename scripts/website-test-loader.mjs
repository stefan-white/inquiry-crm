// Local TypeScript route/service loader shared by isolated verification and the controlled backfill CLI.
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
registerHooks({
 resolve(specifier, context, next) {
  if (specifier === 'next/headers' || specifier === 'next/server') return next(specifier + '.js', context);
  let resolved;
  if (specifier.startsWith('@/')) resolved = path.join(root, 'src', specifier.slice(2));
  else if (specifier.startsWith('.') && context.parentURL?.startsWith(pathToFileURL(root).href)) resolved = fileURLToPath(new URL(specifier, context.parentURL));
  if (resolved && !path.extname(resolved) && fs.existsSync(resolved + '.ts')) return next(pathToFileURL(resolved + '.ts').href, context);
  return next(specifier, context);
 },
 load(url, context, next) {
  if (url.startsWith(pathToFileURL(root).href) && url.endsWith('.ts')) return { format: 'module', shortCircuit: true,
   source: ts.transpileModule(fs.readFileSync(fileURLToPath(url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, esModuleInterop: true } }).outputText };
  return next(url, context);
 }
});
