import assert from "node:assert/strict";
import test from "node:test";
import { checkCandidate, fixtureDatabase, verifyFixtureServer } from "../../candidate-guard.mjs";

test("candidate guard rejects live roots, symlink escapes, wrong Node versions", () => {
  const productionRoot = "/live";
  const valid = { directory: "/candidate", nodeVersion: "24.15.0", productionRoot,
    resolve: value => value, exists: () => false };
  assert.equal(checkCandidate(valid), "/candidate");
  for (const patch of [{ directory: productionRoot }, { nodeVersion: "22.1.0" },
    { resolve: () => productionRoot }]) assert.throws(() => checkCandidate({ ...valid, ...patch }));
  for (const folder of [".next", ".local"])
    assert.throws(() => checkCandidate({ ...valid, exists: value => value.endsWith(folder),
      resolve: value => value.endsWith(folder) ? "/other/" + folder : value }));
});

test("a loopback proxy cannot substitute a different database server before fixture writes", async () => {
  const saved = process.env.CRM_CORE_TEST_SERVER_ID;
  process.env.CRM_CORE_TEST_SERVER_ID = "expected-disposable-server";
  try {
    assert.equal(await verifyFixtureServer({ query: async () => [[{ serverId: "expected-disposable-server" }]] }),
      "expected-disposable-server");
    await assert.rejects(verifyFixtureServer({ query: async () => [[{ serverId: "different-server" }]] }), /identity differs/);
    delete process.env.CRM_CORE_TEST_SERVER_ID;
    await assert.rejects(verifyFixtureServer({ query: async () => [[{ serverId: "expected-disposable-server" }]] }));
  } finally {
    if (saved === undefined) delete process.env.CRM_CORE_TEST_SERVER_ID;
    else process.env.CRM_CORE_TEST_SERVER_ID = saved;
  }
});

test("write fixtures reject production, remote, ambiguous and missing database configurations", () => {
  const allowed = "mysql://fixture:synthetic@127.0.0.1:23316/crm_test_control";
  assert.equal(fixtureDatabase(allowed).pathname, "/crm_test_control");
  for (const value of [undefined, "", "not-a-url", allowed.replace("23316", "3306"),
    allowed.replace(":23316", ""), allowed.replace("127.0.0.1", "example.invalid"),
    allowed.replace("crm_test_control", "ai_example_city_crm"), allowed.replace("mysql:", "https:"),
    allowed + "?database=production", allowed + "#production"])
    assert.throws(() => fixtureDatabase(value));
});
