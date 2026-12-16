import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright-core";

export async function verifyUiClicks({ origin, fixture, owner, sales, operator, pwd, db, passed }) {
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--disable-background-networking", "--disable-component-update"],
  });
  async function login(viewport, user, destination = "/dashboard", loginPath = "/login") {
    const mobile = viewport.width < 600;
    const context = await browser.newContext({
      viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block",
      timezoneId: mobile ? "Pacific/Honolulu" : "Europe/London",
    });
    const remote = [];
    let boardGate;
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        if (boardGate && url.pathname === "/dashboard/followups") await boardGate;
        return route.continue();
      }
      remote.push(url.protocol);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    await page.goto(origin + destination);
    await page.waitForURL(origin + loginPath);
    await page.locator('input[autocomplete="username"]').fill(user.username);
    await page.locator('input[autocomplete="current-password"]').fill(pwd);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(origin + destination);
    function holdBoardResponse() {
      let resume;
      boardGate = new Promise(resolve => { resume = resolve; });
      return () => { boardGate = undefined; resume(); };
    }
    return { context, page, remote, holdBoardResponse };
  }
  async function search(page, value) {
    await page.locator('input[name="q"]').fill(value);
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/dashboard/customers" && url.searchParams.get("q") === value);
  }
  async function nav(page, mobile, name) {
    if (mobile) await page.getByRole("button", { name: "打开导航" }).click();
    await page.getByRole("navigation",{name:"主导航"}).getByRole("link", { name, exact: true }).click();
  }
  async function checkPages(section, rows, expected, size) {
    await rows.first().getByText(expected[0], { exact: true }).waitFor();
    const names = () => rows.allTextContents();
    const first = await names();
    assert.equal(first.length, size);
    for (const [i, row] of first.entries()) assert(row.includes(expected[i]), "unexpected page-one row " + i);
    for (let offset = size; offset < expected.length; offset += size) {
      await section.locator(".ant-pagination-next").click();
      await rows.first().getByText(expected[offset], { exact: true }).waitFor();
      const current = await names();
      assert.equal(current.length, Math.min(size, expected.length - offset));
      for (const [i, row] of current.entries())
        assert(row.includes(expected[offset + i]), "unexpected later row " + (offset + i));
    }
    await section.locator(".ant-pagination-item-1").click();
    await rows.first().getByText(expected[0], { exact: true }).waitFor();
    assert.deepEqual(await names(), first);
  }
  const numbered = (prefix, n) => Array.from({ length: n }, (_, i) => prefix + String(i + 1).padStart(2, "0"));
  const queuePath = "/dashboard/operations/mail-analysis";
  const queueSeal = "f".repeat(64);
  const queuedOriginal = await db.mailMessage.findUniqueOrThrow({ where: { id: BigInt(fixture.inboxId) } });
  try {
    await db.inquiryAiQueue.create({ data: {
      userId: owner.id, promptVersion: "inquiry-triage-v1", seal: queueSeal, mkey: queueSeal,
      accountId: queuedOriginal.accountId, sourceId: queuedOriginal.id, source: "inbox", generation: 0,
      occurredAt: queuedOriginal.receivedAt, attempts: 6, failure: "private model detail",
    } });
    for (const viewport of [
      { width: 1440, height: 1000 },
      { width: 390, height: 844 },
    ]) {
      const mobile = viewport.width === 390;
      const capture = async (page, name) => {
        if (process.env.CRM_CORE_SCREENSHOTS) {
          await page.locator(".ant-message-notice").first().waitFor({ state: "hidden" });
          await page.screenshot({
            path: path.join(process.env.CRM_CORE_SCREENSHOTS, viewport.width + "-" + name + ".png"),
            animations: "disabled",
          });
        }
      };
      const { context, page, remote, holdBoardResponse } = await login(viewport, owner);
      const analysis = await context.newPage();
      await analysis.goto(origin + "/dashboard/operations");
      await analysis.getByRole("link", { name: "核对邮件分析队列" }).click();
      await analysis.waitForURL(origin + queuePath);
      await analysis.getByRole("heading", { name: "邮件分析队列" }).waitFor();
      await analysis.getByText("已停止重试 · 原因未记录 · 6/6 次", { exact: true }).waitFor();
      assert.equal(await analysis.getByText("private model detail").count(), 0);
      const queuedLink = analysis.getByRole("link", { name: queuedOriginal.subject, exact: true }).first();
      await queuedLink.click();
      await analysis.waitForURL(url => url.pathname === "/dashboard/mail/evidence" && url.searchParams.get("id") === fixture.inboxId);
      await analysis.getByRole("link", { name: /返回来源/ }).click();
      await analysis.waitForURL(origin + queuePath + "?page=1");
      await analysis.close();
      const platform = fixture.daily.platform;
      const platformPage = await context.newPage();
      await platformPage.goto(origin + "/dashboard?date=" + platform.date);
      const dayRow = platformPage.getByRole("region", {name:"询盘明细"}).getByRole("article").filter({hasText:platform.title});
      const channels = platformPage.getByRole("navigation", {name:"询盘来源"});
      assert.equal(await dayRow.count(), 0);
      await channels.getByRole("link", {name:/平台询盘/}).click();
      await platformPage.waitForURL(url => url.searchParams.get("channel") === "platform" && url.searchParams.get("date") === platform.date);
      assert.equal(await platformPage.getByRole("region", {name:"询盘日报"}).count(), 0);
      const platformCards = platformPage.getByRole("region", {name:"询盘明细"}).getByRole("article");
      const firstTitles = await platformCards.locator("h3").allTextContents();
      assert.equal(firstTitles.length,20);
      const dayPager = platformPage.getByRole("navigation",{name:"询盘明细分页"});
      await dayPager.getByRole("link",{name:"下一页"}).click();
      await platformPage.waitForURL(url => url.searchParams.get("channel")==="platform" && url.searchParams.get("page")==="2");
      const lastTitles = await platformCards.locator("h3").allTextContents();
      assert.equal(lastTitles.length,2);
      assert.ok(lastTitles.every(title => !firstTitles.includes(title)));
      await dayPager.getByRole("link",{name:"上一页"}).click();
      await dayRow.getByText("阿里巴巴国际站", {exact:true}).waitFor();
      assert.equal(await dayRow.count(), 1);
      await dayRow.getByRole("link", {name:/查看邮件原件/}).click();
      const platformOriginal = new URL(platform.href, origin);
      await platformPage.waitForURL(url => url.pathname === platformOriginal.pathname &&
        [...platformOriginal.searchParams].every(([name, value]) => url.searchParams.get(name) === value));
      assert.match(await platformPage.locator("pre").innerText(), /Buyer Alpha needs seats/);
      await platformPage.getByRole("link", {name:"返回来源"}).click();
      await platformPage.waitForURL(url => url.searchParams.get("channel") === "platform" &&
        url.searchParams.get("date") === platform.date && url.hash === "#inquiry-details");
      await platformPage.goto(origin + "/dashboard/followups?queue=all&q=" + encodeURIComponent(platform.title));
      const workRow = platformPage.getByRole("region", {name:"工作清单"}).locator("details").filter({hasText:platform.title});
      assert.equal(await workRow.count(), 0);
      await channels.getByRole("link", {name:/平台询盘/}).click();
      await platformPage.waitForURL(url => url.searchParams.get("channel") === "platform" && url.searchParams.get("q") === platform.title);
      await workRow.locator("summary").click();
      assert.equal(await workRow.count(), 1);
      assert.equal(await workRow.locator("time").innerText(), platform.date);
      const evidence = workRow.getByRole("region", {name:"询盘核对详情"});
      assert.match(await evidence.innerText(), /Buyer Alpha needs seats/);
      const popup = platformPage.waitForEvent("popup");
      await workRow.getByRole("link", {name:/查看询盘依据/}).click();
      const proof = await popup;
      await proof.waitForURL(origin + platform.href);
      assert.match(await proof.locator("pre").innerText(), /Buyer Alpha needs seats/);
      await proof.close();
      await platformPage.getByRole("link",{name:"清除筛选"}).click();
      await platformPage.waitForURL(url => url.searchParams.get("channel") === "platform" && !url.searchParams.has("q"));
      const platformList = platformPage.getByRole("region",{name:"工作清单"});
      const boardRows = platformList.locator(":scope > details");
      const pageOne = await boardRows.locator("summary strong").allTextContents();
      assert.equal(pageOne.length,20);
      await platformList.getByRole("link",{name:"下一页"}).click();
      await platformPage.waitForURL(url => url.searchParams.get("channel")==="platform" && url.searchParams.get("page")==="2");
      const pageTwo = await boardRows.locator("summary strong").allTextContents();
      assert.equal(pageTwo.length,2);
      assert.ok(pageTwo.every(name => !pageOne.includes(name)));
      await channels.getByRole("link",{name:/直接询盘/}).click();
      await platformPage.waitForURL(url => !url.searchParams.has("channel") && !url.searchParams.has("page"));
      passed("platform inquiry opens the same original from both pages at " + viewport.width + "px");
      const forwardedForm = fixture.daily.forwardedForm;
      await platformPage.goto(origin + "/dashboard/followups?queue=forwarded&q=" + encodeURIComponent(forwardedForm.search));
      const handoff = platformPage.getByRole("region", {name:"工作清单"}).locator("details").filter({hasText:forwardedForm.search});
      assert.equal(await handoff.count(), 1);
      await handoff.locator("summary").click();
      assert.match(await handoff.locator("summary").innerText(), /SalesOne/);
      const opened = platformPage.waitForEvent("popup");
      await handoff.getByRole("link", {name:/查看转发原件/}).click();
      const sentPage = await opened;
      await sentPage.waitForURL(origin + forwardedForm.sentHref);
      await sentPage.getByRole("heading", {name:forwardedForm.subject, exact:true}).waitFor();
      assert.match(await sentPage.locator("pre").innerText(), /forty blue mounting cradles/);
      await sentPage.close();
      await platformPage.close();
      passed("counted AI inquiry opens the salesperson's forwarded form on the board at " + viewport.width + "px");
      // Hold the destination response so an instant, cached transition cannot mask a missing click response.
      const releaseBoard = holdBoardResponse();
      try {
        if (mobile) await page.getByRole("button", { name: "打开导航" }).click();
        else await page.getByRole("button", { name: "收起导航" }).click();
        const link = page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "跟进看板" });
        await page.evaluate(() => {
          document.addEventListener("click", () => performance.mark("sidebar-click"), { capture: true, once: true });
        });
        await link.click({ position: { x: 5, y: 20 } });
        await page.getByRole("status").filter({ hasText: "正在打开跟进看板…" }).waitFor();
        const elapsed = await page.evaluate(() => performance.now() - performance.getEntriesByName("sidebar-click").at(-1).startTime);
        console.log("Sidebar feedback observed at", viewport.width, "px in", Math.round(elapsed), "ms");
      } finally {
        releaseBoard();
      }
      await page.getByRole("region", { name: "跟进看板" }).waitFor();
      if (!mobile) await page.getByRole("button", { name: "展开导航" }).click();
      passed("sidebar responds before the destination loads at " + viewport.width + "px");
      {
      const pipeline = page.getByRole("region",{name:"跟进看板"});
      const directory = fixture.directory;
      const queues = pipeline.getByRole("navigation",{name:"工作队列"});
      const work = pipeline.getByRole("region",{name:"工作清单"});
      await queues.getByRole("link",{name:/交接待核实/}).click();
      const formerCard = queues.getByRole("link",{name:/离职交接/});
      const reviewCard = queues.getByRole("link",{name:/交接待核实/});
      for (const width of mobile ? [320, viewport.width] : [1024, 1280, 1512, viewport.width]) {
        await page.setViewportSize({width, height:viewport.height});
        const cards = await queues.getByRole("link").evaluateAll(links => links.map(link => {
          const box = link.getBoundingClientRect();
          const label = document.createRange();
          label.selectNodeContents(link.querySelector("span"));
          const lines = Array.from(label.getClientRects());
          const count = link.querySelector("b").getBoundingClientRect();
          return {top:box.top, height:box.height, numberY:count.top, fits:lines.length > 0 &&
            lines.every(line => line.right <= box.right && Math.abs(line.top - lines[0].top) < 2)};
        }));
        assert(cards.every(card => card.fits), "queue labels must fit at " + width);
        if (width >= 1440) assert(cards.every(card => Math.abs(card.top - cards[0].top) < 2), "desktop queues should share a row");
        for (const card of cards) {
          const sameRow = cards.filter(other => Math.abs(other.top - card.top) < 2);
          assert(sameRow.every(other => Math.abs(other.height-card.height) < 2 && Math.abs(other.numberY-card.numberY) < 2));
        }
      }
      const [reviewBox, formerBox] = await Promise.all([reviewCard.boundingBox(), formerCard.boundingBox()]);
      assert(reviewBox && formerBox && Math.abs(reviewBox.y - formerBox.y) < 2);
      assert(formerBox.x >= reviewBox.x + reviewBox.width - 1 && formerBox.x + formerBox.width <= viewport.width + 1);
      await formerCard.click();
      await work.getByRole("heading",{name:/离职交接/}).waitFor();
      assert.equal(await formerCard.getAttribute("aria-current"), "page");
      await reviewCard.click();
      await work.getByRole("heading",{name:/交接待核实/}).waitFor();
      assert.equal(await formerCard.getAttribute("aria-current"), null);
      await queues.getByRole("link",{name:/全部询盘/}).click();
      await work.getByLabel("询盘时间").selectOption("2023");
      await work.getByRole("button",{name:"筛选",exact:true}).click();
      await page.waitForURL(u=>u.searchParams.get("period")==="2023");
      const history = work.locator("details summary");
      await history.first().waitFor();
      assert((await history.locator("time").allTextContents()).every(d => d.startsWith("2023-")));
      const historySources = () => work.locator("details").evaluateAll(rows => rows.map(row => row.querySelector("a:last-of-type")?.getAttribute("href")));
      const firstHistory = await historySources();
      await work.getByRole("link",{name:"下一页"}).click();
      await work.getByRole("link",{name:"上一页"}).waitFor();
      assert(firstHistory.length === 20 && (await historySources()).every(href=>href && !firstHistory.includes(href)));
      await work.getByLabel("询盘时间").selectOption("30");
      await work.getByRole("button",{name:"筛选",exact:true}).click();
      await page.waitForURL(u=>u.searchParams.get("period")==="30");
      const inquiry = work.locator("details").first();
      await inquiry.locator("summary").click();
      const inquiryTitle = await inquiry.locator("strong").innerText();
      await work.getByRole("button",{name:"AI 深度审查",exact:true}).click();
      const prefillDialog = page.getByRole("dialog");
      const field = prefillDialog.getByLabel("处理状态");
      const note = prefillDialog.getByLabel(/处理备注/);
      const reviewPath = "**/api/followups/deep-review";
      const finding = {judgment:"测试证据",refs:[1]};
      await page.route(reviewPath, route=>route.fulfill({json:{code:0,data:{
        model:"gpt-6.2-sol",at:new Date().toISOString(),searched:true,
        evaluation:{industry:finding,identity:finding,handoff:finding,suggestedAction:"verify",next:"登录官方平台核对采购身份"},
        sources:[{label:"测试依据",href:"/dashboard/followups"}]
      }}}));
      await prefillDialog.getByRole("button",{name:"查看或生成审查"}).click();
      await prefillDialog.getByRole("heading",{name:"建议下一步"}).waitFor();
      // Prior saved decisions stay in place until the operator adopts the proposal.
      const adopt = prefillDialog.getByRole("button",{name:"采用 AI 建议"});
      if(await adopt.isVisible()) await adopt.click();
      assert.equal(await field.inputValue(),"verify");
      assert.equal(await note.inputValue(),"登录官方平台核对采购身份");
      await field.selectOption("automatic");
      await note.fill("测试客户等待官网回复");
      await prefillDialog.getByRole("button",{name:"重新审查"}).click();
      await prefillDialog.getByRole("button",{name:"重新审查"}).waitFor();
      assert.equal(await field.inputValue(),"automatic");
      assert.equal(await note.inputValue(),"测试客户等待官网回复");
      await field.selectOption("verify");
      await prefillDialog.getByRole("button",{name:"保存处理结果"}).click();
      await page.unroute(reviewPath);
      await work.getByRole("heading",{name:/运营待办/}).waitFor();
      await page.reload();
      const saved = work.locator("details").filter({hasText:inquiryTitle}).first();
      await saved.locator("summary").click();
      assert.equal(await saved.getByLabel("处理状态").inputValue(),"verify");
      assert.equal(await saved.getByLabel(/处理备注/).inputValue(),"测试客户等待官网回复");
      await saved.getByLabel("处理状态").selectOption("automatic");
      await saved.getByRole("button",{name:"保存处理结果"}).click();
      await work.getByText("当前没有运营待办事项").waitFor();
      // A forwarding envelope with an unknown recipient must stay in operations until a salesperson is identified.
      const example = await db.lead.create({data:{
        userId:owner.id, sourceType:"website", leadNo:"handoff-test-"+viewport.width,
        companyName:"Fixture Handoff Plant", email:"buyer@handoff-fixture.invalid",
        title:"Please quote a welding line for our test plant."
      }});
      await queues.getByRole("link",{name:/全部询盘/}).click();
      const sample = work.locator("details").filter({hasText:example.companyName});
      await sample.locator("summary").click();
      await sample.getByLabel("处理状态").selectOption("sent");
      await sample.getByRole("button",{name:"保存处理结果"}).click();
      await work.getByRole("heading",{name:/运营待办/}).waitFor();
      const box = await db.mailAccount.findUniqueOrThrow({where:{id:BigInt(fixture.inboxBox)}});
      const original = await db.mailFolderMessage.create({data:{
        userId:owner.id, accountId:box.id, version:box.archiveGeneration, folderKey:"c".repeat(64), folder:"Sent", kind:"sent",
        validity:1n, uid:viewport.width, messageId:"test-forward-"+viewport.width, sender:box.email, subject:"Fwd: test plant",
        recipients:{to:[{address:"routing@staff-fixture.invalid"}]}, occurredAt:new Date(),
        text:example.email+" "+example.title, html:""
      }});
      await page.reload();
      await sample.getByText("已见转发原件，接收人待核实",{exact:true}).waitFor();
      await db.mailFolderMessage.update({where:{id:original.id},data:{recipients:{to:[{address:"repone@staff.example.invalid"}]}}});
      // Returning from the mail app refreshes the queue even with the board left open.
      await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
      await work.getByText("当前没有运营待办事项").waitFor();
      await work.getByRole("link",{name:/查看已办/}).click();
      await work.getByRole("heading",{name:/运营已办/}).waitFor();
      await sample.locator("summary").click();
      await sample.getByRole("link",{name:/查看转发原件/}).waitFor();
      assert.equal(await sample.getByLabel("处理状态").count(),0);
      await queues.getByRole("link",{name:/已转待确认/}).click();
      await work.getByRole("heading",{name:/已转待确认/}).waitFor();
      await sample.locator("summary").click();
      assert.match(await sample.locator("summary").innerText(),/SalesOne/);
      assert.equal(await sample.getByRole("link",{name:/查看转发原件/}).getAttribute("href"),"/dashboard/mail/archive?id="+original.id);
      await db.mailFolderMessage.delete({where:{id:original.id}});
      await db.followupDisposition.deleteMany({where:{ownerId:owner.id,inquiryKey:"site/"+example.id}});
      await db.lead.delete({where:{id:example.id}});
      await queues.getByRole("link",{name:/可能漏转/}).click();
      await work.getByRole("heading",{name:/可能漏转/}).waitFor();
      await queues.getByRole("link",{name:/已转待确认/}).click();
      await work.getByRole("heading",{name:/已转待确认/}).waitFor();
      const forwarded = work.locator("details").first();
      await forwarded.locator("summary").click();
      assert.match(await forwarded.innerText(), /已转给 /);
      assert(await forwarded.getByRole("link",{name:/查看询盘依据/}).isVisible());
      await queues.getByRole("link",{name:/到期跟进/}).click();
      await work.getByRole("heading",{name:/到期跟进/}).waitFor();
      await work.getByRole("button",{name:"AI 深度审查",exact:true}).click();
      const dialog = page.getByRole("dialog",{name:"AI 深度审查"});
      await dialog.getByLabel("审查对象").selectOption({index:1});
      await dialog.getByRole("button",{name:"查看或生成审查"}).click();
      await dialog.getByRole("alert").filter({hasText:"未配置 OpenAI"}).waitFor();
      // Render a successful provider result without sending fixture data to a real model.
      const reviewUrl = "**/api/followups/deep-review";
      const fixtureFinding = {judgment:"测试采购证据",refs:[1]};
      await page.route(reviewUrl, route=>route.fulfill({json:{code:0,data:{
        at:new Date().toISOString(),model:"gpt-6.2-sol",searched:true,
        evaluation:{industry:fixtureFinding,identity:fixtureFinding,handoff:fixtureFinding,next:"测试核对动作"},
        sources:[{label:"测试原件",href:"/dashboard/followups"}]
      }}}));
      await dialog.getByRole("button",{name:"查看或生成审查"}).click();
      await dialog.getByRole("heading",{name:"行业与采购需求"}).waitFor();
      assert.equal(await dialog.getByRole("link",{name:/测试原件/}).count(),3);
      await dialog.getByText("测试核对动作").waitFor();
      await page.unroute(reviewUrl);
      await page.keyboard.press("Escape");
      await dialog.waitFor({state:"hidden"});
      const dueRows = work.locator("details summary strong");
      await dueRows.first().waitFor();
      const dueNames = await dueRows.allTextContents();
      assert.equal(dueNames.length,20);
      await work.getByRole("link",{name:"下一页"}).click();
      await page.waitForURL(u=>u.searchParams.get("page")==="2");
      await work.getByText("第 2 / 2 页",{exact:true}).waitFor();
      const laterNames = await dueRows.allTextContents();
      assert(laterNames.length && laterNames.every(n=>!dueNames.includes(n)));
      await work.getByRole("link",{name:"上一页"}).click();
      await page.waitForURL(u=>!u.searchParams.has("page"));
      await work.getByText("第 1 / 2 页",{exact:true}).waitFor();
      assert.deepEqual(await dueRows.allTextContents(),dueNames);
      await work.getByRole("combobox").selectOption("user:" + sales.id);
      await work.getByRole("searchbox").fill(directory[0].company);
      await work.getByRole("button",{name:"筛选"}).click();
      await page.waitForURL(u=>u.searchParams.get("q")===directory[0].company);
      assert.equal(new URL(page.url()).searchParams.get("handler"),"user:"+sales.id);
      assert.deepEqual(await dueRows.allTextContents(),[directory[0].company]);
      await work.locator("summary").first().click();
      const open = page.waitForEvent("popup");
      await work.getByRole("link",{name:/打开客户档案/}).click();
      const detailPage = await open;
      await detailPage.waitForURL(u=>u.pathname.startsWith("/dashboard/customers/"));
      await detailPage.close();
      assert(await work.getByText("最近实际联系",{exact:true}).isVisible());
      await work.getByRole("link",{name:"清除筛选"}).click();
      await work.getByText("第 1 / 2 页",{exact:true}).waitFor();
      await queues.getByRole("link",{name:/未来预约/}).click();
      await dueRows.filter({hasText:directory[2].company}).waitFor();
      await capture(page,"work-appointments");
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const salesWork = await login(viewport,sales,"/dashboard/followups","/login?view=followups");
      await salesWork.page.getByRole("heading",{name:/到期跟进/}).waitFor();
      const ownNames = await salesWork.page.locator("details summary strong").allTextContents();
      assert(ownNames.includes(directory[0].company) && !ownNames.includes(directory[16].company));
      await salesWork.context.close();
      passed("follow-up queues, appointment pagination, search, detail return and owner scope at "+viewport.width+"px");
      }
      await nav(page,mobile,"每日询盘");
      const daily = page.getByRole("region", { name: "每日询盘", exact: true });
      const todayVisible = async () => {
        for (const section of [daily.getByRole("region",{name:"询盘日报"}), daily.getByRole("group",{name:"当前来源询盘概览"})])
          await section.getByText("今日直接询盘",{exact:true}).waitFor();
      };
      await todayVisible();
      const dateInput = daily.getByLabel("选择询盘日期");
      const today = await dateInput.inputValue();
      const dates = daily.getByRole("navigation",{name:"选择统计日期"});
      const calendar = daily.getByRole("region",{name:"询盘日历"});
      const yearPicker = calendar.getByRole("combobox",{name:"选择询盘年份"});
      const chooseYear = async year => {
        assert(await yearPicker.isVisible());
        await yearPicker.selectOption(year);
      };
      const selectedTile = day => dates.locator('a[data-day="'+day+'"][aria-current="date"]');
      assert.equal(await dates.getByRole("link").count(),365);
      assert.equal(await dates.getByRole("link").last().getAttribute("data-day"),today);
      const rollingFirst = dates.getByRole("link").first();
      const rollingStart = await rollingFirst.getAttribute("data-day");
      await rollingFirst.click();
      await selectedTile(rollingStart).waitFor();
      assert.equal(await dates.getByRole("link").last().getAttribute("data-day"),today);
      assert.equal(new URL(page.url()).searchParams.has("year"),false);
      await chooseYear("2024");
      await selectedTile("2024-02-29").waitFor();
      assert.equal(await dates.getByRole("link").count(),366);
      await daily.getByRole("heading",{name:"Leap Day Assembly",exact:true}).waitFor();
      const geometry = await dates.locator("a").evaluateAll(nodes => {
        const first = nodes[0].getBoundingClientRect(), nextDay = nodes[1].getBoundingClientRect();
        const sunday = nodes[6].getBoundingClientRect(), nextWeek = nodes[7].getBoundingClientRect();
        return {vertical:nextDay.y>first.y && nextDay.x===first.x,
          sunday:sunday.x>first.x && sunday.y<first.y, monday:nextWeek.x===sunday.x && nextWeek.y===first.y,
          square:Math.abs(first.width-first.height)<0.1};
      });
      assert.deepEqual(geometry,{vertical:true,sunday:true,monday:true,square:true});
      await chooseYear("");
      await selectedTile(today).waitFor();
      assert.equal(await dates.getByRole("link").count(),365);
      await chooseYear("2023");
      await selectedTile(fixture.daily.lastDay).waitFor();
      assert.equal(await dates.getByRole("link").count(),365);
      assert.equal((await calendar.locator("header strong").innerText()),String(fixture.daily.calendarCount));
      assert.equal(await yearPicker.inputValue(),"2023");
      const inquiryRows = daily.getByRole("region", {name:"询盘明细"}).getByRole("article");
      const openDay = async (date) => {
        await dateInput.fill(date);
        await page.waitForURL(u => u.searchParams.get("date") === date);
        await selectedTile(date).waitFor();
      };
      await openDay(fixture.daily.date);
      await inquiryRows.filter({hasText:fixture.daily.company}).waitFor();
      const brief = daily.getByRole("region",{name:"询盘日报"});
      const briefCounts = brief.getByLabel("询盘数量");
      assert.deepEqual(await briefCounts.locator("dd").allTextContents(),["4条","2","2"]);
      const signals = daily.getByRole("group",{name:"当前来源询盘概览"}).locator("strong");
      assert.equal(await signals.count(),4);
      assert.equal(await signals.first().innerText(),"4");
      assert.equal(await signals.last().innerText(),String(fixture.daily.calendarCount));
      assert.equal(await dates.locator('a[data-level="4"]').first().evaluate(a=>getComputedStyle(a).backgroundColor),"rgb(66, 40, 116)");
      await brief.getByText("另有 1 条转发线索",{exact:true}).waitFor();
      assert.equal(await brief.getByRole("button",{name:/项目早报/}).getAttribute("aria-expanded"),"true");
      await brief.getByText("查看依据（1）",{exact:true}).click();
      await brief.getByRole("link",{name:/邮箱状态/}).last().waitFor();
      await brief.getByText("OpenAI 自动早报（夹具）",{exact:false}).waitFor();
      await brief.getByRole("button",{name:/上传摘记/}).click();
      await brief.getByRole("heading",{name:"招标截止"}).waitFor();
      await capture(page,"briefing-expanded");
      await brief.getByRole("button",{name:/当日留档/}).click();
      assert.equal(await brief.getByRole("heading",{name:"招标截止"}).count(),0);
      await brief.locator("ol time").first().waitFor();
      const recordsButton = brief.getByRole("button",{name:/业务记录/});
      await recordsButton.click();
      assert.equal(await brief.locator("ol time").first().isVisible(),false);
      await brief.getByRole("link",{name:"查看当日询盘明细 ↓"}).click();
      await page.waitForURL(url=>url.hash==="#inquiry-details");
      await page.goBack();
      await page.waitForURL(url=>url.searchParams.get("date")===fixture.daily.date && !url.hash);
      if(await recordsButton.getAttribute("aria-expanded")==="true") await recordsButton.click();
      assert.equal(await inquiryRows.count(),4);
      assert.equal(await daily.getByRole("region",{name:"当日转发线索"}).getByRole("article").count(),1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
      assert.equal(await selectedTile(fixture.daily.date).getAttribute("data-level"),"3");
      assert.equal(await dates.getByRole("link",{name:fixture.daily.pageDay+"，21 条询盘"}).getAttribute("data-level"),"4");
      const inView = await selectedTile(fixture.daily.date).evaluate(el=>{
        const r=el.getBoundingClientRect(),box=el.parentElement.parentElement.getBoundingClientRect();
        return r.left>=box.left && r.right<=box.right;
      });
      assert(inView);
      await capture(page,"daily");
      const currentCompany = inquiryRows.filter({hasText:fixture.daily.company});
      await currentCompany.getByText("询盘渠道",{exact:true}).waitFor();
      await currentCompany.getByText("网站表单 · primary.example.invalid",{exact:true}).waitFor();
      await currentCompany.getByText("fixture-search",{exact:true}).waitFor();
      await currentCompany.getByText("收件邮箱",{exact:true}).waitFor();
      await daily.getByLabel("当日各渠道询盘数").getByText("网站表单 · primary.example.invalid",{exact:true}).waitFor();
      await currentCompany.getByRole("link",{name:/查看网站登记/}).click();
      await page.waitForURL(u=>u.pathname==="/dashboard/leads" && u.searchParams.get("websiteLeadId")===fixture.daily.siteId);
      await page.locator("tr[data-row-key]").filter({hasText:fixture.daily.company}).waitFor();
      assert.equal(await page.locator("tr[data-row-key]").count(),1);
      await page.goBack();
      await currentCompany.getByRole("link",{name:/邮件原件/}).click();
      await page.getByRole("heading",{name:/New EXAMPLE inquiry/}).waitFor();
      await page.getByRole("link",{name:/返回来源/}).click();
      await page.waitForURL(url => url.searchParams.get("date") === fixture.daily.date && url.hash === "#inquiry-details");
      const dayLink = dates.getByRole("link",{name:fixture.daily.date+"，4 条询盘"});
      if (!mobile) {
        const target = dates.getByRole("link",{name:"2023-06-13，1 条询盘"});
        await target.hover();
        await calendar.locator('time[datetime="2023-06-13"]').waitFor();
        await dayLink.focus();
        await dayLink.press("ArrowUp");
        assert.equal(await target.evaluate(el=>el===document.activeElement),true);
        await target.press("Enter");
      } else {
        await dates.getByRole("link",{name:/2023-06-13，1 条/}).click();
      }
      await page.waitForURL(u=>u.searchParams.get("date")==="2023-06-13");
      await inquiryRows.first().waitFor();
      assert.equal(await inquiryRows.count(),1);
      await dates.getByRole("link",{name:fixture.daily.pageDay+"，21 条询盘"}).click();
      const pagerDaily = daily.getByRole("navigation",{name:"询盘明细分页"});
      await pagerDaily.getByRole("link",{name:"下一页"}).waitFor();
      const firstDaily = await inquiryRows.getByRole("heading").allTextContents();
      assert.deepEqual(firstDaily,fixture.daily.pagedNames.slice(0,20));
      await pagerDaily.getByRole("link",{name:"下一页"}).click();
      await pagerDaily.getByText("第 2 / 2 页").waitFor();
      assert.deepEqual(await inquiryRows.getByRole("heading").allTextContents(),fixture.daily.pagedNames.slice(20));
      await pagerDaily.getByRole("link",{name:"上一页"}).click();
      await pagerDaily.getByText("第 1 / 2 页").waitFor();
      assert.deepEqual(await inquiryRows.getByRole("heading").allTextContents(),firstDaily);
      await dates.getByRole("link",{name:/2023-06-11，0 条/}).click();
      await daily.getByText("当天暂无已识别的询盘",{exact:true}).waitFor();
      await daily.getByRole("button",{name:"今天",exact:true}).click();
      await page.waitForURL(origin+"/dashboard");
      assert.equal(await dateInput.inputValue(),today);
      await daily.getByRole("button",{name:"刷新询盘"}).click();
      await todayVisible();
      await nav(page,mobile,"客户档案");
      const board = page.getByRole("region", { name: "客户档案", exact: true });
      await board.waitFor();
      const results = board.getByRole("region", { name: "客户名册" });
      const rows = results.locator("article[data-customer-key]");
      const cards = rows.getByRole("link");
      const titles = () => rows.getByRole("heading").allTextContents();
      const tab = (status) => results.locator('a[data-follow="' + status + '"]');
      const groups = ["待交接", "跟进中", "沉默", "已丢", "全部"];
      const count = async (group) => Number((await tab(group).innerText()).replace(/[^\d]/g, ""));
      const choose = async (group) => {
        await tab(group).click();
        await page.waitForURL((url) => (url.searchParams.get("follow") || "全部") === group);
        await tab(group).and(page.locator('[aria-current="page"]')).waitFor();
      };
      const waitFirst = (name) => rows.first().getByRole("link", { name, exact: true }).waitFor();
      const ownerCounts = board.getByRole("navigation", { name: "负责人进度" });
      const picker = board.getByRole("combobox", { name: "负责人筛选" });
      const pick = async (label, key) => {
        await picker.click();
        await page
          .locator(".ant-select-item-option-content")
          .filter({ hasText: new RegExp("^" + label + "$") })
          .click();
        await page.waitForURL((url) => (url.searchParams.get("handler") || "") === key);
      };
      const sort = async (ascending) => {
        await board.getByRole("button", { name: "切换最近沟通排序" }).click();
        await page.waitForURL((url) => (url.searchParams.get("sort") === "asc") === ascending);
      };
      const directory = fixture.directory;
      const markets = board.getByRole("region", { name: "客户国家分布" });
      await markets.getByRole("link", { name: "日本 · 2 家客户", exact: true }).waitFor();
      await capture(page, "markets");
      const flatMap = markets.getByRole("group", { name: "世界地图" });
      const flatBounds = await flatMap.boundingBox();
      assert(flatBounds.width > (mobile ? 295 : 640));
      assert(flatBounds.height > (mobile ? 117 : 270));
      await markets.getByRole("button", { name: "地球仪", exact: true }).click();
      const globe = markets.getByRole("group", { name: /客户分布地球仪/ });
      const globeBounds = await globe.boundingBox();
      assert(globeBounds.height > (mobile ? 290 : 310));
      const landPath = globe.locator("path");
      const initialLand = await landPath.getAttribute("d");
      await globe.focus();
      await page.keyboard.press("ArrowRight");
      assert.notEqual(await landPath.getAttribute("d"), initialLand);
      await markets.getByRole("button", { name: "自动旋转" }).click();
      const spinningLand = await landPath.getAttribute("d");
      await page.waitForFunction(d => document.querySelector('svg[aria-label^="客户分布地球仪"] path').getAttribute("d") !== d, spinningLand);
      await markets.getByRole("button", { name: "暂停旋转" }).click();
      const box = await globe.boundingBox();
      const x = box.x + box.width * 0.5, y = box.y + box.height * 0.6;
      const beforeDrag = await landPath.getAttribute("d");
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(x - 22, y + 9, { steps: 4 }); await page.mouse.up();
      assert.notEqual(await landPath.getAttribute("d"), beforeDrag);
      await capture(page, "globe");
      await markets.getByRole("button", { name: "已成交", exact: true }).click();
      await globe.getByRole("link", { name: "日本 · 1 家已成交客户" }).click();
      await results.getByRole("heading", { name: /日本 · 已成交客户 1/ }).waitFor();
      assert.deepEqual(await titles(), [directory[0].company]);
      await results.getByRole("link", { name: "返回看板" }).click();
      await markets.getByRole("button", { name: "地球仪", exact: true }).click();
      await markets.getByRole("button", { name: "平面地图", exact: true }).click();
      await markets.getByRole("group", { name: "世界地图" }).getByRole("link", { name: "日本 · 2 家客户" }).click();
      await results.getByRole("heading", { name: /日本 · 全部客户 2/ }).waitFor();
      assert.deepEqual((await titles()).sort(), [directory[0].company, directory.at(-1).company].sort());
      await results.getByRole("link", { name: "返回看板" }).click();
      await markets.getByRole("button", { name: "已成交", exact: true }).click();
      if (mobile) await markets.getByRole("button", { name: "查看国家排名" }).click();
      await markets.getByRole("list", { name: "国家排名" }).getByRole("link", { name: /日本/ }).click();
      await results.getByRole("heading", { name: /日本 · 已成交客户 1/ }).waitFor();
      assert.deepEqual(await titles(), [directory[0].company]);
      await results.getByRole("link", { name: "返回看板" }).click();
      await markets.getByRole("link", { name: /国家待补充/ }).click();
      await results.getByRole("heading", { name: /国家待补充 · 全部客户/ }).waitFor();
      assert(!(await titles()).includes(directory[0].company));
      await results.getByRole("link", { name: "返回看板" }).click();
      const archiveIndex = board.getByRole("region", { name: "客户档案索引" });
      assert.equal(await board.getByRole("region", { name: "已成交客户", exact: true }).count(), 0);
      const winNames = [...directory.filter((r) => r.won).map((r) => r.company), "Fixture Crane Plant", "Ambiguous East", "Ambiguous West"];
      for (const label of ["国家待补充", "公司待核实", "邮件关联待核实"]) {
        const entry = archiveIndex.getByRole("link", { name: new RegExp(label) });
        const expected = Number((await entry.locator("b").innerText()).replaceAll(",", ""));
        await entry.click();
        await results.getByRole("heading", { name: new RegExp(label + " · 全部客户 " + expected + "$") }).waitFor();
        assert.equal(await rows.count(), Math.min(expected, 20));
        if (label !== "国家待补充") {
          const tag = label === "公司待核实" ? label : "关联待核实";
          assert((await rows.allTextContents()).every(text => text.includes(tag)));
        }
        await results.getByRole("link", { name: "返回看板" }).click();
      }
      await archiveIndex.scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await board.getByRole("region", { name: "跟进看板" }).count(), 0);
      if (!mobile) await page.getByRole("img", { name: "Inquiry CRM" }).evaluate((logo) => logo.decode());
      await capture(page, "list");
      await board.locator("summary").filter({hasText:"旧看板成交核对"}).click();
      await board.getByRole("link", {name:/测试旧看板二/}).click();
      await page.getByRole("article",{name:"成交核对档案"}).getByText("交易主体待核实",{exact:true}).waitFor();
      await page.getByRole("link",{name:"测试合同原件"}).click();
      await page.waitForURL(u=>u.pathname==="/dashboard/mail/archive" && u.searchParams.get("id")===fixture.archiveId);
      await page.goBack(); await page.goBack(); await archiveIndex.waitFor();
      if (mobile) await page.getByRole("button", {name:"打开导航"}).click();
      const ownerNav = page.getByRole("navigation", {name:"主导航"});
      const leadsLink = ownerNav.getByRole("link",{name:"网站询盘",exact:true});
      await leadsLink.waitFor();
      assert.equal(await leadsLink.getAttribute("href"),"/dashboard/leads");
      await ownerNav.getByRole("link", {name:"跟进看板",exact:true}).click();
      await page.waitForURL(origin + "/dashboard/followups");
      const pipeline = page.getByRole("region", {name:"跟进看板",exact:true});
      const lanes = pipeline.getByRole("navigation", {name:"跟进状态"});
      const dealScope = pipeline.getByRole("navigation",{name:"成交范围"});
      const wonGroup = dealScope.getByRole("link",{name:/已成交/});
      assert.match(await wonGroup.innerText(),new RegExp(String(winNames.length)+"$"));
      await wonGroup.click();
      await page.waitForURL(origin+"/dashboard/followups?deal=won");
      await pipeline.locator('a[data-follow="全部"][aria-current="page"]').waitFor();
      const pipelineTitles = pipeline.locator("article[data-customer-key] h3");
      const wonFirst = await pipelineTitles.allTextContents();
      assert.equal(wonFirst.length,20);
      assert((await pipeline.locator("article[data-customer-key]").allTextContents()).every(t=>t.includes("已成交")));
      await capture(page,"followups-won");
      await pipeline.locator(".ant-pagination-item-2").click();
      await page.waitForURL(u=>u.searchParams.get("page")==="2");
      assert.deepEqual([...wonFirst,...await pipelineTitles.allTextContents()].sort(),[...winNames].sort());
      await lanes.locator('a[data-follow="跟进中"]').click();
      await pipeline.locator('a[data-follow="跟进中"][aria-current="page"]').waitFor();
      assert((await pipeline.locator("article[data-customer-key]").allTextContents()).every(t=>t.includes("跟进中") && t.includes("已成交")));
      await dealScope.getByRole("link",{name:/全部客户/}).click();
      await pipeline.locator('a[data-follow="全部"][aria-current="page"]').waitFor();
      for (const status of groups.slice(0, 4)) {
        const selected = lanes.locator('a[data-follow="' + status + '"]');
        await selected.click();
        await selected.and(page.locator('[aria-current="page"]')).waitFor();
        const expected = Number((await selected.innerText()).replace(/[^\d]/g, ""));
        assert.equal(await pipeline.locator("article[data-customer-key]").count(), Math.min(20, expected));
        assert((await pipeline.locator("article[data-customer-key]").allTextContents()).every(t => t.includes(status)));
      }
      await lanes.locator('a[data-follow="待交接"]').click();
      await pipeline.locator('a[data-follow="待交接"][aria-current="page"]').waitFor();
      await pipeline.getByRole("heading", { name: "跟进看板", exact: true }).scrollIntoViewIfNeeded();
      await capture(page, "followups");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await pipeline.getByRole("link", { name: "返回每日询盘" }).click();
      await todayVisible();
      await nav(page,mobile,"客户档案");
      await archiveIndex.waitFor();
      await archiveIndex.getByRole("link", { name: /全部客户档案/ }).click();
      await results.getByRole("link", { name: "只看已成交客户" }).click();
      await page.waitForURL((u) => u.searchParams.get("deal") === "won");
      await cards.first().waitFor();
      const winPageOne = await titles();
      assert.equal(winPageOne.length, 20);
      assert.equal(await count("全部"), winNames.length);
      assert((await rows.allTextContents()).every((t) => t.includes("已成交")));
      await capture(page, "won");
      await results.locator(".ant-pagination-item-2").click();
      await page.waitForURL((u) => u.searchParams.get("page") === "2");
      assert.deepEqual([...winPageOne, ...(await titles())].sort(), [...winNames].sort());
      await search(page, "Roster");
      assert.equal(await count("全部"), 21);
      await choose("待交接");
      assert.deepEqual(await titles(), directory.filter((r) => r.won && r.status === "待交接").map((r) => r.company));
      await pick(owner.username, "user:" + owner.id);
      assert.deepEqual(await titles(), directory.filter((r) => r.won && r.owner === owner.username).map((r) => r.company));
      await rows.first().getByRole("link").click();
      await page.waitForURL((u) => /^\/dashboard\/customers\/\d+$/.test(u.pathname));
      await page.goBack();
      await results.waitFor();
      assert.equal(new URL(page.url()).searchParams.get("deal"), "won");
      await pick("全部负责人", "");
      await search(page, "No-won-fixture-match");
      await results.getByText("没有符合当前条件的客户").waitFor();
      assert.equal(await count("全部"), 0);
      await results.getByRole("link", { name: "查看所有成交状态" }).click();
      await page.waitForURL((u) => !u.searchParams.has("deal"));
      await search(page, "Roster");
      await waitFirst(directory[0].company);
      assert.equal(await tab("全部").getAttribute("aria-current"), "page");
      const counts = await Promise.all(groups.map(count));
      assert.deepEqual(counts, [12, 6, 3, 3, 24]);
      const pager = board.getByRole("navigation", { name: "客户分页" });
      const first = await titles();
      assert.deepEqual(
        first,
        directory.slice(0, 20).map((r) => r.company),
      );
      await pager.locator(".ant-pagination-item-2").click();
      await waitFirst(directory[20].company);
      const second = await titles();
      assert.deepEqual(
        second,
        directory.slice(20).map((r) => r.company),
      );
      assert(!second.some((name) => first.includes(name)));
      await pager.locator(".ant-pagination-item-1").click();
      await waitFirst(directory[0].company);
      assert.deepEqual(await titles(), first);
      await sort(true);
      await waitFirst(directory.at(-1).company);
      assert.deepEqual(
        await titles(),
        directory
          .toReversed()
          .slice(0, 20)
          .map((r) => r.company),
      );
      await sort(false);
      await waitFirst(directory[0].company);
      for (const group of groups.slice(0, 4)) {
        await choose(group);
        const expected = directory.filter((r) => r.status === group).map((r) => r.company);
        await waitFirst(expected[0]);
        assert.deepEqual(await titles(), expected);
      }
      const repButton = ownerCounts.getByRole("button", { name: new RegExp(sales.username) });
      await board.locator("summary").filter({ hasText: "负责人进度" }).click();
      assert.match(await repButton.innerText(), /跟进中\s*4/);
      assert.match(await repButton.innerText(), /沉默\s*2/);
      await repButton.click();
      await page.waitForURL((url) => url.searchParams.get("handler") === "user:" + sales.id);
      await waitFirst(directory[0].company);
      assert.deepEqual(
        await titles(),
        directory.filter((r) => r.owner === sales.username).map((r) => r.company),
      );
      assert.deepEqual(await Promise.all(groups.map(count)), [8, 4, 2, 2, 16]);
      await choose("跟进中");
      await waitFirst(directory[2].company);
      assert.deepEqual(
        await titles(),
        directory.filter((r) => r.owner === sales.username && r.status === "跟进中").map((r) => r.company),
      );
      await capture(page, "owner");
      await pick(owner.username, "user:" + owner.id);
      await waitFirst(directory[16].company);
      assert.deepEqual(
        await titles(),
        directory.filter((r) => r.owner === owner.username).map((r) => r.company),
      );
      await pick("全部负责人", "");
      await waitFirst(directory[0].company);
      await search(page, "No-such-fixture-customer");
      await board.getByText("没有符合当前条件的客户", { exact: true }).waitFor();
      assert.equal(await rows.count(), 0);
      assert.deepEqual(await Promise.all(groups.map(count)), [0, 0, 0, 0, 0]);
      await search(page, fixture.labelEmail);
      await waitFirst(fixture.labelName);
      assert.deepEqual(await titles(), [fixture.labelName]);
      assert(!(await rows.first().innerText()).includes("公司待核实"));
      await rows.first().locator("dl").click();
      await page.getByRole("heading", { name: fixture.labelName, exact: true }).waitFor();
      await page.getByRole("link", { name: /返回客户列表/ }).click();
      await search(page, fixture.alias);
      await waitFirst("Fixture Crane Plant");
      assert.deepEqual(await titles(), ["Fixture Crane Plant"]);
      assert.match(await rows.first().locator("[data-mail-count]").innerText(), /^30\s*封$/);
      assert.equal(await rows.first().locator("dd").first().getAttribute("title"), "Bridge welding fixtures");
      await rows.first().locator("dl").click();
      await page.waitForURL(origin + "/dashboard/customers/" + fixture.crm);
      await page.getByRole("heading", { name: /完整往来时间线.*30 封/ }).waitFor();
      const timeline = page.locator('section[aria-label="客户邮件档案"] ol');
      const messages = timeline.getByRole("listitem"),
        page1 = await messages.allTextContents();
      assert.equal(page1.length, 25);
      await page.getByRole("region", { name: "客户邮件档案" }).getByText("Confirm installation date", { exact: true }).waitFor();
      await capture(page, "profile");
      await timeline.getByRole("link", { name: "收件原件 #" + fixture.inboxId, exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/dashboard/mail/evidence");
      assert((await page.locator("pre").innerText()).includes("Fixture record 001"));
      await page.goBack();
      await page.getByRole("link", { name: "较晚邮件" }).click();
      await page.waitForURL((url) => url.searchParams.get("ep") === "2");
      const page2 = await messages.allTextContents();
      assert.equal(page2.length, 5);
      assert(!page2.some((row) => page1.includes(row)));
      assert((await timeline.innerText()).includes("邮箱留存原件 #" + fixture.ownId));
      await timeline.getByRole("link", { name: "归档原件 #" + fixture.archiveId, exact: true }).click();
      await page.waitForURL((url) => url.pathname === "/dashboard/mail/archive");
      assert((await page.locator('[aria-label="邮件正文"]').innerText()).includes("Fixture record 027"));
      assert.equal(await page.getByRole("button", {name:"筛选邮件"}).count(), 0);
      assert.equal(await page.locator("main article").count(), 0);
      assert.equal(await page.getByRole("navigation", {name:"历史邮件分页"}).count(), 0);
      await capture(page, "archive");
      await page.getByRole("link", { name: /返回来源/ }).click();
      await page.waitForURL((url) => url.searchParams.get("ep") === "2" && url.hash === "#customer-mail-timeline");
      await page.getByRole("link", { name: "较早邮件" }).click();
      await page.waitForURL((url) => url.searchParams.get("ep") === "1");
      assert.deepEqual(await messages.allTextContents(), page1);
      await page.getByRole("link", { name: /返回客户列表/ }).click();
      await search(page, "shared@fixture-trade.invalid");
      assert.equal(await cards.count(), 3);
      const ambiguous = rows.filter({ hasText: "关联待核实" });
      assert(!(await ambiguous.innerText()).includes("已成交"));
      await ambiguous.getByRole("link").click();
      await page.waitForURL(origin + "/dashboard/customers/" + fixture.ambiguous);
      await page.getByText(/匹配多份登记档案/).waitFor();
      await page.getByRole("link", { name: /返回客户列表/ }).click();
      await search(page, "engineer@fixture-factory.invalid");
      assert.equal(await cards.count(), 1);
      await rows.first().getByRole("link").click();
      await page.waitForURL(origin + "/dashboard/customers/" + fixture.independent);
      await page.getByText("等待指定负责人", { exact: true }).waitFor();
      await nav(page, mobile, "邮箱设置");
      await page.getByRole("heading", { name: "邮箱设置", exact: true }).waitFor();
      await page.getByText("查看各邮箱状态", { exact: true }).click();
      await page.getByRole("switch", { name: "自动收集 info@staff.example.invalid", exact: true }).waitFor();
      await page.getByRole("row").filter({ hasText: "info@staff.example.invalid" }).getByRole("link", { name: "历史邮件" }).click();
      await page.getByRole("heading", { name: "历史邮件" }).waitFor();
      await page.getByLabel("主题", { exact: true }).fill("Folder fixture");
      await page.getByRole("button", { name: "筛选邮件" }).click();
      const archiveRows = page.locator("main article a");
      await archiveRows.first().waitFor();
      const folders = numbered("Folder fixture ", 26).reverse();
      assert.deepEqual(await archiveRows.allTextContents(), folders.slice(0, 25));
      await page.getByRole("navigation", { name: "历史邮件分页" }).getByRole("link", { name: "下一页" }).click();
      await page.getByText("共 26 封 · 第 2 页", { exact: true }).waitFor();
      assert.deepEqual(await archiveRows.allTextContents(), folders.slice(25));
      await page.getByRole("link", { name: "上一页" }).click();
      await page.waitForURL((url) => url.searchParams.get("page") === "1");
      assert.deepEqual(await archiveRows.allTextContents(), folders.slice(0, 25));
      await page.getByLabel("主题", { exact: true }).fill("");
      await page.getByLabel("文件夹", { exact: true }).selectOption("sent");
      await page.getByRole("button", { name: "筛选邮件" }).click();
      await page.waitForURL((url) => url.searchParams.get("kind") === "sent");
      await page.getByRole("link", { name: "Fwd: Gantry project", exact: true }).click();
      await page
        .locator('[aria-label="邮件正文"]')
        .getByText(/Please follow up/)
        .waitFor();
      await page.getByRole("link", {name:/返回历史邮件/}).click();
      await page.getByRole("button", {name:"筛选邮件"}).waitFor();
      assert.equal(await page.getByLabel("文件夹", {exact:true}).inputValue(), "sent");
      await page.goto(origin + "/dashboard/leads");
      await page.getByRole("heading", { name: "网站询盘" }).waitFor();
      const leads = page.getByRole("region", { name: "网站询盘" });
      await leads.getByPlaceholder("搜索编号、公司、联系人或邮箱").fill("Inquiry roster");
      await leads.getByRole("button", { name: "查询" }).click();
      await checkPages(leads, leads.locator("tbody tr[data-row-key]"), numbered("Inquiry roster ", 21), 20);
      await page.goto(origin + "/dashboard/customers/" + fixture.crm + "/relations");
      await page.waitForURL(origin + "/dashboard/customers/" + fixture.crm);
      await page.goto(origin + "/dashboard/customers/mail/" + fixture.relatedMail + "?ep=2");
      await page.waitForURL(origin + "/dashboard/customers/" + fixture.crm + "?ep=2");
      assert.equal((await context.request.get(origin + "/api/mail/messages/" + fixture.ownId)).status(), 404);
      assert.deepEqual(remote, []);
      const { importWhatsApp } = await import("../../import-reviewed-whatsapp.mjs");
      const [waId] = await importWhatsApp(owner.id,[fixture.daily.whatsapp],true);
      try {
        await page.goto(origin+"/dashboard?date=2023-06-11");
        await page.getByRole("link",{name:/查看客户与对话依据/}).click();
        await page.waitForURL(origin+"/dashboard/customers/"+waId);
        await page.getByText(/查看 WhatsApp 对话依据/).click();
        await page.getByText("Fixture conversation",{exact:true}).waitFor();
        await page.goto(origin+"/dashboard/followups?queue=all&q=Fixture%20WhatsApp%20inquiry");
        const whatsAppRow = page.getByRole("region",{name:"工作清单"}).locator("details").filter({hasText:fixture.daily.whatsapp.title}).first();
        await whatsAppRow.locator("summary").first().click();
        await whatsAppRow.getByText("WhatsApp 询盘，转交待核实",{exact:true}).waitFor();
        assert.equal(await whatsAppRow.getByRole("link",{name:/打开客户档案/}).getAttribute("href"),"/dashboard/customers/"+waId);
        const chatPopup = page.waitForEvent("popup");
        await whatsAppRow.getByRole("link",{name:/查看 WhatsApp 对话依据/}).click();
        const chatPage = await chatPopup;
        await chatPage.waitForURL(url=>url.pathname==="/dashboard/customers/"+waId && /^#whatsapp-\d+$/.test(url.hash));
        const section = chatPage.locator(new URL(chatPage.url()).hash);
        await section.getByText(/查看 WhatsApp 对话依据/).click();
        await section.getByText("Fixture conversation",{exact:true}).waitFor();
        await chatPage.close();
        passed("WhatsApp handoff opens the matching customer's conversation at "+viewport.width+"px");
        await page.goto(origin+"/dashboard/customers?view=board");
        await page.getByRole("link",{name:/WhatsApp 客户与邮件核对/}).click();
        await page.getByRole("heading",{name:"已核到网站或平台通知 · 1"}).waitFor();
        await page.getByRole("link",{name:"Fixture WhatsApp inquiry"}).click();
        await page.waitForURL(origin+"/dashboard/customers/"+waId);
      } finally {
        const customerId=BigInt(waId);
        await db.customerActivity.deleteMany({where:{customerId}});
        await db.customerContact.deleteMany({where:{customerId}});
        await db.lead.deleteMany({where:{leadNo:fixture.daily.whatsapp.key}});
        await db.customer.delete({where:{id:customerId}});
      }
      await context.close();
      const session = mobile
        ? await login(viewport,sales,"/dashboard/followups?deal=won","/login?deal=won&view=followups")
        : await login(viewport,sales,"/dashboard/customers?deal=won","/login?deal=won"),
        salesPage = session.page;
      const salesWon = salesPage.getByRole("region", { name: "客户名册" });
      await salesWon.getByRole("heading", { name: /已成交客户/ }).waitFor();
      assert.deepEqual((await salesWon.locator("article h3").allTextContents()).sort(),
        ["Fixture Crane Plant", ...directory.filter((r) => r.won && r.owner === sales.username).map((r) => r.company)].sort());
      if (mobile) {
        await nav(salesPage,mobile,"客户档案");
        await salesPage.getByRole("region",{name:"客户档案",exact:true}).waitFor();
      } else {
        await salesWon.getByRole("link", { name: "查看所有成交状态" }).click();
        await salesPage.waitForURL((u) => !u.searchParams.has("deal"));
      }
      await search(salesPage, "Bridge welding fixtures");
      const salesRow = salesPage.locator("article[data-customer-key]").filter({ hasText: "Fixture Crane Plant" });
      assert.match(await salesRow.locator("[data-mail-count]").innerText(), /^12\s*封$/);
      await salesRow.getByRole("link", { name: "Fixture Crane Plant", exact: true }).click();
      const activityTitles = ["Fixture sales original", ...numbered("Older fixture envelope ", 11)];
      const salesTimeline = salesPage.getByRole("region", { name: "客户邮件往来" });
      await salesTimeline.getByText(/按业务员绑定邮箱/).waitFor();
      await salesTimeline.getByText("已登记往来", { exact: true }).click();
      await checkPages(salesTimeline, salesTimeline.locator("article"), activityTitles, 10);
      await salesPage.getByRole("link", { name: "查看原件" }).click();
      await salesPage.waitForURL(url => url.pathname === "/dashboard/mail/" + fixture.ownId);
      await salesPage.getByText(/Fixture record 028/).waitFor();
      const mailTime = salesPage.getByRole("region", { name: "收件原件" }).locator("time").first();
      const instant = await mailTime.getAttribute("datetime");
      assert.equal(await mailTime.innerText(), new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      }).format(new Date(instant)) + " 北京时间");
      await salesPage.getByRole("link", { name: /返回来源/ }).click();
      await salesPage.waitForURL(url => url.searchParams.get("mailView") === "mail" && url.searchParams.get("mailPage") === "1");
      await salesPage.getByRole("button", { name: /返回客户列表/ }).click();
      await salesPage.getByRole("button", { name: "新增客户" }).click();
      await salesPage.getByRole("dialog").waitFor();
      await salesPage.keyboard.press("Escape");
      assert.equal((await session.context.request.get(origin + "/dashboard/customers/history-fixture-pending")).status(), 404);
      const hidden = await session.context.request.get(origin + "/api/mail/messages/" + fixture.inboxId);
      assert.equal(hidden.status(), 404);
      const unavailable = await session.context.request.get(
        origin +
          "/dashboard/mail/evidence?source=inbox&id=" +
          fixture.inboxId +
          "&account=" +
          fixture.inboxBox +
          "&generation=0",
      );
      assert.equal(unavailable.status(), 404);
      const restricted = await session.context.request.get(origin + "/dashboard/customers/" + fixture.independent);
      assert.equal(restricted.status(), 404);
      const queueRestricted = await session.context.request.get(origin + queuePath, { maxRedirects: 0 });
      assert.equal(queueRestricted.status(), 307);
      assert.equal(queueRestricted.headers().location, "/dashboard");
      await salesPage.goto(origin+"/dashboard?date="+fixture.daily.date);
      const salesDaily = salesPage.getByRole("region",{name:"询盘明细"});
      await salesDaily.getByText("rep-only@daily-casting.invalid",{exact:true}).waitFor();
      assert.equal(await salesDaily.getByRole("article").count(),1);
      assert.equal(await salesPage.getByRole("region",{name:"当日转发线索"}).count(),0);
      if (mobile) await salesPage.getByRole("button",{name:"打开导航"}).click();
      const salesNav = salesPage.getByRole("navigation",{name:"主导航"});
      await salesNav.getByRole("link",{name:"我的工作台",exact:true}).waitFor();
      assert.equal(await salesNav.getByRole("link",{name:"网站询盘",exact:true}).count(),0);
      if (mobile) await salesPage.keyboard.press("Escape");
      if (!mobile) {
        const datedPath = "?date="+fixture.daily.pageDay+"&year=2023&page=2";
        const dated = await login(viewport,owner,"/dashboard"+datedPath,"/login"+datedPath);
        await dated.page.getByRole("region",{name:"询盘明细"}).getByRole("heading",{name:fixture.daily.pagedNames.at(-1)}).waitFor();
        await dated.page.clock.install();
        await dated.page.goto(origin+"/dashboard?date=2023-07-25");
        await dated.page.getByText("当天暂无已识别的询盘").waitFor();
        await dated.page.waitForLoadState("networkidle");
        const refreshed = await db.lead.create({data:{userId:owner.id,sourceType:"website",leadNo:"daily-refresh-test",
          companyName:"Brookside Assembly",title:"Fresh welding inquiry",createdAt:new Date("2023-07-25T12:30:00+08:00")}});
        try {
          await dated.page.clock.fastForward(61000);
          await dated.page.getByRole("heading",{name:"Brookside Assembly",exact:true}).waitFor();
          await dated.page.getByRole("link",{name:"2023-07-25，1 条询盘",exact:true}).waitFor();
          assert.equal(await dated.page.getByRole("region",{name:"询盘明细"}).getByRole("article").count(),1);
        } finally {
          await db.lead.delete({where:{id:refreshed.id}});
        }
        assert.deepEqual(dated.remote,[]);
        await dated.context.close();
      }
      const staff = await login(viewport, operator, "/console/users", "/console/login"),
        adminPage = staff.page;
      const adminUsers = adminPage.locator("main");
      const searchUsers = adminPage.getByPlaceholder("搜索用户名/邮箱/昵称");
      await searchUsers.fill("reserve-");
      await searchUsers.press("Enter");
      await checkPages(adminUsers, adminUsers.locator("tbody tr[data-row-key]"), numbered("reserve-", 21), 20);
      await searchUsers.fill(sales.username);
      await searchUsers.press("Enter");
      await adminPage.getByRole("button", { name: "创建用户" }).click();
      await adminPage.getByRole("dialog").getByText("团队角色", { exact: true }).waitFor();
      await adminPage.keyboard.press("Escape");
      await adminPage
        .getByRole("row")
        .filter({ hasText: sales.username })
        .getByRole("button", { name: "业务邮箱" })
        .click();
      await adminPage.getByRole("dialog").getByText("repone@staff.example.invalid", { exact: true }).waitFor();
      const mailbox = adminPage.getByRole("dialog");
      const salesHistory = directory
        .filter((r) => r.owner === sales.username)
        .flatMap((r, i) => Array.from({ length: (i % 4) + 1 }, (_, j) => r.company + " drawing revision " + (j + 1)));
      await checkPages(mailbox, mailbox.locator("article"), [...activityTitles, ...salesHistory], 10);
      assert.deepEqual(session.remote, []);
      assert.deepEqual(staff.remote, []);
      await session.context.close();
      await staff.context.close();
      passed(
        viewport.width +
          "px real clicks: " +
          "archive index counts and drill-down; clickable annual calendar, rolling and leap-year ranges, dated originals, pagination, role access, won follow-up scope and four independently selected sidebar follow-up groups, independently verified won customers and pagination, owner and search intersections, date sort, pages 20+4, profile, timeline 25+5, originals and role isolation",
      );
    }
  } finally {
    await browser.close();
    await db.inquiryAiQueue.deleteMany({ where: { userId: owner.id, seal: queueSeal } });
  }
}
