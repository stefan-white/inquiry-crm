import { getRequiredEnv } from "./runtime-env";

export function getJwtSecret(name: "JWT_SECRET" | "JWT_ADMIN_SECRET"): Uint8Array {
  const value = getRequiredEnv(name);
  const other = name === "JWT_SECRET" ? "JWT_ADMIN_SECRET" : "JWT_SECRET";
  if (
    value.length < 32 ||
    /replace[_ -]?with|change[_ -]?me|your[_ -]?(?:jwt|secret)|development[_ -]?secret/i.test(value) ||
    value === process.env[other]?.trim()
  ) {
    throw new Error(`${name} 必须配置独立的随机密钥，至少 32 个字符`);
  }
  return new TextEncoder().encode(value);
}
