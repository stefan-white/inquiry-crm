import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
function mailboxServer() {
  const calls = { login: 0, select: 0 };
  const open = new Set();
  const server = net.createServer((socket) => {
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    socket.setEncoding("utf8");
    socket.write("* OK [CAPABILITY IMAP4rev1 NAMESPACE] Fixture mailbox\r\n");
    let pending = "";
    socket.on("data", (chunk) => {
      pending += chunk;
      for (let i; (i = pending.indexOf("\r\n")) !== -1; ) {
        const line = pending.slice(0, i);
        pending = pending.slice(i + 2);
        const [tag, command] = line.split(" ");
        if (command === "CAPABILITY") socket.write("* CAPABILITY IMAP4rev1 NAMESPACE\r\n");
        else if (command === "LOGIN") calls.login++;
        else if (command === "NAMESPACE") socket.write('* NAMESPACE (("" "/")) NIL NIL\r\n');
        else if (command === "LIST" || command === "LSUB")
          socket.write("* " + command + ' () "/" "INBOX"\r\n');
        else if (command === "SELECT" || command === "EXAMINE") {
          calls.select++;
          socket.write(
            "* FLAGS (\\Seen)\r\n* 0 EXISTS\r\n* OK [UIDVALIDITY 1] stable\r\n* OK [UIDNEXT 1] empty\r\n",
          );
        } else if (command === "SEARCH" || (command === "UID" && line.includes(" SEARCH ")))
          socket.write("* SEARCH\r\n");
        else if (command === "LOGOUT") {
          socket.end("* BYE Fixture logout\r\n" + tag + " OK logout\r\n");
          continue;
        } else if (command !== "NOOP") {
          socket.write(tag + " BAD Unsupported fixture command\r\n");
          continue;
        }
        socket.write(tag + " OK completed\r\n");
      }
    });
    socket.on("error", () => {});
  });
  return {
    server,
    calls,
    close() {
      for (const s of open) s.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

export async function benchmarkFinalMethods({
  db,
  root,
  fixtureEnv,
  owner,
  managerCookie,
  sales,
  salesCookie,
}) {
  const target = new URL(fixtureEnv.DATABASE_URL);
  assert.equal(target.hostname, "127.0.0.1");
  assert.match(target.pathname, /^\/crm_session_mail_[a-f0-9]{12}$/);
  const mail = mailboxServer(),
    mailPort = await listen(mail.server);
  const reserve = net.createServer(),
    webPort = await listen(reserve);
  await new Promise((done) => reserve.close(done));
  const origin = "http://127.0.0.1:" + webPort;
  const counter = path.resolve("mock-model-count-" + randomUUID() + ".txt");
  const child = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(path.join(root, "scripts/fixtures/core/benchmark-model-stub.mjs")).href,
      path.join(root, "node_modules/next/dist/bin/next"),
      "start",
      "--port",
      String(webPort),
      "--hostname",
      "127.0.0.1",
    ],
    {
      cwd: process.cwd(),
      stdio: "ignore",
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        ...fixtureEnv,
        CRM_MODEL_STUB_COUNT: counter,
        MAIL_AI_PROVIDER: "openai",
        MAIL_AI_API_KEY: "fixture-only",
        MAIL_AI_MODEL: "fixture-model",
        MAIL_AI_BASE_URL: "https://api.openai.com/v1",
        CRM_IMAP_ALLOWED_ENDPOINTS: "127.0.0.1:" + mailPort,
      },
    },
  );
  const exit = once(child, "exit");
  const timings = new Map();
  async function post(name, url, cookie, body, i) {
    const start = performance.now();
    const r = await fetch(origin + url, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await r.json(),
      ms = performance.now() - start;
    assert.equal(r.status, 200, name + ": " + (result.message || result.error || r.status));
    if (i >= 0) {
      if (!timings.has(name)) timings.set(name, []);
      timings.get(name).push(ms);
    }
    return Object.hasOwn(result, "code") ? result.data : result;
  }
  async function awaitJob(id) {
    for (let i = 0; i < 200; i++) {
      const row = await db.mailSyncJob.findUniqueOrThrow({ where: { id: BigInt(id) } });
      if (row.status === "success") return;
      assert.notEqual(row.status, "failed", "synthetic IMAP did not complete: " + row.errorMessage);
      await delay(30);
    }
    throw Error("Synthetic IMAP job timed out");
  }
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) break;
      try {
        if ((await fetch(origin + "/login")).ok) {
          ready = true;
          break;
        }
      } catch {}
      await delay(100);
    }
    assert(ready, "compiled timing server must be ready");
    const { encrypt } = await import("../../../src/lib/crypto.ts");
    const box = await db.mailAccount.create({
      data: {
        userId: sales.id,
        email: "empty@benchmark.invalid",
        password: encrypt("synthetic"),
        imapHost: "127.0.0.1",
        imapPort: mailPort,
        imapSecure: 0,
      },
    });
    const { syncOperations } = await import("../../../src/lib/customer-mail/worker.ts");
    await syncOperations("rebuild", { pages: 100, work: 5000 });
    const { getTeamUserContext } = await import("../../../src/lib/team-permissions.ts");
    const { readFollowupWork } = await import("../../../src/lib/customer-mail/followup-work.ts");
    const { ingestWebsiteLead } = await import("../../../src/lib/website-leads.ts");
    const ctx = await getTeamUserContext({ userId: String(owner.id) });
    const query = { queue: "all", q: "", handler: "", page: "1" };
    const board = await readFollowupWork(ctx, query);
    const item = board.items.find((x) => Array.isArray(x.transfers));
    assert(item, "fixture needs an actionable board inquiry");
    const scope = { ...query, page: 1, id: item.id };
    let revision = item.disposition?.revision || 0;
    for (let i = -1; i < 7; i++) {
      await post(
        "post-disposition",
        "/api/followups/disposition",
        managerCookie,
        { ...scope, action: "verify", note: "Fixture review", revision },
        i,
      );
      revision++;
      const deep = await post(
        "post-deep-review-stub",
        "/api/followups/deep-review",
        managerCookie,
        { ...scope, refresh: true },
        i,
      );
      assert.equal(deep.evaluation.suggestedAction, "verify");
      const source = await ingestWebsiteLead(db, sales.id, {
        leadId: randomUUID(),
        name: "Fixture",
        email: "buyer@fixture.invalid",
        message: "Fixture inquiry for assembly equipment.",
        siteKey: "primary.example.invalid",
        source: "primary.example.invalid",
      });
      const assessed = await post(
        "post-site-assessment-stub",
        "/api/website-leads/" + source.id + "/assessment",
        salesCookie,
        {},
        i,
      );
      assert.equal(assessed.assessment.outcome, "qualified");
      await post("post-imap-test-local", "/api/mail/accounts/" + box.id + "/test", salesCookie, {}, i);
      const created = await post(
        "post-mail-fetch-local",
        "/api/mail/fetch",
        salesCookie,
        { accountId: String(box.id), fullSync: true },
        i,
      );
      assert(!created.reused);
      await awaitJob(created.job.id);
      const retried = await post(
        "post-mail-retry-local",
        "/api/mail/fetch/" + created.job.id,
        salesCookie,
        { action: "retry" },
        i,
      );
      assert(!retried.reused);
      await awaitJob(retried.job.id);
    }
    const counts = fs.readFileSync(counter, "utf8").trim().split("\n");
    assert.equal(counts.filter((x) => x === "responses").length, 16);
    assert.equal(counts.filter((x) => x === "assessment").length, 8);
    assert.equal(mail.calls.login, 24);
    assert.equal(mail.calls.select, 16);
    const results = [...timings].map(([name, raw]) => {
      raw.sort((a, b) => a - b);
      const q = (n) => Number(raw[Math.ceil(n * raw.length) - 1].toFixed(2));
      return { name: "http/" + name, samples: raw.length, medianMs: q(0.5), p90Ms: q(0.9) };
    });
    console.log(
      "CRM_BENCHMARK_FINAL " +
        JSON.stringify({
          results,
          fixtureImap: mail.calls,
          stubModelResponses: counts.length,
          externalCalls: 0,
        }),
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
    await mail.close();
    fs.rmSync(counter, { force: true });
  }
}
