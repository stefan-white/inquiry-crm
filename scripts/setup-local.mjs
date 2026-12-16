import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const template = await readFile(new URL("../.env.example", import.meta.url), "utf8");
const generated = ["JWT_SECRET", "JWT_ADMIN_SECRET", "MAIL_ENCRYPTION_KEY", "ADMIN_PASSWORD"]
  .reduce((text, name) => text.replace(new RegExp("^" + name + "=$", "m"),
    name + "=" + randomBytes(32).toString("hex")), template);
await writeFile(new URL("../.env", import.meta.url), generated, { flag: "wx", mode: 0o600 });
console.log("Created private .env with independent random secrets. Set DATABASE_URL before starting.");
