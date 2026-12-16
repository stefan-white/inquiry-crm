import assert from "node:assert/strict";
import test from "node:test";
import { Linter } from "eslint";
import { safeLog } from "../../lint/safe-log.mjs";
import { errorCategory, logSyncMetrics } from "../../../src/lib/safe-log.ts";

test("server logging cannot serialize errors, customer objects or alias the raw console", () => {
  const lint = source => new Linter().verify(source, [{
    plugins: { crm: { rules: { "safe-log": safeLog } } },
    rules: { "crm/safe-log": "error" },
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
  }]);
  for (const source of ["console.error('failed', error)", "console.log(customer)", "console.warn(error.stack)",
    "const emit = console.error; emit(error)", "console.error('failed', errorCategory(error))"])
    assert.ok(lint(source).length, source);
  for (const source of ["console.error('failed')",
    "import { errorCategory } from '@/lib/safe-log'; console.error('failed', errorCategory(error));"])
    assert.deepEqual(lint(source), []);
});

test("error classification and sync metrics drop provider text and customer subjects", () => {
  const secret = "synthetic-customer-and-private-key";
  assert.equal(errorCategory(Object.assign(new Error(secret), { code: secret, cause: { password: secret } })), "operation_failed");
  assert.equal(errorCategory({ code: "ECONNRESET", message: secret }), "ECONNRESET");
  const original = console.warn;
  let captured;
  console.warn = (...args) => { captured = args; };
  try {
    logSyncMetrics("mail.date-drift", { uid: 42, driftMs: 100, subject: secret, fetched: secret });
    assert.deepEqual(captured, ["mail.date-drift", { uid: 42, driftMs: 100 }]);
  } finally { console.warn = original; }
});
