import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { serverDependency } from "../../lint/client-boundary.mjs";

test("client boundary follows aliases, re-exports, dynamic imports and require, but excludes type-only edges", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crm-client-boundary-"));
  const write = (name, body) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    return file;
  };
  try {
    write("src/lib/ai-model.ts", "export const secret = 'synthetic'; export type Reply = string;");
    const page = write("src/page.tsx", "'use client'; import { secret } from '@/bridge';");
    for (const statement of [
      "export { secret } from './lib/ai-model';",
      "export * from './lib/ai-model';",
      "export * from './lib/ai-model.js';",
      "export const load = () => import('./lib/ai-model');",
      "export const load = () => import(`./lib/ai-model`);",
      "const privateModule = require('./lib/ai-model');",
      "import { readFileSync } from 'node:fs';",
      "export const load = name => import(name);",
      "export const secret = process.env.MAIL_ENCRYPTION_KEY;",
      "export const secret = process.env['JWT_SECRET'];",
      "const environment = process.env; export const secret = environment.JWT_SECRET;",
      "export const secret = process['env']['JWT_SECRET'];",
      "import net from 'net';",
    ]) {
      write("src/bridge.ts", statement);
      assert.ok(serverDependency(page, root), statement);
    }
    for (const statement of [
      "export type { Reply } from './lib/ai-model';",
      "export { type Reply } from './lib/ai-model';",
      "import type { Reply } from './lib/ai-model';",
      "import { type Reply } from './lib/ai-model';",
      "export const value = 'public';",
      "export const value = process.env.NEXT_PUBLIC_ORIGIN;",
    ]) {
      write("src/bridge.ts", statement);
      assert.equal(serverDependency(page, root), null, statement);
    }
    write("src/bridge.ts", "export * from './cycle';");
    write("src/cycle.ts", "export * from './bridge';");
    assert.equal(serverDependency(page, root), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
