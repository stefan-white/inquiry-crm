import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./read-attachment-pdf.mjs", import.meta.url));
const library = fileURLToPath(new URL("../node_modules/pdfjs-dist/", import.meta.url));
const profile = "(version 1) (allow default) (deny network*) (deny file-write*)";

function readPdf(bytes, sandboxed) {
  return new Promise(resolve => {
    const command = sandboxed ? process.execPath : "/usr/bin/sandbox-exec";
    const sandbox = sandboxed ? [] : ["-p", profile, process.execPath];
    const child = execFile(command, [...sandbox, "--permission", `--allow-fs-read=${worker}`,
      `--allow-fs-read=${library}`, "--max-old-space-size=128", worker], {
      env: {}, timeout: 5000, killSignal: "SIGKILL", maxBuffer: 24 * 1024,
    }, (error, stdout) => {
      if (!error) {
        try {
          const result = JSON.parse(stdout);
          if (result.status === "preview" && typeof result.preview === "string" && result.preview.length <= 3000)
            return resolve(result);
          if (result.status === "no_text" || result.status === "protected") return resolve({ status: result.status });
        } catch {}
      }
      resolve({ status: "decode_failed" });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(bytes);
  });
}

export const readAttachmentPdf = bytes => readPdf(bytes, false);
export const readAttachmentPdfInCandidateSandbox = bytes => readPdf(bytes, true);
