import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { SignJWT, jwtVerify } from "jose";
import { getJwtSecret } from "../../../src/lib/jwt-secret.ts";

test("JWT signing requires independent configured secrets in every environment", () => {
  const previous = { ...process.env };
  try {
    for (const mode of ["production", "development", "test"]) {
      process.env.NODE_ENV = mode;
      for (const name of ["JWT_SECRET", "JWT_ADMIN_SECRET"]) {
        delete process.env.JWT_SECRET;
        delete process.env.JWT_ADMIN_SECRET;
        assert.throws(() => getJwtSecret(name), /未配置/);
        for (const value of ["short", " ".repeat(64), " ".repeat(10) + "known-default" + " ".repeat(40),
          "replace_with_" + randomBytes(24).toString("hex")]) {
          process.env[name] = value;
          assert.throws(() => getJwtSecret(name));
        }
        const secret = randomBytes(32).toString("hex");
        process.env[name] = secret;
        assert.equal(new TextDecoder().decode(getJwtSecret(name)), secret);
        const other = name === "JWT_SECRET" ? "JWT_ADMIN_SECRET" : "JWT_SECRET";
        process.env[other] = " " + secret + " ";
        assert.throws(() => getJwtSecret(name), /独立/);
        delete process.env[other];
      }
    }
  } finally {
    for (const name of ["NODE_ENV", "JWT_SECRET", "JWT_ADMIN_SECRET"]) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});

test("rotated user and admin secrets reject old sessions and accept fresh sessions", async () => {
  const previous = { ...process.env };
  try {
    process.env.JWT_SECRET = randomBytes(32).toString("hex");
    process.env.JWT_ADMIN_SECRET = randomBytes(32).toString("hex");
    for (const name of ["JWT_SECRET", "JWT_ADMIN_SECRET"]) {
      const oldToken = await new SignJWT({ userId: "1" }).setProtectedHeader({ alg: "HS256" })
        .setExpirationTime("1m").sign(getJwtSecret(name));
      process.env[name] = randomBytes(32).toString("hex");
      await assert.rejects(jwtVerify(oldToken, getJwtSecret(name)));
      const freshToken = await new SignJWT({ userId: "1" }).setProtectedHeader({ alg: "HS256" })
        .setExpirationTime("1m").sign(getJwtSecret(name));
      assert.equal((await jwtVerify(freshToken, getJwtSecret(name))).payload.userId, "1");
      const other = name === "JWT_SECRET" ? "JWT_ADMIN_SECRET" : "JWT_SECRET";
      await assert.rejects(jwtVerify(freshToken, getJwtSecret(other)));
    }
  } finally {
    for (const name of ["JWT_SECRET", "JWT_ADMIN_SECRET"]) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});
