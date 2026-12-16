import { createServer, request, type IncomingHttpHeaders } from "node:http";
import { isIP } from "node:net";
import { verifyUserToken } from "../src/lib/auth";
import { origin, stateCookie } from "../src/lib/wecom";

const port = Number(process.env.CRM_GATEWAY_PORT || 3001);
const upstreamPort = Number(process.env.CRM_GATEWAY_UPSTREAM_PORT || 3000);
const host = new URL(origin).host;
const login = "/api/auth/wecom";
const callback = login + "/callback";
const business = /^\/api\/(customers|customer-contacts|followups|inquiry-reviews|mail|team|website-leads)(\/|$)/;
const whatsAppReceipt = /^\/api\/whatsapp\/reviews\/[1-9]\d{0,18}$/;
function cookie(header: string, key: string) {
  const matches = header.split(";").map(part => part.trim()).filter(part => part.startsWith(key + "="));
  return matches.length === 1 ? matches[0].slice(key.length + 1) : "";
}

const gateway = createServer(async (req, res) => {
  const finish = (status: number, redirect?: string) => {
    res.writeHead(status, { "cache-control": "private, no-store", ...(redirect ? { location: redirect } : {}) });
    res.end();
  };
  try {
    if (req.headers.host !== host) return finish(404);
    const raw = req.url || "/";
    const path = raw.split("?")[0];
    const publicFile = /^\/(?:brand\/|_next\/static\/)/.test(path);
    if (publicFile && (/%(?:2f|5c|25)/i.test(path) || decodeURIComponent(path).split("/").some(s => s === "." || s === ".."))) return finish(404);
    if ((!publicFile && !/^\/[\w./~-]*$/.test(path)) || path.includes("//") || path.split("/").some(s => s === "." || s === "..")) return finish(404);
    const oauth = path === login || path === callback;
    const publicLogin = path === "/" || path === "/login";
    const page = path === "/dashboard" || path.startsWith("/dashboard/");
    const image = path === "/_next/image";
    const imagePath = image ? new URL(raw, origin).searchParams.get("url") || "" : "";
    const publicAsset = publicFile || imagePath === "/brand/logo.svg" ||
      ["/favicon.ico","/icon.png","/customer-world.svg"].includes(path);
    const asset = image || publicAsset;
    const receipt = whatsAppReceipt.test(path);
    const passwordLogin = path === "/api/auth/login";
    if (!oauth && !publicLogin && !page && !asset && !receipt && !passwordLogin &&
      !business.test(path) && !["/api/auth/session", "/api/auth/logout"].includes(path)) return finish(404);
    if (receipt && req.method !== "POST") return finish(405);
    const read = req.method === "GET" || req.method === "HEAD";
    if ((oauth || publicLogin || page || asset) && !read) return finish(405);
    if (passwordLogin && req.method !== "POST") return finish(405);
    if (!read && req.headers.origin !== origin) return finish(403);
    const rawCookie = req.headers.cookie || "";
    let target = raw;
    const headers: IncomingHttpHeaders = { host, "x-forwarded-proto": "https" };
    if (oauth) {
      target = path;
      if (path === callback) {
        const query = new URL(raw, origin).searchParams;
        target += "?" + new URLSearchParams({ state: query.get("state") || "", code: query.get("code") || "" });
        headers.cookie = stateCookie + "=" + cookie(rawCookie, stateCookie);
      }
    } else {
      const token = cookie(rawCookie, "crm_user_token");
      if (!publicLogin && !passwordLogin && !publicAsset) {
        const actor = token && await verifyUserToken(token);
        if (!actor) return page ? finish(302, "/login") : finish(401);
        headers.cookie = "crm_user_token=" + token;
      } else if (publicLogin && token) {
        headers.cookie = "crm_user_token=" + token;
      }
      if (passwordLogin) {
        const visitorIp = req.headers["cf-connecting-ip"];
        if (typeof visitorIp === "string" && isIP(visitorIp)) headers["x-real-ip"] = visitorIp;
      }
      if (image) {
        if (!/^\/brand\/(?:companies\/)?[\p{L}\p{N} &_.~-]+\.(?:png|webp)$/u.test(decodeURIComponent(imagePath))) return finish(404);
      }
      for (const key of ["accept","content-type","content-length","origin","rsc","next-router-state-tree","next-router-prefetch","next-url","if-none-match","user-agent"]) {
        if (req.headers[key] !== undefined) headers[key] = req.headers[key];
      }
    }
    if (!read) {
      headers.host = "127.0.0.1:" + upstreamPort;
      headers.origin = "http://" + headers.host;
      headers["x-forwarded-proto"] = "http";
    }
    const proxy = request({ hostname: "127.0.0.1", port: upstreamPort, path: target, method: req.method, headers }, upstream => {
      const out = { ...upstream.headers, "cache-control": "private, no-store" };
      delete out.connection;
      delete out["transfer-encoding"];
      res.writeHead(upstream.statusCode || 502, out);
      upstream.on("error", () => res.destroy());
      upstream.pipe(res);
    });
    proxy.on("error", () => res.headersSent ? res.destroy() : finish(502));
    res.on("close", () => proxy.destroy());
    if (oauth) proxy.end();
    else req.pipe(proxy);
  } catch {
    if (!res.headersSent) finish(503);
    else res.destroy();
  }
});

gateway.listen(port, "127.0.0.1", () => {
  const address = gateway.address();
  if (address && typeof address !== "string") process.send?.(address.port);
});
