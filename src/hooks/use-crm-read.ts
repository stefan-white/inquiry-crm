"use client";
import { useCallback, useEffect, useRef, useState } from "react";

// A filter change or a manual retry supersedes the previous read, including
// its failure/loading state. Callers decide how their own empty result looks.
export function useCrmRead<T>(url: string, apply: (data: T) => void) {
  const active = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const refresh = useCallback(async () => {
    active.current?.abort();
    const c = new AbortController();
    active.current = c;
    setLoading(true);
    setFailed(false);
    try {
      const r = await fetch(url, { signal: c.signal, cache: "no-store" });
      if (!r.ok) throw Error();
      const result = await r.json();
      if (result.code !== 0 || result.data == null) throw Error();
      if (!c.signal.aborted) apply(result.data);
    } catch {
      if (!c.signal.aborted) setFailed(true);
    } finally {
      if (!c.signal.aborted) setLoading(false);
    }
  }, [url, apply]);
  useEffect(() => {
    void refresh();
    return () => active.current?.abort();
  }, [refresh]);
  return { loading, failed, refresh };
}
