import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// Invoked at the end of the disposable session/mail regression. Cleanup belongs to that fixture.
export async function benchmarkAdditional({ origin, db, fixture, managerCookie, adminCookie, salesCookie, sales, operator, password, websiteToken }) {
  const database = new URL(process.env.DATABASE_URL);
  assert.match(database.pathname, /^\/crm_session_mail_[a-f0-9]{12}$/);
  assert(["127.0.0.1", "localhost"].includes(database.hostname));
  const endpoint = new URL(origin);
  assert.equal(endpoint.hostname, "127.0.0.1");
  assert(endpoint.port && endpoint.port !== "3000");
  const samples = new Map();
  const manager = { cookie: managerCookie }, admin = { cookie: adminCookie }, seller = { cookie: salesCookie };
  const integration = { authorization: "Bearer " + websiteToken };
  async function request(label, iteration, path, headers, method = "GET", body, expected = 200) {
    assert(path.startsWith("/") && !path.startsWith("//"));
    const start = performance.now();
    const response = await fetch(origin + path, {
      method, headers: { ...headers, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual",
    });
    const bytes = await response.text();
    const duration = performance.now() - start;
    assert.equal(response.status, expected, label + " " + (bytes.startsWith("{") ? JSON.parse(bytes).error || "" : ""));
    assert(bytes.length > 0, label);
    let value = bytes;
    if (response.headers.get("content-type")?.includes("application/json")) {
      value = JSON.parse(bytes);
      if ("code" in value) { assert.equal(value.code, 0, label); value = value.data; }
      else assert.notEqual(value.ok, false, label);
    }
    if (label.includes("login-") || label.includes("logout-")) assert(response.headers.getSetCookie().length, label);
    if (iteration >= 0) {
      if (!samples.has(label)) samples.set(label, []);
      samples.get(label).push(duration);
    }
    return value;
  }

  const existing = await db.websiteLeadSource.findFirstOrThrow({ where: {ownerId: sales.id}, orderBy: { id: "asc" } });
  const mail = await db.mailMessage.findFirstOrThrow({ where: { id: BigInt(fixture.ownId), userId: sales.id } });
  // Fixture has completed real handoffs and subsequently changed its mailbox directory.
  const { syncOperations } = await import("../../../src/lib/customer-mail/worker.ts");
  await syncOperations("rebuild", {pages:100, work:5000});
  const { operationsStore } = await import("../../../src/lib/customer-mail/store.ts");
  const store = operationsStore(true);
  let handoffId;
  try {
    handoffId = store.prepare("SELECT dossier FROM membership WHERE peer=?").get("purchasing@fixture-handoff-390.invalid")?.dossier;
  } finally { store.close(); }
  assert.match(handoffId, /^[a-f0-9]{24,64}$/);
  const unmeasured = -1, repeat = 7;
  const reads = [
    ["home", "/", {}],
    ["handoff-detail", "/dashboard/followups/handoffs/" + handoffId, manager],
    ["api-user-mailboxes", "/api/admin/users/" + sales.id + "/mailboxes", admin],
    ["sync-jobs", "/api/mail/fetch", seller],
    ["imap-settings-empty", "/api/mail/imap-settings", seller],
    ["site-inquiries", "/api/integrations/website/leads", integration],
    ["site-statuses", "/api/integrations/website/lead-statuses", integration],
    ["site-worklist", "/api/integrations/website/worklist", integration],
    ["site-review-detail", "/api/website-leads/" + existing.leadId + "/qualification", seller],
    ["site-conversion-detail", "/api/website-leads/" + existing.leadId + "/customer", seller],
  ];
  for (const [name, url, headers] of reads) {
    for (let i = unmeasured; i < repeat; i++) {
      const value = await request("http/" + name, i, url, headers);
      if (name === "handoff-detail") assert(value.includes('id="handoff"') && value.includes('id="profile"'), "full handoff detail");
    }
  }

  for (let i = unmeasured; i < repeat; i++) {
    const token = randomUUID(), identity = token.slice(0, 12), marker = "bench-" + identity;
    const run = (name, path, headers, method, data, status) => request("http/" + name, i, path, headers, method, data, status);
    await run("login-user", "/api/auth/login", {}, "POST", {username:sales.username, password});
    await run("login-admin", "/api/admin/auth/login", {}, "POST", {username:operator.username, password});
    const department = await run("create-department", "/api/admin/departments", admin, "POST", {name:marker});
    const user = await run("create-user", "/api/admin/users", admin, "POST", {
      username:marker, email:marker + "@bench.invalid", initialPassword:token, departmentId:department.id,
    });
    await run("disable-user", "/api/admin/users/" + user.id + "/status", admin, "PUT", {status:0});
    await run("enable-user", "/api/admin/users/" + user.id + "/status", admin, "PUT", {status:1});

    const { id: customerId } = await run("create-customer", "/api/customers", seller, "POST", { customerName: marker });
    const customerPath = "/api/customers/" + customerId;
    await run("edit-customer", customerPath, seller, "PUT", { companyName: marker, remark:"fixture update" });
    const contact = await run("create-contact", "/api/customer-contacts", seller, "POST", {
      customerId, name:marker, email:marker + "@contacts.invalid", isPrimary:true,
    });
    await run("edit-contact", "/api/customer-contacts/" + contact.id, seller, "PUT", { phone:"12345678" });
    await run("create-activity", customerPath + "/activities", seller, "POST", {title:"Fixture", content:marker});
    const followup = await run("create-followup", "/api/followups", seller, "POST", {
      customerId, followupAt:"2026-01-01T02:00:00Z", followupMethod:"邮件", content:marker,
    });
    await run("edit-followup", "/api/followups/" + followup.id, seller, "PUT", { content:marker + "-edited" });
    await run("delete-followup", "/api/followups/" + followup.id, seller, "DELETE");
    await run("delete-contact", "/api/customer-contacts/" + contact.id, seller, "DELETE");
    await run("delete-customer", customerPath, seller, "DELETE");

    const form = {
      leadId:token, name:"Fixture buyer", email:marker + "@website.invalid", message:"Fixture machinery quotation request",
      source:"staff.example.invalid",siteKey:"staff.example.invalid",
    };
    const lead = await run("ingest-site-inquiry", "/api/integrations/website/leads", integration, "POST", form, 201);
    const retry = await run("replay-site-inquiry", "/api/integrations/website/leads", integration, "POST", form);
    assert.equal(retry.id, lead.id); assert.equal(retry.created, false);
    const path = "/api/website-leads/" + lead.id;
    const review = await run("qualify-site-inquiry", path + "/qualification", seller, "POST", {
      operationKey:"review-" + token, expectedVersion:0, expectedReviewerId:String(sales.id),
      outcome:"qualified",reason:"Synthetic benchmark review",
    });
    assert.equal(review.replayed, false);
    const conversion = await run("convert-site-inquiry", path + "/customer", seller, "POST", {
      mode:"create", operationKey:"convert-" + token, expectedVersion:1, expectedReviewerId:String(sales.id),
      companyName:"Bench company " + identity, contactName:"Fixture buyer", email:form.email, phone:"",
      confirmIdentity:true, identityEvidence:"Synthetic fixture contact",
    });
    assert.equal(conversion.replayed, false);

    const settings = {email:marker + "@mail.invalid", password:token, imapHost:"192.0.2.1"};
    const box = await run("create-mailbox", "/api/mail/accounts", seller, "POST", settings);
    const other = await run("admin-create-mailbox", "/api/admin/users/" + sales.id + "/mailboxes", admin, "POST", {
      ...settings,email:marker + "@staff.invalid",
    });
    await run("update-mailbox", "/api/mail/accounts/" + box.id, seller, "PUT", {password:token + "2"});
    await run("enable-collection", "/api/mail/collection", seller, "PUT", {accountId:box.id, enabled:true});
    await run("admin-disable-collection", "/api/admin/users/" + sales.id + "/mailboxes", admin, "PUT", {accountId:box.id, enabled:false});
    const finished = await db.mailSyncJob.create({data:{userId:sales.id, accountId:BigInt(box.id),status:"success"}});
    await run("delete-sync-job", "/api/mail/fetch/" + finished.id, seller, "DELETE");
    await run("delete-mailbox", "/api/mail/accounts/" + box.id, seller, "DELETE");
    await db.mailAccount.update({where:{id:BigInt(other.id)},data:{deletedAt:new Date()}});
    const read = await run("set-mail-read", "/api/mail/messages/" + mail.id, seller, "PUT", {isRead:i % 2 === 0});
    assert.equal(Boolean(read.isRead), i % 2 === 0);
    await run("logout-user", "/api/auth/logout", seller, "POST");
    await run("logout-admin", "/api/admin/auth/logout", admin, "POST");
  }
  const results = Array.from(samples, ([name, elapsed]) => {
    const sorted = elapsed.sort((a,b) => a-b);
    const quantile = q => Number(sorted[Math.ceil(q*sorted.length)-1].toFixed(2));
    return {name,samples:sorted.length,medianMs:quantile(0.5),p90Ms:quantile(0.9)};
  });
  console.log("CRM_BENCHMARK_EXTRA " + JSON.stringify({results}));
}
