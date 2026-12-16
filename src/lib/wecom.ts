import { readFile, appendFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";

const configuredOrigin = new URL(process.env.CRM_PUBLIC_ORIGIN || "https://crm.global.example.invalid");
if (configuredOrigin.protocol !== "https:" || configuredOrigin.username || configuredOrigin.password ||
  configuredOrigin.pathname !== "/" || configuredOrigin.search || configuredOrigin.hash) {
  throw new Error("CRM_PUBLIC_ORIGIN 必须是没有路径和认证信息的 HTTPS 站点地址");
}
export const origin = configuredOrigin.origin;
export const stateCookie = "__Host-crm_wecom_state";
export const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/" };

const binding = z.object({ name: z.string().min(1), userId: z.string().regex(/^[1-9]\d*$/) });
export type Member = z.infer<typeof binding> & { memberId: string };

export async function findMember(memberId: string): Promise<Member | null> {
  const file = process.env.CRM_WECOM_MEMBERS;
  if (!file) return null;
  const bindings = z.record(z.string(), binding).parse(JSON.parse(await readFile(file, "utf8")));
  return Object.hasOwn(bindings, memberId) ? { ...bindings[memberId], memberId } : null;
}

function setting(key: string) {
  const value = process.env[key];
  if (!value) throw new Error("企业微信配置不完整");
  return value;
}

export function loginURL(state: string) {
  const url = new URL("https://login.work.weixin.qq.com/wwlogin/sso/login");
  url.search = new URLSearchParams({ login_type: "CorpApp", appid: setting("CRM_WECOM_CORP_ID"),
    agentid: setting("CRM_WECOM_AGENT_ID"), redirect_uri: origin + "/api/auth/wecom/callback", state }).toString();
  return url;
}

const reply = z.object({ errcode: z.number().optional(), access_token: z.string().optional(),
  userid: z.string().optional(), status: z.number().optional() });
async function query(path: string, params: Record<string, string>) {
  const url = new URL(path, "https://qyapi.weixin.qq.com/cgi-bin/");
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("企业微信接口不可用");
  const data = reply.parse(await response.json());
  if (data.errcode) throw new Error("企业微信未授权");
  return data;
}

export async function exchange(code: string) {
  const secret = (await readFile(setting("CRM_WECOM_SECRET_FILE"), "utf8")).trim();
  const { access_token } = await query("gettoken", { corpid: setting("CRM_WECOM_CORP_ID"), corpsecret: secret });
  if (!access_token) throw new Error("企业微信接口不可用");
  const { userid } = await query("auth/getuserinfo", { code, access_token });
  if (!userid) return null;
  const member = await findMember(userid);
  if (!member) return null;
  const profile = await query("user/get", { userid, access_token });
  return profile.userid === userid && profile.status === 1 ? member : null;
}

export async function audit(member: Member, details: Record<string, unknown>) {
  const file = join(dirname(setting("CRM_WECOM_MEMBERS")), "wecom-operations.jsonl");
  await appendFile(file, JSON.stringify({ at: new Date().toISOString(), ...member, ...details }) + "\n", { mode: 0o600 });
}
