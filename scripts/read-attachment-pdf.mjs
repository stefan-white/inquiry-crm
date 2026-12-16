import { fileURLToPath } from "node:url";

const maxPdfBytes = 2 * 1024 * 1024;
const pageLimit = 6;
const textLimit = 3000;
async function extract(bytes) {
  if (bytes.subarray(0, 5).toString() !== "%PDF-") return { status: "decode_failed" };
  globalThis.DOMMatrix ??= class DOMMatrix {};
  globalThis.ImageData ??= class ImageData {};
  globalThis.Path2D ??= class Path2D {};
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const asset = name => fileURLToPath(new URL(`../node_modules/pdfjs-dist/${name}/`, import.meta.url));
  const task = getDocument({
    data: new Uint8Array(bytes), cMapUrl: asset("cmaps"), cMapPacked: true, standardFontDataUrl: asset("standard_fonts"),
    useWorkerFetch: false, useWasm: false, useSystemFonts: false, disableFontFace: true, enableXfa: false,
    isEvalSupported: false, stopAtErrors: true, verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    let preview = "";
    for (let pageNumber = 1; pageNumber <= Math.min(pdf.numPages, pageLimit) && preview.length < textLimit; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items.flatMap(item => "str" in item ? [`${item.str}${item.hasEOL ? "\n" : " "}`] : [])
        .join("").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").trim();
      if (text) preview = `${preview}${preview ? "\n\n" : ""}${text}`.slice(0, textLimit);
      page.cleanup();
    }
    return preview ? { status: "preview", preview } : { status: "no_text" };
  } catch (error) {
    return { status: error?.name === "PasswordException" ? "protected" : "decode_failed" };
  } finally {
    await task.destroy();
  }
}

const chunks = [];
let size = 0;
for await (const chunk of process.stdin) {
  size += chunk.length;
  if (size > maxPdfBytes) {
    process.stdout.write(JSON.stringify({ status: "decode_failed" }));
    process.exit(0);
  }
  chunks.push(chunk);
}
try {
  process.stdout.write(JSON.stringify(await extract(Buffer.concat(chunks))));
} catch {
  process.stdout.write(JSON.stringify({ status: "decode_failed" }));
}
