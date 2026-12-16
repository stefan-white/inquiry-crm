import assert from "node:assert/strict";

export async function verifyProcurementProjectFixture({ db, owner, sales, api, managerCookie, salesCookie, login, passed }) {
  assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/crm_session_mail_[a-f0-9]+$/);
  const outsider = await db.user.create({ data: {
    username: "project-outsider", email: "project-outsider@example.invalid", passwordHash: owner.passwordHash, teamRole: "sales",
  } });
  const customerIds = [];
  const matters = [];
  const receivedAt = new Date("2024-03-01T00:00:00.000Z");
  async function createCustomer(name, country) {
    const customer = await db.customer.create({ data: {
      customerName: name, companyName: "Fixture Independent Buyers", country, userId: sales.id, ownerId: sales.id,
    } });
    customerIds.push(customer.id);
    return customer;
  }
  async function createMatter(title, customer, contactEmail) {
    const matter = await db.salesMatter.create({ data: {
      title, customerId: customer.id, contactEmail, summary: "Verified isolated fixture inquiry",
      assigneeId: sales.id, receivedAt,
    } });
    matters.push(matter.id);
    return matter;
  }
  const send = (cookie, matter, revision, command) =>
    api("/api/followups/sales-matters", cookie, "POST", { id: String(matter.id), revision, command });
  try {
    const firstBuyer = await createCustomer("First purchasing company", "Company-country");
    const otherBuyer = await createCustomer("Second purchasing company", "Other-company-country");
    const frames = await createMatter("Frame line module", firstBuyer, "frames@project-fixture.invalid");
    const paint = await createMatter("Paint line module", firstBuyer, "paint@project-fixture.invalid");
    const later = await createMatter("Separate factory module", firstBuyer, "frames@project-fixture.invalid");
    const other = await createMatter("Independent purchaser module", otherBuyer, "buyer@project-fixture.invalid");
    const create = { type: "project_create", title: "First Factory Fixture Project", basis: "Confirmed scope in fixture RFQ",
      locations: [
        { country: "Malaysia", basis: "Fixture plant-site specification" },
        { country: "Vietnam", basis: "Fixture cross-border commissioning schedule" },
      ] };
    const outsiderCookie = await login(outsider);
    assert.equal((await send(outsiderCookie, frames, 0, create)).status, 404);
    const results = await Promise.all([
      send(salesCookie, frames, 0, create),
      send(salesCookie, frames, 0, create),
    ]);
    assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
    const original = await db.procurementProject.findFirstOrThrow({ where: { customerId: firstBuyer.id } });
    assert.equal(await db.procurementProject.count({ where: { customerId: firstBuyer.id } }), 1);
    assert.deepEqual(original.locations, create.locations);
    const associate = { type: "project_link", projectId: String(original.id), basis: "Second contact cites same fixture plant" };
    assert.equal((await send(managerCookie, paint, 0, associate)).status, 200);
    assert.equal((await send(salesCookie, other, 0, associate)).status, 404);
    assert.equal((await send(salesCookie, later, 0, { ...create, title: "Second Factory Fixture Project", locations: [] })).status, 200);
    assert.equal(await db.procurementProject.count({ where: { customerId: firstBuyer.id } }), 2);
    const customer = await db.customer.findUniqueOrThrow({ where: { id: firstBuyer.id } });
    assert.equal(customer.country, "Company-country");
    assert.equal(customer.ownerId, sales.id);

    const markets = "/dashboard/customers/project-markets";
    const marketFilters = "?country=MY&map=globe&owner=" + sales.id + "&q=First";
    for (const cookie of [salesCookie, managerCookie]) {
      const marketPage = await api(markets + marketFilters, cookie);
      assert.equal(marketPage.status, 200);
      const html = await marketPage.text();
      assert.match(html.replaceAll("<!-- -->", ""), /马来西亚 · 全部可见项目 · 1 个项目/);
      assert.match(html, /First Factory Fixture Project/);
      assert.doesNotMatch(html, /Second Factory Fixture Project/);
      assert.match(html, /map%3Dglobe/);
    }
    const unlocated = await (await api(markets + "?country=unknown", managerCookie)).text();
    assert.match(unlocated, /Second Factory Fixture Project/);
    const hiddenMarket = await (await api(markets, outsiderCookie)).text();
    assert.doesNotMatch(hiddenMarket, /First Factory Fixture Project|Second Factory Fixture Project/);

    const page = `/dashboard/customers/${firstBuyer.id}?project=${original.id}`;
    for (const cookie of [salesCookie, managerCookie]) {
      const response = await api(page, cookie);
      assert.equal(response.status, 200);
      const html = await response.text();
      for (const expected of [create.title, frames.title, paint.title]) assert.ok(html.includes(expected), expected);
      for (const hidden of [later.title, other.title]) assert.ok(!html.includes(hidden), hidden);
    }
    const outside = await api(page, outsiderCookie);
    const outsideHtml = await outside.text();
    for (const hidden of [create.title, frames.title, paint.title]) assert.ok(!outsideHtml.includes(hidden), hidden);
    assert.equal((await api(`/api/customers/${firstBuyer.id}`, outsiderCookie)).status, 404);
    const drilldown = await (await api(page + "&returnTo=" + encodeURIComponent(markets + marketFilters), salesCookie)).text();
    assert.match(drilldown, /返回项目落地国家/);

    const wonMarkets = markets + "?deal=won&q=Factory%20Fixture";
    const beforeSale = (await (await api(wonMarkets, managerCookie)).text()).replaceAll("<!-- -->", "");
    assert.match(beforeSale, /已成交项目 · 0 个项目/);
    const confirm = { type: "project_sale", projectId: String(original.id), source: "已签合同",
      basis: "Fixture signed contract FAC-001", at: "2024-04-04T08:00:00+08:00" };
    assert.equal((await send(salesCookie, frames, 1, confirm)).status, 403);
    assert.equal((await send(managerCookie, frames, 1, { ...confirm, source: "报价" })).status, 400);
    assert.equal((await send(managerCookie, frames, 1, { ...confirm, basis: " " })).status, 400);
    assert.equal((await send(managerCookie, later, 1, confirm)).status, 409);
    const confirmations = await Promise.all([
      send(managerCookie, frames, 1, confirm), send(managerCookie, frames, 1, confirm),
    ]);
    assert.deepEqual(confirmations.map(response => response.status).sort(), [200, 409]);
    const sale = await db.procurementProjectSale.findUniqueOrThrow({ where: { projectId: original.id } });
    assert.equal(sale.confirmedBy, owner.id);
    assert.equal(sale.concludedAt.toISOString(), "2024-04-04T00:00:00.000Z");
    assert.equal(sale.reference, confirm.basis);
    for (const cookie of [managerCookie, salesCookie]) {
      const html = (await (await api(wonMarkets, cookie)).text()).replaceAll("<!-- -->", "");
      assert.match(html, /覆盖 <b>2<\/b> 个国家和地区 · 已定位 <b>1<\/b> \/ 1 个项目 · 对应 1 家客户/);
      assert.match(html, /已成交项目 · 1 个项目/);
      assert.match(html, /First Factory Fixture Project/);
      assert.doesNotMatch(html, /Second Factory Fixture Project/);
      const customerHtml = await (await api("/dashboard/customers?deal=won&q=Fixture%20Independent%20Buyers", cookie)).text();
      assert.match(customerHtml, new RegExp(`/dashboard/customers/${firstBuyer.id}`));
      assert.doesNotMatch(customerHtml, new RegExp(`/dashboard/customers/${otherBuyer.id}(?:[/?"]|\\\\)`));
      const projectHtml = await (await api(page + `&matter=${frames.id}`, cookie)).text();
      assert.match(projectHtml, /Fixture signed contract FAC-001/);
    }
    assert.doesNotMatch(await (await api(wonMarkets, outsiderCookie)).text(), /First Factory Fixture Project/);
    passed("verified sale counts one project across two countries and one purchasing company, excludes quotes and unrelated projects, and requires operations confirmation");

    const first = { type: "first", channel: "邮件", note: "First recorded customer reply", evidence: "Fixture customer email",
      at: "2024-03-02T15:58:00Z", next: {
        kind: "对客承诺", waitFor: "我方", title: "Send frame drawings", dueAt: "2024-03-03T16:10:00Z",
        evidence: "Fixture email promises frame drawings",
      } };
    assert.equal((await send(salesCookie, frames, 2, { type: "accept" })).status, 200);
    assert.equal((await send(salesCookie, frames, 3, first)).status, 200);
    const drawings = await db.salesMatterAction.findFirstOrThrow({ where: { matterId: frames.id } });
    assert.equal((await send(salesCookie, frames, 4, {
      type: "follow", channel: "邮件", at: "2024-03-02T16:05:00Z",
      note: "Customer supplied later parameter changes", evidence: "Fixture amendment received",
      next: { kind: "客户要求", waitFor: "我方", title: "Verify amended frame parameters", dueAt: "2024-03-03T16:20:00Z" },
    })).status, 200);
    assert.equal((await db.salesMatterAction.findUniqueOrThrow({ where: { id: drawings.id } })).completedById, null);
    const calendar = (mode, stamp) => `/dashboard?view=inquiries&mode=${mode}&date=${stamp}&year=2024`;
    for (const cookie of [managerCookie, salesCookie]) {
      const firstDay = await api(calendar("communication", "2024-03-02"), cookie);
      assert.equal(firstDay.status, 200);
      const firstHtml = await firstDay.text();
      assert.match(firstHtml, /First recorded customer reply/);
      assert.doesNotMatch(firstHtml, /Customer supplied later parameter changes/);
      const updated = await (await api(calendar("communication", "2024-03-03"), cookie)).text();
      assert.match(updated, /Customer supplied later parameter changes/);
      assert.doesNotMatch(updated, /First recorded customer reply/);
      const due = await api(calendar("due", "2024-03-04"), cookie);
      assert.equal(due.status, 200);
      const dueHtml = (await due.text()).replaceAll("<!-- -->", "");
      assert.match(dueHtml, /2024-03-04，2 项到期事项/);
      assert.match(dueHtml, /Send frame drawings/);
      assert.match(dueHtml, /Verify amended frame parameters/);
      assert.match(dueHtml, /First Factory Fixture Project/);
      assert.match(dueHtml, /mode%3Ddue/);
      const workbench = cookie === managerCookie ? "/dashboard/operations?" : "/dashboard?view=workbench&";
      const opened = await (await api(`${workbench}matter=${frames.id}&returnTo=${encodeURIComponent(calendar("due", "2024-03-04"))}`, cookie)).text();
      assert.match(opened, /返回询盘日历/);
    }
    for (const mode of ["communication", "due"]) {
      const stamp = mode === "due" ? "2024-03-04" : "2024-03-03";
      const privateCalendar = await (await api(calendar(mode, stamp), outsiderCookie)).text();
      assert.doesNotMatch(privateCalendar, /First Factory Fixture Project|Verify amended frame parameters|Customer supplied later parameter changes/);
    }
    passed("communication and due modes show the same shared matters to authorized roles, retain earlier commitments, and use Shanghai dates for counts, details and return");

    const correction = { type: "correct_customer", previousCustomerId: String(firstBuyer.id), customerId: String(otherBuyer.id),
      reason: "Verified purchasing entity correction", basis: "Fixture signed procurement identity" };
    assert.equal((await send(managerCookie, paint, 1, correction)).status, 200);
    const corrected = await db.salesMatter.findUniqueOrThrow({ where: { id: paint.id } });
    assert.equal(corrected.customerId, otherBuyer.id);
    assert.equal(corrected.projectId, null);
    assert.equal(corrected.assigneeId, sales.id);
    assert.equal(corrected.receivedAt.toISOString(), receivedAt.toISOString());
    assert.equal(await db.salesMatterActivity.count({ where: { matterId: paint.id } }), 2);
    assert.ok(!(await (await api(page, managerCookie)).text()).includes(paint.title));
    assert.equal((await db.procurementProjectSale.findUniqueOrThrow({ where: { projectId: original.id } })).confirmedBy, owner.id);
    passed("verified customer projects group separate purchase matters, preserve country and owner, reject cross-customer links and reconcile corrections");
  } finally {
    await db.salesMatterAction.deleteMany({ where: { matterId: { in: matters } } });
    await db.salesMatterActivity.deleteMany({ where: { matterId: { in: matters } } });
    await db.salesMatter.deleteMany({ where: { id: { in: matters } } });
    await db.procurementProjectSale.deleteMany({ where: { project: { customerId: { in: customerIds } } } });
    await db.procurementProject.deleteMany({ where: { customerId: { in: customerIds } } });
    await db.customer.deleteMany({ where: { id: { in: customerIds } } });
    await db.user.delete({ where: { id: outsider.id } });
  }
}
