import { type NextRequest } from "next/server";
import { getWebsiteLeadOwnerId, hasValidWebsiteLeadToken, WebsiteLeadError } from "./website-lead-ingest";
export function websiteReply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
export function websiteFailure(error: unknown) {
  return error instanceof WebsiteLeadError ? websiteReply({ ok: false, error: error.code }, error.status)
    : websiteReply({ ok: false, error: "integration_unavailable" }, 503);
}
export function authorizeWebsite(request: NextRequest) {
  if (!hasValidWebsiteLeadToken(request.headers.get("authorization"))) throw new WebsiteLeadError("unauthorized", 401);
  const ownerId = getWebsiteLeadOwnerId();
  const expected = request.headers.get("x-website-expected-owner");
  if (expected !== null && (!/^[1-9]\d{0,19}$/.test(expected)
      || BigInt(expected) > BigInt("18446744073709551615") || expected !== ownerId.toString()))
    throw new WebsiteLeadError("integration_owner_changed", 409);
  return ownerId;
}
export function authorizeWebsiteHumanOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin) return;
  // NextURL normalizes loopback names. Compare the browser Origin with the
  // actual HTTP Host, while retaining the request protocol and port.
  const authority = request.headers.get("host") || request.nextUrl.host;
  try {
    const expected = new URL(`${request.nextUrl.protocol}//${authority}`);
    if (expected.host !== authority.toLowerCase() || expected.pathname !== "/" || expected.username || expected.password
        || expected.search || expected.hash || new URL(origin).origin !== origin || origin !== expected.origin)
      throw new Error("origin_mismatch");
  } catch { throw new WebsiteLeadError("invalid_origin", 403); }
}
export async function websiteJson(request: NextRequest) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) throw new WebsiteLeadError("invalid_content_type", 415);
  const raw = await request.text();
  if (Buffer.byteLength(raw) > 24000) throw new WebsiteLeadError("payload_too_large", 413);
  try { return JSON.parse(raw); } catch { throw new WebsiteLeadError("invalid_payload", 400); }
}
