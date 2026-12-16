import { randomUUID, createHash } from "node:crypto";
import type { NextRequest } from "next/server";
import { getUserFromRequest } from "./api-utils";
import { audit, findMember } from "./wecom";

function reference(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const text = String(value);
  return /^(?:[0-9]+|[a-f0-9]{24,64})$/.test(text) ? text : createHash("sha256").update(text).digest("hex");
}

export function auditWecomWrite<A extends unknown[]>(handler: (req: NextRequest, ...args: A) => Promise<Response>) {
  return async (req: NextRequest, ...args: A) => {
    const actor = await getUserFromRequest(req);
    if (!actor?.wecomMemberId) return handler(req, ...args);
    const member = await findMember(actor.wecomMemberId);
    if (!member || member.userId !== actor.userId) return new Response(null, { status: 403 });
    const event = randomUUID();
    const body = req.headers.get("content-type")?.startsWith("application/json")
      ? await req.clone().json().catch(() => null) : null;
    await audit(member, { event, phase: "start", method: req.method, path: req.nextUrl.pathname,
      target: reference(body?.mkey ?? body?.id ?? body?.customerId ?? body?.dossierId),
      action: typeof body?.action === "string" && /^[a-z_-]{1,32}$/i.test(body.action) ? body.action : undefined });
    let status = 500;
    try {
      const response = await handler(req, ...args);
      status = response.status;
      return response;
    } finally {
      await audit(member, { event, phase: "finish", status });
    }
  };
}
