
export function fetchPsbcPack(relPath, hash16, baseUrl, maxBytes, timeoutMs, onDone) {
  (async () => {
    let query = `h=${encodeURIComponent(hash16)}`;
    if (typeof document !== 'undefined') {
      try {
        const raw = document.getElementById('page')?.textContent;
        const build = raw ? JSON.parse(raw)?.build : null;
        if (typeof build === 'string' && /^[A-Za-z0-9_-]+$/.test(build)) {
          query = `v=${encodeURIComponent(build)}`;
        }
      } catch {}
    }
    const base = baseUrl || (typeof document !== 'undefined' ? document.baseURI : '');
    const resolved = new URL(`${relPath}?${query}`, base).href;
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : 0;
    try {
      const init = ac ? { credentials: 'same-origin', redirect: 'manual', signal: ac.signal } : { credentials: 'same-origin', redirect: 'manual' };
      const r = await fetch(resolved, init);
      if (r.type === 'opaqueredirect' || !r.ok) {
        await r.body?.cancel().catch(() => {});
        throw new Error(`${relPath}: HTTP ${r.status || 302}`);
      }
      const ct = (r.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html')) {
        await r.body?.cancel().catch(() => {});
        throw new Error(`${relPath}: unexpected content-type ${ct}`);
      }
      const rawCl = r.headers.get('content-length');
      if (
        rawCl !== null &&
        rawCl.split(',').some(part => {
          const n = Number(part.trim());
          return Number.isFinite(n) && n > maxBytes;
        })
      ) {
        await r.body?.cancel().catch(() => {});
        throw new Error(`${relPath}: content-length exceeds ${maxBytes} bytes`);
      }
      if (!r.body) {
        const buf = await r.arrayBuffer();
        if (buf.byteLength > maxBytes) {
          throw new Error(`${relPath}: body exceeds ${maxBytes} bytes`);
        }
        return new Uint8Array(buf);
      }
      const reader = r.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(`${relPath}: body exceeds ${maxBytes} bytes`);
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
      return out;
    } catch (err) {
      if (ac && ac.signal.aborted) {
        throw new Error(`${relPath}: timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  })().then(
    bytes => onDone(true, bytes),
    err => onDone(false, err instanceof Error ? err.message : String(err)),
  );
}
