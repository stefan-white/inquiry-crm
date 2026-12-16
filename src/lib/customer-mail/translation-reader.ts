// Only a server-confirmed final record makes a part eligible for reuse on retry.
export async function readTranslationPart(response: Response, preview: (text: string) => void) {
  if (!response.body) throw Error("Missing response");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let text = "";
  let complete = false;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const lines = (pending + next.value).split("\n");
      pending = lines.pop() || "";
      for (const line of lines) {
        const event = JSON.parse(line);
        if (complete || event.error) throw Error("Translation interrupted");
        if (event.done === true) complete = true;
        else if (typeof event.delta === "string") text += event.delta;
        else throw Error("Invalid translation");
      }
      if (text) preview(text);
    }
    if (!complete || pending || !text.trim()) throw Error("Partial translation");
    return text;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
