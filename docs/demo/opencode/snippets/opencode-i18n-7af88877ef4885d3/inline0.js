export function takeBootLocale(id) {
  const boot = globalThis.opencodeInitialLocale;
  if (Array.isArray(boot) && boot[0] === id && typeof boot[1] === 'string') {
    globalThis.opencodeInitialLocale = null;
    return boot[1];
  }
  return null;
}
export async function fetchLocaleText(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: status ${r.status}`);
  return await r.text();
}
