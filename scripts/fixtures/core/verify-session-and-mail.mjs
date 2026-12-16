// Local integration regression: real compiled HTTP app, disposable MySQL database,
// real sync worker/parser and a deterministic in-process IMAP transport.
import "../../website-test-loader.mjs";
import { root } from "../../website-test-loader.mjs";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import os from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import mysql from "mysql2/promise";
import { fixtureDatabase, verifyFixtureServer } from "../../candidate-guard.mjs";
import { hash } from "bcryptjs";
import { ImapFlow } from "imapflow";

const secret = () => randomBytes(24).toString("hex");
// Import only the loopback DB location. No application/provider key is copied into fixture envs.
const source = fixtureDatabase(process.env.CRM_CORE_TEST_DATABASE_URL);
const suffix = randomBytes(6).toString("hex"),
  database = "crm_session_mail_" + suffix,
  user = "crm_sm_" + suffix,
  dbPassword = secret();
const target = new URL(source);
target.pathname = "/" + database;
target.username = user;
target.password = dbPassword;
const admin = await mysql.createConnection({
  host: source.hostname,
  port: Number(source.port) || 3306,
  user: decodeURIComponent(source.username),
  password: decodeURIComponent(source.password),
});
try { await verifyFixtureServer(admin); } catch (error) { await admin.end(); throw error; }
let fixtureHost;
let created = false,
  granted = false,
  cx,
  db,
  child,
  childExit;
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "crm-core-"));
const checks = [];
function passed(label) {
  checks.push(label);
  console.log("PASS", label);
}
async function runChecks() {
  // Both the HTTP server and the projector resolve their private SQLite files under this temporary working directory.
  for (const name of [".next", "node_modules", "public"])
    fs.symlinkSync(path.join(root, name), path.join(workspace, name), "dir");
  for (const name of ["next.config.ts", "package.json", "tsconfig.json"])
    fs.copyFileSync(path.join(root, name), path.join(workspace, name));
  process.chdir(workspace);
  await admin.query("CREATE DATABASE ?? CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci", [database]);
  created = true;
  // Docker Desktop forwards loopback connections through its bridge. Grant only
  // the actual client host observed by MySQL, including on native installations.
  const [[client]] = await admin.query("SELECT SUBSTRING_INDEX(USER(), '@', -1) AS host");
  fixtureHost = client.host;
  assert.match(fixtureHost, /^[a-z0-9.:-]+$/i);
  await admin.query("CREATE USER ?@? IDENTIFIED BY ?", [user, fixtureHost, dbPassword]);
  granted = true;
  await admin.query("GRANT ALL ON ??.* TO ?@?", [database, user, fixtureHost]);
  cx = await mysql.createConnection({ uri: target.href, multipleStatements: true });
  // Exercise the actual upgrade with an existing row under the old global unique index.
  const folder = path.join(root, "prisma/migrations");
  let legacyProject;
  let legacyCommitment;
  for (const dir of fs
    .readdirSync(folder, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()) {
    if (dir === "20261112030000_session_and_mail_identity") {
      await cx.query(
        "INSERT INTO mail_messages (user_id,account_id,message_id,from_address,received_at,updated_at) VALUES (99,99,'fixture-legacy','fixture@example.invalid',NOW(),NOW())",
      );
    }
    if (dir === "20261211010000_project_location_review") {
      const [customer] = await cx.query("INSERT INTO customers (user_id,customer_name,updated_at) VALUES (99,'Fixture legacy project owner',NOW())");
      const [project] = await cx.query("INSERT INTO procurement_projects (customer_id,title,locations,created_by) VALUES (?,'Fixture legacy project',?,99)",
        [customer.insertId, JSON.stringify([{ country: "Thailand", basis: "Fixture original buyer confirmation" }])]);
      legacyProject = { id: project.insertId, customerId: customer.insertId };
    }
    if (dir === "20261211021500_matter_delivery_evidence") {
      const [matter] = await cx.query(`INSERT INTO sales_matters
        (customer_id,project_id,title,summary,assignee_id,received_at) VALUES (?,?,'Fixture legacy purchase','Fixture existing commitment',99,NOW())`,
      [legacyProject.customerId, legacyProject.id]);
      const [activity] = await cx.query(`INSERT INTO sales_matter_activities
        (matter_id,actor_id,kind,occurred_at,note) VALUES (?,99,'follow',NOW(),'Fixture old manual completion')`, [matter.insertId]);
      const [action] = await cx.query(`INSERT INTO sales_matter_actions
        (matter_id,kind,title,wait_for,due_at,original_due_at,completed_by_id)
        VALUES (?,'对客承诺','Send legacy quotation','我方',NOW(),NOW(),?)`, [matter.insertId, activity.insertId]);
      legacyCommitment = { matterId: matter.insertId, activityId: activity.insertId, actionId: action.insertId };
    }
    await cx.query(fs.readFileSync(path.join(folder, dir, "migration.sql"), "utf8"));
  }
  assert.equal(
    (await cx.query("SELECT COUNT(*) AS n FROM mail_messages WHERE message_id='fixture-legacy'"))[0][0].n,
    1,
  );
  const indexes = (await cx.query("SHOW INDEX FROM mail_messages"))[0];
  assert.deepEqual(
    indexes
      .filter((i) => i.Key_name === "uk_mail_account_message" && !i.Non_unique)
      .sort((a, b) => a.Seq_in_index - b.Seq_in_index)
      .map((i) => i.Column_name),
    ["account_id", "message_id"],
  );
  assert(!indexes.some((i) => i.Key_name === "uk_message_id"));
  const [[legacy]] = await cx.query(`SELECT delivery_at,date_header,attachment_count,source_archive_generation,is_thread_reply,attachment_details
    FROM mail_messages WHERE message_id='fixture-legacy'`);
  assert.deepEqual(Object.values(legacy), [null, null, null, null, null, null]);
  assert.ok(legacyProject);
  const [[storedProject]] = await cx.query("SELECT locations,locations_reviewed_at FROM procurement_projects WHERE id=?", [legacyProject.id]);
  assert.deepEqual(storedProject.locations, [{ country: "Thailand", basis: "Fixture original buyer confirmation" }]);
  assert.equal(storedProject.locations_reviewed_at, null);
  const [[storedCommitment]] = await cx.query(`SELECT a.completed_by_id,a.opened_at,e.note,e.delivery_evidence_key,e.delivery_file,
    e.mail_feedback_key,e.feedback_delivery_key
    FROM sales_matter_actions a JOIN sales_matter_activities e ON e.id=a.completed_by_id WHERE a.id=?`, [legacyCommitment.actionId]);
  assert.equal(Number(storedCommitment.completed_by_id), legacyCommitment.activityId);
  assert.equal(storedCommitment.note, "Fixture old manual completion");
  assert.deepEqual([storedCommitment.opened_at, storedCommitment.delivery_evidence_key, storedCommitment.delivery_file], [null, null, null]);
  assert.deepEqual([storedCommitment.mail_feedback_key, storedCommitment.feedback_delivery_key], [null, null]);
  await cx.query("DELETE FROM sales_matter_actions WHERE id=?", [legacyCommitment.actionId]);
  await cx.query("DELETE FROM sales_matter_activities WHERE id=?", [legacyCommitment.activityId]);
  await cx.query("DELETE FROM sales_matters WHERE id=?", [legacyCommitment.matterId]);
  await cx.query("DELETE FROM procurement_projects WHERE id=?", [legacyProject.id]);
  await cx.query("DELETE FROM customers WHERE id=?", [legacyProject.customerId]);
  passed("delivery migration retains old completed commitments without fabricating sent file evidence");
  passed("customer receipt migration preserves historical activities and action completions without assigning receipt evidence");
  passed("project location review migration retains existing established countries and their evidence");
  passed("migration preserves existing mail and installs mailbox-scoped uniqueness");
  const fixtureEnv = {
    CRM_IMAP_ALLOWED_ENDPOINTS: Array.from({ length: 5 }, (_, i) => "192.0.2." + (i + 1) + ":993").join(","),
    MAIL_AI_PROVIDER: "deepseek",
    MAIL_AI_MODEL: "fixture-chat",
    MAIL_AI_API_KEY: "",
    OPENAI_API_KEY: "",
    DEEPSEEK_API_KEY: "",
    MAIL_AI_BASE_URL: "http://127.0.0.1:1",
    DATABASE_URL: target.href,
    JWT_SECRET: secret(),
    JWT_ADMIN_SECRET: secret(),
    MAIL_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
  };
  Object.assign(fixtureEnv, {
    MAIL_REVIEW_PUBLIC_BOXES: "info@staff.example.invalid,info@primary.example.invalid",
    MAIL_REVIEW_SALES_BOXES: "repone@staff.example.invalid,reptwo@staff.example.invalid,former@staff.example.invalid",
    MAIL_REVIEW_ACTIVE_SALES_BOXES:
      "repone@staff.example.invalid,reptwo@staff.example.invalid,audit-sales@example.invalid,priority-rep@priority.invalid,associate@staff-fixture.invalid",
    MAIL_REVIEW_HISTORICAL_SALES_BOXES: "former@staff.example.invalid",
    CRM_SALES_PROJECT_MARKETS: JSON.stringify({ VN: ["associate@staff-fixture.invalid", "former@staff.example.invalid"] }),
  });
  Object.assign(process.env, fixtureEnv);
  ({ prisma: db } = await import("../../../src/lib/prisma.ts"));
  const { openReviewDatabase } = await import("../../../src/lib/customer-mail/store.ts");
  const readConnection = await openReviewDatabase();
  const oldZone = process.env.TZ;
  try {
    for (const zone of ["UTC", "Asia/Shanghai", "America/New_York"]) {
      process.env.TZ = zone;
      for (const instant of ["2024-02-29T15:59:59.999Z", "2024-02-29T16:00:00.000Z",
        "2024-11-03T05:30:00.000Z", "2024-11-03T06:30:00.000Z"]) {
        const date = new Date(instant);
        const expected = instant.replace("T", " ").slice(0, -1);
        // Test writing and reading independently so inverse timezone errors cannot cancel.
        const [[mysql]] = await readConnection.query("SELECT CAST(? AS CHAR) written, CAST(? AS DATETIME(3)) received", [date, expected]);
        const [orm] = await db.$queryRaw`SELECT CAST(${date} AS CHAR) written, CAST(${expected} AS DATETIME(3)) received`;
        for (const row of [mysql, orm]) {
          assert.equal(Date.parse(row.written.replace(" ", "T") + "Z"), +date, zone);
          assert.equal(row.received.toISOString(), instant, zone);
        }
      }
    }
  } finally {
    if (oldZone === undefined) delete process.env.TZ;
    else process.env.TZ = oldZone;
    await readConnection.end();
  }
  passed("both database clients read and write UTC instants across Shanghai midnight and the DST fold");
  const pwd = secret(),
    passwordHash = await hash(pwd, 4);
  const makeUser = (username, role) =>
    db.user.create({ data: { username, email: username + "@example.invalid", passwordHash, role } });
  const sales = await makeUser("audit-sales", "user"),
    operator = await makeUser("audit-admin", "admin"),
    other = await makeUser("other-admin", "admin");
  fixtureEnv.WEBSITE_LEAD_INGEST_TOKEN = secret();
  fixtureEnv.WEBSITE_LEAD_OWNER_USER_ID = String(sales.id);
  const bindingFile = path.join(workspace, "wecom-members.json");
  const memberMap = Object.fromEntries(["one", "two", "three"].map(name => [name, { userId: String(sales.id), name }]));
  fs.writeFileSync(bindingFile, JSON.stringify(memberMap));
  Object.assign(fixtureEnv, { CRM_WECOM_MEMBERS: bindingFile, CRM_WECOM_CORP_ID: "wwfixture", CRM_WECOM_AGENT_ID: "1" });
  const sock = net.createServer();
  sock.listen(0, "127.0.0.1");
  await once(sock, "listening");
  const port = sock.address().port;
  await new Promise((resolve) => sock.close(resolve));
  const origin = "http://127.0.0.1:" + port;
  child = spawn(
    process.execPath,
    [path.join(root, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      cwd: workspace,
      stdio: "ignore",
      env: { PATH: process.env.PATH, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", ...fixtureEnv },
    },
  );
  childExit = once(child, "exit");
  async function timedFetch(url, options) {
    const start = performance.now();
    const result = await fetch(origin + url, options);
    if (process.env.CRM_CORE_BENCHMARK === "1" && options.method !== "GET" && result.ok) {
      const path = url.split("?")[0].replace(/\/\d+(?=\/|$)/g, "/[id]");
      console.log("CRM_ACTION", options.method, path, result.status, (performance.now() - start).toFixed(2));
    }
    return result;
  }
  const api = (url, cookie = "", method = "GET", body) =>
    timedFetch(url, {
      method,
      redirect: "manual",
      headers: { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break;
    try {
      if ((await api("/login")).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(100);
  }
  assert(ready, "build must be ready");
  const qr = await api("/api/auth/wecom");
  assert.equal(new URL(qr.headers.get("location")).hostname, "login.work.weixin.qq.com");
  assert.match(qr.headers.getSetCookie()[0], /__Host-crm_wecom_state=/);
  assert.equal((await api("/api/auth/wecom/callback?code=unused&state=wrong")).status, 400);
  const { createUserToken } = await import("../../../src/lib/auth.ts");
  const sessions = new Map();
  for (const memberId of Object.keys(memberMap)) {
    const token = await createUserToken({ userId: String(sales.id), role: "user", username: sales.username,
      email: sales.email, sessionVersion: sales.sessionVersion, wecomMemberId: memberId });
    const cookie = "crm_user_token=" + token;
    sessions.set(memberId, cookie);
    assert.equal((await api("/dashboard", cookie)).status, 200);
    const result = await api("/api/customers", cookie, "POST", { customerName: "wecom fixture " + memberId });
    assert.equal(result.status, 200);
    const record = (await result.json()).data.id;
    assert.equal((await api("/api/customers/" + record, cookie, "DELETE")).status, 200);
  }
  const auditEvents = fs.readFileSync(path.join(workspace, "wecom-operations.jsonl"), "utf8").trim().split("\n").map(row => JSON.parse(row));
  for (const memberId of Object.keys(memberMap)) {
    const writes = auditEvents.filter(e => e.memberId === memberId && e.phase === "start");
    assert.equal(writes.length, 2);
    assert(writes.every(w => auditEvents.some(e => e.event === w.event && e.phase === "finish" && e.status === 200)));
  }
  delete memberMap.two;
  fs.writeFileSync(bindingFile, JSON.stringify(memberMap));
  assert.equal((await api("/api/auth/session",sessions.get("two"))).status, 401);
  assert.equal((await api("/api/auth/session",sessions.get("three"))).status, 200);
  passed("shared WeCom sessions retain member attribution on successful writes and revoke independently");
  async function login(who) {
    const r = await api(who.role === "admin" ? "/api/admin/auth/login" : "/api/auth/login", "", "POST", {
      username: who.username,
      password: pwd,
    });
    assert.equal(r.status, 200);
    return r.headers.getSetCookie()[0].split(";")[0];
  }
  for (const [who, route] of [
    [sales, "/api/admin/auth/login"],
    [operator, "/api/auth/login"],
  ]) {
    const r = await api(route, "", "POST", { username: who.username, password: pwd });
    assert(!r.ok);
    assert.equal(r.headers.getSetCookie().length, 0);
  }
  passed("password endpoints reject accounts in the wrong role");
  const { verifyWecomGateway } = await import("./wecom-gateway-fixture.mjs");
  await verifyWecomGateway({ root, fixtureEnv, port, sessions, credentials: { username: sales.username, password: pwd } });
  passed("public gateway supports password and WeCom sessions while isolating admin routes");
  const adminCookie = await login(operator);
  for (const [who, resource, view] of [
    [sales, "/api/mail/accounts", "/dashboard/mail/settings"],
    [other, "/api/admin/users", "/console/users"],
  ]) {
    const old = await login(who);
    assert.equal((await api(resource, old)).status, 200);
    assert.equal((await api(view, old)).status, 200);
    const status = "/api/admin/users/" + who.id + "/status";
    assert.equal((await api(status, adminCookie, "PUT", { status: 0 })).status, 200);
    const disabled = await api(who.role === "admin" ? "/api/admin/auth/login" : "/api/auth/login", "", "POST", {
      username: who.username,
      password: pwd,
    });
    assert(!disabled.ok);
    assert.equal(disabled.headers.getSetCookie().length, 0);
    assert.equal((await api(resource, old)).status, 401);
    assert.equal((await api(view, old)).status, 307);
    assert.equal((await api(who.role === "admin" ? "/api/admin/auth/session" : "/api/auth/session", old)).status, 401);
    assert.equal((await api(status, adminCookie, "PUT", { status: 1 })).status, 200);
    assert.equal((await api(resource, old)).status, 401);
    assert.equal((await api(resource, await login(who))).status, 200);
    passed(who.role + " API, session and page block revoked cookie; re-enable requires new login");
  }
  const cookie = await login(sales),
    cred = secret(),
    replacement = secret();
  const form = {
    leadId: "00000000-0000-4000-8000-000000000007",
    name: "Fixture Visitor",
    email: "visitor@fixture.invalid",
    message: "Please quote the fixture assembly equipment.",
    source: "staff.example.invalid",
    siteKey: "staff.example.invalid",
  };
  const submit = () =>
    timedFetch("/api/integrations/website/leads", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + fixtureEnv.WEBSITE_LEAD_INGEST_TOKEN },
      body: JSON.stringify(form),
    });
  assert.equal((await api("/api/integrations/website/leads", "", "POST", form)).status, 401);
  assert.equal((await submit()).status, 201);
  assert.equal((await submit()).status, 200);
  const received = (await (await api("/api/website-leads", cookie)).json()).data.list;
  assert.equal(received.filter((lead) => lead.email === form.email).length, 1);
  passed("website inquiry intake, deduplicated retry and the signed-in owner's review list");
  const owner = await db.user.create({
    data: { username: "fixture-manager", email: "manager@example.invalid", passwordHash, teamRole: "owner" },
  });
  const former = await db.user.create({
    data: { username: "fixture-historical", email: "former@staff.example.invalid", passwordHash },
  });
  const oldCustomer = await db.customer.create({
    data: { userId: former.id, ownerId: former.id, customerName: "Historical fixture" },
  });
  const managerCookie = await login(owner);
  const options = (await (await api("/api/team/options", managerCookie)).json()).data.users;
  assert.equal(options.find((u) => u.id === String(former.id)).canOwn, false);
  assert.equal(
    (await api("/api/customers", managerCookie, "POST", { customerName: "Denied fixture", ownerId: String(former.id) }))
      .status,
    400,
  );
  assert.equal(
    (await api("/api/customers/" + oldCustomer.id, managerCookie, "PUT", { remark: "fixture history retained" }))
      .status,
    200,
  );
  assert.equal((await db.customer.findUniqueOrThrow({ where: { id: oldCustomer.id } })).ownerId, former.id);
  const website = await import("../../../src/lib/website-leads.ts");
  const archivedInquiry = await website.ingestWebsiteLead(db, former.id, {
    ...form,
    leadId: "00000000-0000-4000-8000-000000000008",
  });
  await website.reviewWebsiteLead(db, BigInt(archivedInquiry.id), former.id, {
    operationKey: "qualification-historic",
    expectedReviewerId: String(former.id),
    expectedVersion: 0,
    outcome: "qualified",
    reason: "Verified synthetic fixture",
  });
  const common = {
    expectedReviewerId: String(former.id),
    expectedVersion: 1,
    confirmIdentity: true,
    identityEvidence: "Fixture identity verified",
  };
  const convert = "/api/website-leads/" + archivedInquiry.id + "/customer",
    historicCookie = await login(former);
  const blockedCreation = await api(convert, historicCookie, "POST", {
    ...common,
    mode: "create",
    operationKey: "historic-create",
    companyName: "Fixture new company",
    contactName: "Fixture contact",
    email: "another@fixture.invalid",
    phone: "",
  });
  assert.equal(blockedCreation.status, 403);
  assert.equal((await blockedCreation.json()).error, "historical_owner");
  assert.equal(
    (
      await api(convert, historicCookie, "POST", {
        ...common,
        mode: "link",
        operationKey: "historic-link",
        customerId: String(oldCustomer.id),
      })
    ).status,
    200,
  );
  passed("historical owner is retained on edits and excluded from new customer assignments");
  const fixture = await (await import("./projection-fixture.mjs")).projectFixture({ db, owner, sales, passed });
  if (process.env.CRM_CORE_BENCHMARK === "external-stubs") {
    const { benchmarkFinalMethods } = await import("./benchmark-final-methods.mjs");
    await benchmarkFinalMethods({ db, root, fixtureEnv, owner, managerCookie, sales, salesCookie: cookie });
    return;
  }
  if (process.env.CRM_CORE_BENCHMARK === "1") {
    const { benchmarkSystem } = await import("./benchmark-system.mjs");
    await benchmarkSystem({ origin, fixture, managerCookie, adminCookie, salesCookie: cookie, websiteToken: fixtureEnv.WEBSITE_LEAD_INGEST_TOKEN, db });
  }
  const { verifyProcurementProjectFixture } = await import("./procurement-project-fixture.mjs");
  await verifyProcurementProjectFixture({ db, owner, sales, api, managerCookie, salesCookie: cookie, login, passed });
  await (
    await import("./verify-ui-clicks.mjs")
  ).verifyUiClicks({ origin, fixture, owner, sales, operator, pwd, db, passed });
  const { readInquiryReviews, readManualReviews } = await import("../../../src/lib/customer-mail/reviewed-inquiries.ts");
  const firstReview = fixture.daily.platform.review;
  const { platform, ai } = await readInquiryReviews(owner.id);
  const reviews = [firstReview, ...platform.map(p => p.decision)
    .filter(d => d.seal !== firstReview.seal && ai.has(d.seal)).slice(0, 2)];
  assert.equal(new Set(reviews.map(r => r.seal)).size, 3);
  for (const [index, { mkey, seal }] of reviews.entries()) {
    // A fresh seal for each race. Different notes distinguish winners even when actions coincide.
    const attempts = Array.from({ length: index + 2 }, (_, i) => ({
      mkey, seal, action: (i + index) % 2 ? "exclude" : "include", note: "Concurrent fixture " + i,
    }));
    const submit = data => api("/api/inquiry-reviews", managerCookie, "POST", data);
    const results = await Promise.all(attempts.map(submit));
    const successes = results.flatMap((r, i) => r.status === 200 ? [i] : []);
    assert.equal(successes.length, 1);
    for (const [i, result] of results.entries()) assert.equal(result.status, i === successes[0] ? 200 : 409);
    const winner = attempts[successes[0]];
    const readWinner = async () => (await readManualReviews(owner.id)).mail.get(seal);
    assert.deepEqual(await readWinner(), { ...winner, owner: String(owner.id) });
    const replays = await Promise.all([...attempts].reverse().map(submit));
    assert.ok(replays.every(r => r.status === 409));
    assert.deepEqual(await readWinner(), { ...winner, owner: String(owner.id) });
  }
  passed("2/3/4 concurrent HTTP reviews persist one complete winner, every replay returns 409");
  const { verifyOperatorForwardFixture } = await import("./operator-forward-fixture.mjs");
  await verifyOperatorForwardFixture({ db, origin, accountId: fixture.inboxBox, owner, sales, api, managerCookie,
    salesCookie: cookie, login, passed });
  const { decrypt } = await import("../../../src/lib/crypto.ts");
  async function addBox(label) {
    const r = await api("/api/mail/accounts", cookie, "POST", {
      email: label + "@example.invalid",
      imapHost: "192.0.2.1",
      password: cred,
    });
    assert.equal(r.status, 200);
    return BigInt((await r.json()).data.id);
  }
  const box = await addBox("box-a"),
    second = await addBox("box-b");
  const readBox = (id) => db.mailAccount.findUniqueOrThrow({ where: { id } });
  const edit = (patch) => api("/api/mail/accounts/" + box, cookie, "PUT", patch);
  const before = await readBox(box);
  for (const patch of [
    { imapHost: "192.0.2.2" },
    { email: "new@example.invalid" },
    { imapPort: 1143 },
    { imapSecure: false },
  ]) {
    assert.equal((await edit(patch)).status, 400);
    assert.deepEqual(await readBox(box), before);
  }
  assert.equal((await edit({ imapHost: "192.0.2.1" })).status, 200);
  assert.equal((await readBox(box)).password, before.password);
  await db.mailAccount.update({ where: { id: box }, data: { lastSyncUid: 500, uidValidity: 1n } });
  assert.equal((await edit({ imapHost: "192.0.2.2", password: replacement })).status, 200);
  const changed = await readBox(box);
  assert.equal(changed.imapHost, "192.0.2.2");
  assert.equal(decrypt(changed.password), replacement);
  assert.equal(changed.lastSyncUid, 0);
  assert.equal(changed.uidValidity, null);
  passed("all four endpoint changes reject missing credentials; explicit replacement resets cursor");

  let generation = 2n,
    rows = [],
    poison = false;
  const ranges = [];
  // No real socket: only substitute IMAP I/O, retain real parser, persistence and cursor commit.
  Object.assign(ImapFlow.prototype, {
    async connect() {
      const expected = this.options.host === "192.0.2.2" ? replacement : cred;
      assert(this.options.host === "192.0.2.2" || this.options.host === "192.0.2.1");
      assert(this.options.auth.pass === expected, "IMAP must receive only the credential bound to its endpoint");
      this.mailbox = { exists: rows.length, uidNext: (rows.at(-1)?.uid || 0) + 1, uidValidity: generation };
    },
    async getMailboxLock() {
      return { release() {} };
    },
    async logout() {},
    async *fetch(range, query, options) {
      const [lo, hi] = range.split(":").map(Number);
      ranges.push([range, !!options?.uid]);
      for (const [i, row] of rows.entries()) {
        const n = options?.uid ? row.uid : i + 1;
        if (n < lo || n > hi) continue;
        yield {
          uid: row.uid,
          internalDate: new Date("2026-01-02T01:02:03Z"),
          source: poison
            ? undefined
            : Buffer.from(
                "Message-ID: <" +
                  row.mid +
                  "@fixture.invalid>\r\nFrom: buyer@example.invalid\r\nTo: recipient@example.invalid\r\nSubject: Test enquiry\r\nDate: Thu, 1 Jan 2026 08:00:00 -0800\r\n" +
                  (row.mid === "both" ? [
                    'Content-Type: multipart/mixed; boundary="fixture-parts"', "",
                    "--fixture-parts", "Content-Type: text/plain", "", "Please quote.",
                    "--fixture-parts", "Content-Type: text/csv", 'Content-Disposition: attachment; filename="spec.csv"',
                    "", "part,count\r\nframe,5",
                    "--fixture-parts", "Content-Type: text/plain", 'Content-Disposition: attachment; filename="bad.txt"',
                    "Content-Transfer-Encoding: base64", "", "/w==",
                    "--fixture-parts", "Content-Type: application/pdf", 'Content-Disposition: attachment; filename="cad-spec.pdf"',
                    "", "Synthetic PDF placeholder", "--fixture-parts--", "",
                  ].join("\r\n") : "\r\nPlease quote."),
              ),
        };
      }
    },
  });
  const { createMailSyncJob, startMailSyncJob } = await import("../../../src/lib/imap/sync.ts");
  async function sync(accountId, fullSync = false, expected = "success", incrementalOnly = false) {
    const start = performance.now();
    const j = await createMailSyncJob({ userId: sales.id, accountId, fullSync, incrementalOnly });
    assert.equal(j.reused, false);
    const id = BigInt(j.job.id);
    await startMailSyncJob(id);
    const ended = await db.mailSyncJob.findUniqueOrThrow({ where: { id } });
    assert.equal(ended.status, expected, ended.errorMessage);
    if (process.env.CRM_CORE_BENCHMARK === "1") {
      console.log("CRM_SYNC", ended.fetchMode, expected, ended.savedCount, (performance.now() - start).toFixed(2));
    }
    return ended;
  }
  rows = [{ uid: 1, mid: "both" }];
  for (const id of [box, second]) {
    assert.equal((await sync(id)).savedCount, 1);
    assert.equal((await sync(id, true)).deduplicatedCount, 1);
    assert.equal(await db.mailMessage.count({ where: { accountId: id } }), 1);
  }
  assert.equal(await db.mailMessage.count({ where: { messageId: "<both@fixture.invalid>" } }), 2);
  const collected = await db.mailMessage.findFirstOrThrow({ where: { accountId: box, messageId: "<both@fixture.invalid>" } });
  assert.equal(collected.deliveryAt.toISOString(), "2026-01-02T01:02:03.000Z");
  assert.equal(collected.receivedAt.toISOString(), "2026-01-01T16:00:00.000Z");
  assert.equal(collected.dateHeader, "Thu, 1 Jan 2026 08:00:00 -0800");
  assert.equal(collected.attachmentCount, 3);
  assert.deepEqual(collected.attachmentDetails.map(item => [item.name, item.status]), [
    ["spec.csv", "preview"], ["bad.txt", "decode_failed"], ["cad-spec.pdf", "unsupported"],
  ]);
  assert.match(collected.attachmentDetails[0].preview, /frame,5/);
  const originalDetails = await api(`/dashboard/mail/evidence?source=inbox&id=${collected.id}&account=${box}&generation=${collected.sourceArchiveGeneration}`, cookie);
  assert.equal(originalDetails.status, 200);
  const detailHtml = (await originalDetails.text()).replaceAll("<!-- -->", "");
  assert.match(detailHtml, /bad\.txt · 文字提取失败/);
  assert.match(detailHtml, /spec\.csv · 文字预览可查看/);
  assert.match(detailHtml, /Please quote\./);
  const restricted = await api(`/api/mail/messages/${collected.id}`, managerCookie);
  assert.equal(restricted.status, 404);
  assert.match(detailHtml, /翻译成中文/);
  const mailRef = { source: "inbox", id: String(collected.id), account: String(box),
    generation: collected.sourceArchiveGeneration, part: 0 };
  const translate = (session, override) => api("/api/mail/translate", session, "POST", { ...mailRef, ...override });
  assert.equal((await translate("")).status, 401);
  assert.equal((await translate(managerCookie)).status, 404);
  assert.equal((await translate(cookie, { generation: mailRef.generation + 1 })).status, 404);
  assert.equal((await translate(cookie, { body: "untrusted extra text" })).status, 400);
  assert.equal((await translate(cookie)).status, 503);
  assert.match(detailHtml, /AI 审查/);
  const reviewMail = (session, override) => api("/api/mail/review", session, "POST", { ...mailRef, part: undefined, ...override });
  assert.equal((await reviewMail("")).status, 401);
  assert.equal((await reviewMail(managerCookie)).status, 404);
  assert.equal((await reviewMail(cookie, { generation: mailRef.generation + 1 })).status, 404);
  assert.equal((await reviewMail(cookie, { body: "user prompt" })).status, 400);
  assert.equal((await reviewMail(cookie)).status, 503);
  passed("mail review accepts only the current original for this authenticated mailbox owner");
  passed("only the current mailbox owner can request on-demand translation of a stored original");
  passed("attachment preview and decode failures survive collection and replay in a scoped original without failing the message");
  passed("two inboxes persist the same Message-ID independently; replay creates no third copy");
  await db.mailAccount.update({ where: { id: box }, data: { uidValidity: 1n, lastSyncUid: 500 } });
  rows = Array.from({ length: 12 }, (_, i) => ({ uid: i + 1, mid: "rebuilt-" + i }));
  ranges.length = 0;
  await sync(box, false, "failed", true);
  assert.deepEqual(ranges, []);
  assert.equal((await readBox(box)).lastSyncUid, 500);
  passed("incremental-only integration never launches a historical rescan on generation mismatch");
  let job = await sync(box);
  assert.equal(job.fetchMode, "initial");
  assert.equal(job.savedCount, 12);
  assert.deepEqual(ranges, [
    ["1:10", false],
    ["11:12", false],
  ]);
  assert.equal((await readBox(box)).lastSyncUid, 12);
  assert.equal((await readBox(box)).uidValidity, 2n);
  ranges.length = 0;
  rows.push({ uid: 13, mid: "next" });
  job = await sync(box, false, "success", true);
  assert.equal(job.savedCount, 1);
  assert.deepEqual(ranges, [["13:13", true]]);
  generation = 3n;
  poison = true;
  await sync(box, false, "failed");
  assert.equal((await readBox(box)).uidValidity, 2n);
  assert.equal((await readBox(box)).lastSyncUid, 13);
  poison = false;
  rows = [];
  await sync(box);
  assert.equal((await readBox(box)).uidValidity, 3n);
  assert.equal((await readBox(box)).lastSyncUid, 0);
  await db.mailAccount.update({ where: { id: box }, data: { lastSyncUid: 900, uidValidity: null } });
  rows = [{ uid: 1, mid: "legacy-rescan" }];
  assert.equal((await sync(box)).savedCount, 1);
  assert.equal((await readBox(box)).lastSyncUid, 1);
  passed(
    "rebuilt/legacy/empty mailbox recovers; same generation stays incremental; failed scan preserves previous cursor",
  );
  await (await import("./historical-workflow-fixture.mjs")).verifyHistoricalWorkflows({ api, cookie, db, box, userId: sales.id, passed });
  await (await import("./dossier-handoff-fixture.mjs")).verifyDossierHandoff({db, owner, sales, former, api, login, origin, passed});
  await (await import("./first-contact-fixture.mjs")).firstContactFixture({db,owner,sales,former,api,login,origin,passed});
  await (await import("./sales-mail-fixture.mjs")).verifySalesMail({db, sales, owner, passwordHash, cred, passed, origin, managerCookie, salesCookie: cookie});
  const archiveAccount = await readBox(await addBox("archive-attachment-evidence"));
  const { syncFolder } = await import("../../sync-mail-folders.mjs");
  const { attachmentPdf } = await import("./pdf-attachment-fixture.mjs");
  const { readAttachmentPdfInCandidateSandbox } = await import("../../attachment-pdf-preview.mjs");
  const attachmentText = Buffer.from("Project site country: Vietnam");
  const encodedText = Buffer.from(attachmentText.toString("base64"));
  const pdfBytes = attachmentPdf();
  const archiveFolder = { path: "INBOX" };
  const archiveSlice = { validity: 81n, uids: [107, 108] };
  const longPrefix = "Panel dimensions ".repeat(31).slice(0, 512);
  const fullSubject = longPrefix + "and installation schedule";
  const fetches = [];
  let folderReleased = 0;
  let attachmentRecovered = false;
  let incorrectPhysicalSource = false;
  const archiveTransport = {
    mailbox: { uidValidity: archiveSlice.validity },
    async getMailboxLock(selected, options) {
      assert.equal(selected, archiveFolder.path);
      assert.equal(options.readOnly, true);
      return { release: () => folderReleased++ };
    },
    async fetchAll(uids, query, options) {
      assert.equal(options.uid, true);
      if (!query.bodyStructure) {
        assert.deepEqual(query.bodyParts, ["1"]);
        return uids.map(uid => ({ uid, bodyParts: new Map([["1", Buffer.from(Number(uid) === 107
          ? "Please see the instal \r\nlation brief." : "Please see the installation brief.")]]) }));
      }
      // Initial collection needs the original subject. Attachment-only retries do not.
      if (!fetches.length) assert.deepEqual(query.headers, ["date", "references", "subject"]);
      else assert.equal(query.headers, undefined);
      return uids.map(uid => ({
        uid, envelope: {
          messageId: incorrectPhysicalSource && uid === 108 ? "<other-message@example.invalid>" : `<archived-scope-${uid}@example.invalid>`,
          subject: Number(uid) === 107 ? longPrefix : "New installation specifications",
          from: [{ address: "installation-buyer@example.invalid" }], to: [{ address: archiveAccount.email }],
        },
        headers: Buffer.from("Date: Thu, 1 Jan 2026 08:00:00 -0800\r\nReferences:\r\n <prior@example.invalid>\r\nSubject: " + fullSubject + "\r\n"),
        internalDate: new Date("2026-01-02T01:02:03Z"),
        bodyStructure: {
          type: "multipart/mixed", childNodes: [
            { part: "1", type: "text/plain", parameters: Number(uid) === 107 ? { format: "flowed", delsp: "yes" } : {} },
            { part: "2", type: "text/plain", disposition: "attachment", dispositionParameters: { filename: "scope.txt" },
              encoding: "base64", size: encodedText.length },
            { part: "3", type: "application/pdf", disposition: "attachment", dispositionParameters: { filename: "layout.pdf" },
              size: pdfBytes.length },
          ],
        },
      }));
    },
    async fetchOne(uid, query, options) {
      assert.equal(options.uid, true);
      assert.deepEqual(query, { uid: true, bodyParts: [
        { key: "2", maxLength: encodedText.length + 3 },
        ...(fetches.length < 2 ? [{ key: "3", maxLength: pdfBytes.length + 3 }] : []),
      ] });
      fetches.push(uid);
      const bodyParts = new Map([["3", Buffer.concat([pdfBytes, Buffer.from("\r\n")])]]);
      if (uid !== "108" || attachmentRecovered) bodyParts.set("2", encodedText);
      return { uid: Number(uid), bodyParts };
    },
  };
  await syncFolder(archiveTransport, archiveAccount, archiveFolder, archiveSlice, readAttachmentPdfInCandidateSandbox);
  const archivedScope = await db.mailFolderMessage.findMany({
    where: { accountId: archiveAccount.id, validity: archiveSlice.validity }, orderBy: { uid: "asc" },
  });
  assert.deepEqual(archivedScope.map(mail => mail.attachmentDetails.map(detail => detail.status)),
    [["preview", "preview"], ["fetch_failed", "preview"]]);
  assert.equal(archivedScope[0].attachmentDetails[0].preview, attachmentText.toString());
  assert.equal(archivedScope[0].recipients.threadReply, true);
  assert.deepEqual(archivedScope.map(mail => mail.subject), [fullSubject, "New installation specifications"]);
  assert.equal(archivedScope[0].text, "Please see the installation brief.");
  const inboxScope = await db.mailMessage.findMany({ where: { accountId: archiveAccount.id }, orderBy: { uid: "asc" } });
  assert.equal(inboxScope.length, 2);
  assert.equal(inboxScope[0].subject, fullSubject);
  assert.deepEqual(inboxScope.map(mail => mail.attachmentDetails), archivedScope.map(mail => mail.attachmentDetails));
  assert.ok(inboxScope.every(mail => mail.isThreadReply && mail.textContent.includes("installation brief")));
  await syncFolder(archiveTransport, archiveAccount, archiveFolder, archiveSlice, readAttachmentPdfInCandidateSandbox);
  assert.deepEqual(fetches, ["107", "108"]);
  assert.equal(folderReleased, 2);
  const archiveHref = `/dashboard/mail/archive?id=${archivedScope[0].id}`;
  const mine = await api(archiveHref, cookie);
  assert.equal(mine.status, 200);
  const archiveHtml = await mine.text();
  assert.match(archiveHtml, /Project site country: Vietnam/);
  assert.match(archiveHtml, /Project drawing revision 2/);
  const otherArchive = await api(archiveHref, managerCookie);
  assert.equal(otherArchive.status, 404);
  const missingPart = await api(`/dashboard/mail/archive?id=${archivedScope[1].id}`, cookie);
  assert.match(await missingPart.text(), /未能完整取回文件内容/);
  passed("read-only archive collection stores scoped text evidence, preserves reply lineage, records failed parts and skips replay fetches");
  const { backfillArchiveAttachmentPreviews } = await import("../../backfill-archive-attachment-previews.mjs");
  const recover = (...ids) => backfillArchiveAttachmentPreviews(db, archiveTransport, archiveAccount, ids, readAttachmentPdfInCandidateSandbox);
  const recoverId = archivedScope[1].id;
  const storedArchive = () => db.mailFolderMessage.findUniqueOrThrow({ where: { id: recoverId } });
  const storedInbox = () => db.mailMessage.findUniqueOrThrow({ where: { id: inboxScope[1].id } });
  const originalArchive = await storedArchive();
  const originalInbox = await storedInbox();
  const matches = status => [{ id: String(recoverId), status }];
  await assert.rejects(recover(recoverId, recoverId), /scope/);
  await assert.rejects(recover(100000000n), /scope/);
  archiveTransport.mailbox.uidValidity = 82n;
  assert.deepEqual(await recover(recoverId), matches("source_pending"));
  archiveTransport.mailbox.uidValidity = archiveSlice.validity;
  incorrectPhysicalSource = true;
  assert.deepEqual(await recover(recoverId), matches("source_pending"));
  incorrectPhysicalSource = false;
  assert.deepEqual(fetches, ["107", "108"]);
  assert.deepEqual(await storedArchive(), originalArchive);
  assert.deepEqual(await storedInbox(), originalInbox);
  assert.deepEqual(await recover(recoverId), matches("fetch_pending"));
  attachmentRecovered = true;
  assert.deepEqual(await recover(recoverId), matches("updated"));
  const recovered = await storedArchive();
  assert.deepEqual(recovered, { ...originalArchive, attachmentDetails: [
    { ...originalArchive.attachmentDetails[0], status: "preview", preview: attachmentText.toString() },
    originalArchive.attachmentDetails[1],
  ] });
  assert.deepEqual(await storedInbox(), { ...originalInbox, attachmentDetails: recovered.attachmentDetails });
  assert.deepEqual(await recover(recoverId), matches("unchanged"));
  assert.deepEqual(fetches, ["107", "108", "108", "108"]);
  assert.match(await (await api(`/dashboard/mail/archive?id=${recoverId}`, cookie)).text(), /Project site country: Vietnam/);
  passed("targeted attachment backfill verifies folder generation and physical original, repairs both exact copies and preserves full mail rows on replay");
  {
    const { backfillReplyHeaders } = await import("../../backfill-reply-headers.mjs");
    const current = await db.mailAccount.update({ where:{id:archiveAccount.id},data:{uidValidity:archiveSlice.validity} });
    const original = await storedArchive(), parentId = "<prior@example.invalid>";
    const client = {
      mailbox:{ path:"INBOX", readOnly:true, uidValidity:archiveSlice.validity },
      async getMailboxLock(path,options) {
        assert.equal(path,"INBOX");assert.equal(options.readOnly,true);
        return {release() {}};
      },
      async fetchAll(uids,query) {
        assert.deepEqual(uids,[original.uid]);
        assert.deepEqual(query.headers,["message-id","in-reply-to"]);
        return [{ uid:original.uid,internalDate:original.mailboxAt,
          envelope:{ messageId:original.messageId, subject:original.subject, from:[{address:original.sender}],
            to:original.recipients.to,cc:original.recipients.cc,inReplyTo:parentId,date:original.occurredAt },
          headers:Buffer.from("Message-ID: "+original.messageId+"\r\nIn-Reply-To: "+parentId+"\r\n") }];
      },
    };
    const replay=verify=>backfillReplyHeaders(db,client,current,[original.id],verify);
    assert.deepEqual(await replay(true),matches("verified"));
    assert.deepEqual(await storedArchive(),original);
    assert.deepEqual(await replay(false),matches("updated"));
    const afterHeader=await storedArchive();
    assert.deepEqual(afterHeader,{...original,recipients:{...original.recipients,inReplyTo:parentId,threadReply:true},
      replyHeaderKey:(await import("node:crypto")).createHash("sha256").update(parentId).digest("hex")});
    assert.deepEqual(await replay(false),matches("unchanged"));
    assert.deepEqual(await storedArchive(),afterHeader);
    await assert.rejects(backfillReplyHeaders(db,client,{...current,connectionVersion:current.connectionVersion+1},
      [original.id],false),/account_changed/);
    assert.deepEqual(await storedArchive(),afterHeader);
    passed("verified direct headers repair the archive index once without touching bodies or stale bindings");
  }
  if (process.env.CRM_CORE_BENCHMARK === "1") {
    const { benchmarkAdditional } = await import("./benchmark-additional.mjs");
    await benchmarkAdditional({ origin, fixture, db, managerCookie, adminCookie, salesCookie: cookie, sales, operator,
      password: pwd, websiteToken: fixtureEnv.WEBSITE_LEAD_INGEST_TOKEN });
  }
}

try {
  await runChecks();
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill();
    await childExit;
  }
  if (db) await db.$disconnect();
  if (cx) await cx.end();
  process.chdir(root);
  fs.rmSync(workspace, { recursive: true, force: true });
  try {
    if (created) await admin.query("DROP DATABASE ??", [database]);
  } finally {
    if (granted) await admin.query("DROP USER ?@?", [user, fixtureHost]);
    await admin.end();
  }
}
console.log(JSON.stringify({ passed: checks.length, temporaryDatabaseRemoved: true, realMailboxConnections: 0 }));
