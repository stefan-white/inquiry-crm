import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function checkCandidate({
  directory = process.cwd(),
  nodeVersion = process.versions.node,
  productionRoot = process.env.CRM_PRODUCTION_ROOT,
  resolve = realpathSync,
  exists = existsSync,
} = {}) {
  if (Number(nodeVersion.split(".")[0]) !== 24) throw new Error("Use Node 24 for CRM verification.");
  const root = resolve(directory);
  const live = productionRoot && resolve(productionRoot);
  if (root === live) throw new Error("Use a separate test checkout.");
  for (const name of [".next", ".local"]) {
    const target = path.join(root, name);
    if (exists(target)) {
      const resolved = resolve(target);
      if ((live && resolved === path.join(live, name)) || !resolved.startsWith(root + path.sep))
        throw new Error(`Candidate ${name} must stay inside its own directory.`);
    }
  }
  return root;
}

export function fixtureDatabase(value) {
  if (!value) throw new Error("Set CRM_CORE_TEST_DATABASE_URL to a disposable loopback MySQL service.");
  let target;
  try { target = new URL(value); } catch { throw new Error("Invalid fixture database configuration."); }
  if (target.protocol !== "mysql:" || !["127.0.0.1", "localhost"].includes(target.hostname) ||
      !/^\/crm_test_[a-z0-9_]+$/.test(target.pathname) ||
      !target.port || target.port === "3306" || target.search || target.hash)
    throw new Error("Fixture MySQL must use a crm_test_* database and a non-production loopback port.");
  return target;
}

export async function verifyFixtureServer(connection) {
  const [[identity]] = await connection.query("SELECT @@server_uuid serverId");
  if (!process.env.CRM_CORE_TEST_SERVER_ID || identity.serverId !== process.env.CRM_CORE_TEST_SERVER_ID)
    throw new Error("Fixture server identity differs from the disposable candidate container.");
  return identity.serverId;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) checkCandidate();
