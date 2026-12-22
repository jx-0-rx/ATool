export function fetchIconPack(url, baseUrl, maxBytes, onDone) {
  (async () => {
    const resolved = new URL(url, baseUrl || document.baseURI).href;
    const r = await fetch(resolved, { credentials: 'same-origin', redirect: 'manual' });
    if (r.type === 'opaqueredirect' || !r.ok) {
      await r.body?.cancel().catch(() => {});
      throw new Error(`${url}: HTTP ${r.status || 302}`);
    }
    const cl = Number(r.headers.get('content-length'));
    if (Number.isFinite(cl) && cl > maxBytes) {
      await r.body?.cancel().catch(() => {});
      throw new Error(`${url}: content-length ${cl} exceeds ${maxBytes} bytes`);
    }
    if (!r.body) {
      const text = await r.text();
      if (new TextEncoder().encode(text).byteLength > maxBytes) {
        throw new Error(`${url}: body exceeds ${maxBytes} bytes`);
      }
      return text;
    }
    const reader = r.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`${url}: body exceeds ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(out);
  })().then(
    text => onDone(true, text),
    err => onDone(false, err instanceof Error ? err.message : String(err)),
  );
}
