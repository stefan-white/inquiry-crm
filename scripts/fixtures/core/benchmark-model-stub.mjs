// Preloaded only by the loopback timing server for this disposable fixture.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { appendFileSync } from "node:fs";
import https from "node:https";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";

assert.match(new URL(process.env.DATABASE_URL).pathname, /^\/crm_session_mail_[a-f0-9]{12}$/);
assert.equal(process.env.MAIL_AI_API_KEY, "fixture-only");
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof first === "object" ? first.host : typeof args[1] === "string" ? args[1] : undefined;
  if (host && !["127.0.0.1", "::1", "localhost"].includes(host))
    throw Error("Timing server only permits loopback");
  return connect.apply(this, args);
};
https.request = (url, _options, onResponse) => {
  const wire = String(url);
  assert(
    ["https://api.openai.com/v1/responses", "https://api.openai.com/v1/chat/completions"].includes(wire),
  );
  const req = new EventEmitter();
  req.end = (raw) => {
    const payload = JSON.parse(raw);
    let message;
    if (wire.endsWith("/chat/completions")) {
      assert.equal(payload.response_format.json_schema.name, "website_inquiry_assessment");
      const data = {
        outcome: "qualified",
        summary: "示例询盘",
        reason: "合成规格齐全",
        nextStep: "核对夹具尺寸",
      };
      message = {
        model: payload.model,
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(data) } }],
      };
    } else {
      const finding = { judgment: "Fixture", refs: [1] };
      const data = {
        industry: finding,
        identity: finding,
        handoff: finding,
        next: "Verify",
        suggestedAction: "verify",
      };
      message = {
        status: "completed",
        model: payload.model,
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: payload.tools ? "Fixture public evidence" : JSON.stringify(data),
                ...(payload.tools && {
                  annotations: [
                    { type: "url_citation", url: "https://fixture.invalid/public", title: "Fixture" },
                  ],
                }),
              },
            ],
          },
        ],
      };
    }
    appendFileSync(
      process.env.CRM_MODEL_STUB_COUNT,
      wire.endsWith("/responses") ? "responses\n" : "assessment\n",
      { mode: 0o600 },
    );
    const res = Readable.from([JSON.stringify(message)]);
    res.statusCode = 200;
    onResponse(res);
  };
  return req;
};
syncBuiltinESMExports();
