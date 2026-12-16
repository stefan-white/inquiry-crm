// Replay the app schema only on the connection to a newly created website test database.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Docker Desktop forwards a loopback client through its bridge. Restrict the
// temporary database user to the exact host observed by this MySQL server.
export async function websiteFixtureAccount(connection, username) {
  const [[client]] = await connection.query("SELECT SUBSTRING_INDEX(USER(), '@', -1) AS host");
  assert.match(client.host, /^[a-z0-9.:-]+$/i);
  return connection.escape(username) + '@' + connection.escape(client.host);
}

export async function migrateWebsiteFixture(connection, root, database) {
  assert(/^crm_website_(?:browser_[a-f0-9]{12}|test_[0-9]+_[a-f0-9]{6})$/.test(database));
  const [[current]] = await connection.query('SELECT DATABASE() AS name');
  assert.equal(current.name, database);
  const [existing] = await connection.query('SHOW TABLES');
  assert.equal(existing.length, 0);
  const migrations = path.join(root, 'prisma/migrations');
  for (const dir of fs.readdirSync(migrations,{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name).sort()) {
    await connection.query(fs.readFileSync(path.join(migrations,dir,'migration.sql'),'utf8'));
  }
}
