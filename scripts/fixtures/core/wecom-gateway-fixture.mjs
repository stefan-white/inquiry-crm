import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import path from "node:path";

export async function verifyWecomGateway({ root, fixtureEnv, port, sessions, credentials }) {
  const child = fork(path.join(root, "scripts/wecom-public-gateway.ts"), [], {
    cwd: root, execArgv: ["--import","tsx"], stdio: ["ignore","inherit","inherit","ipc"],
    env: { ...fixtureEnv, PATH: process.env.PATH, NODE_ENV: "production", CRM_GATEWAY_PORT: "0", CRM_GATEWAY_UPSTREAM_PORT: String(port) },
  });
  const stopped = once(child, "exit");
  try {
    const [bound] = await Promise.race([once(child, "message"), stopped.then(() => { throw Error("gateway startup failed"); })]);
    async function visit(resource, cookie = "", method = "GET", data, extraHeaders = {}) {
      return new Promise((resolve, reject) => {
        const req = request({host:"127.0.0.1",port:bound,path:resource,method,headers:{
          host:"crm.global.example.invalid", origin:"https://crm.global.example.invalid",cookie,"content-type":"application/json", ...extraHeaders,
        }}, res => {
          const chunks = [];
          res.on("data", chunk => chunks.push(chunk));
          res.on("end", () => resolve({
            status: res.statusCode, location: res.headers.location, cookies: res.headers["set-cookie"] ?? [],
            body: Buffer.concat(chunks).toString("utf8"),
          }));
        });
        req.on("error",reject); req.end(data && JSON.stringify(data));
      });
    }
    assert.equal((await visit("/")).status, 200);
    const loginPage = await visit("/login");
    assert.equal(loginPage.status, 200);
    assert.match(loginPage.body, /企业微信扫码登录/);
    assert.match(loginPage.body, /autocomplete="current-password"/i);
    const script = loginPage.body.match(/src="(\/_next\/static\/[^"]+\.js)"/);
    assert(script, "login page references a build script");
    assert.equal((await visit(script[1])).status, 200);
    assert.equal((await visit("/brand/logo.svg")).status, 200);
    assert.equal((await visit("/_next/image?url=%2Fbrand%2Fcompanies%2Fexample.png&w=128&q=75")).status, 401);
    assert.equal((await visit("/dashboard")).location, "/login");
    assert.equal((await visit("/api/auth/login", "", "GET")).status, 405);
    const passwordLogin = "/api/auth/login";
    assert.equal((await visit(passwordLogin, "", "POST", credentials, { origin: "https://other.invalid" })).status, 403);
    const login = await visit(passwordLogin, "", "POST", credentials, { "cf-connecting-ip": "192.0.2.10" });
    assert.equal(login.status, 200);
    assert.equal(JSON.parse(login.body).code, 0);
    assert.match(login.cookies[0], /^crm_user_token=/);
    assert.match(login.cookies[0], /;\s*Secure\b/i);
    assert.match(login.cookies[0], /;\s*HttpOnly\b/i);
    const passwordCookie = login.cookies[0].split(";")[0];
    assert.equal((await visit("/dashboard", passwordCookie)).status, 200);
    const badCredentials = { ...credentials, password: "wrong-fixture-password" };
    for (let attempt = 1; attempt <= 5; attempt++) {
      const failed = await visit(passwordLogin, "", "POST", badCredentials, {
        "cf-connecting-ip": "192.0.2.20", "x-real-ip": `198.51.100.${attempt}`,
      });
      assert.equal(failed.status, attempt === 5 ? 429 : 400);
    }
    assert.equal((await visit(passwordLogin, "", "POST", credentials, { "cf-connecting-ip": "192.0.2.20" })).status, 429);
    assert.equal((await visit(passwordLogin, "", "POST", credentials, { "cf-connecting-ip": "192.0.2.10" })).status, 200);
    assert.equal(new URL((await visit("/api/auth/wecom")).location).hostname, "login.work.weixin.qq.com");
    assert.equal((await visit("/api/auth/wecom/callback")).status, 400);
    assert.equal((await visit("/api/customers")).status, 401);
    assert.equal((await visit("/api/customers", passwordCookie)).status, 200);
    assert.equal((await visit("/api/customers", sessions.get("two"))).status, 401);
    for (const key of ["one","three"]) {
      assert.equal((await visit("/dashboard", sessions.get(key))).status, 200);
      assert.equal((await visit("/api/customers", sessions.get(key))).status, 200);
    }
    assert.equal((await visit("/api/admin/users", sessions.get("one"))).status, 404);
    assert.equal((await visit("/api/mail/collection", sessions.get("one"), "PUT", {})).status, 400);
  } finally {
    child.kill();
    await stopped;
  }
}
