export function initialPointer() {
  const hoverNone = matchMedia('(hover: none)').matches;
  const coarse = matchMedia('(pointer: coarse)').matches;
  return (hoverNone ? 1 : 0) | (hoverNone && coarse ? 2 : 0);
}
export function initialCpuCanvasOnly() {
  return !(globalThis.navigator && 'gpu' in globalThis.navigator) || globalThis.RUNE_CPU_FIRST === 'only';
}
export function watchPermanentCpuCanvas(onChange) {
  const permanentMarks = new Set(['web.gpu.failed', 'web.handover.failed']);
  let settled = false;
  let obs = null;
  const finishPermanent = () => {
    if (settled) return;
    settled = true;
    obs?.disconnect();
    window.removeEventListener('runegpufallback', onFallback);
    onChange(true);
  };
  const onFallback = () => finishPermanent();
  window.addEventListener('runegpufallback', onFallback);
  if (typeof PerformanceObserver !== 'undefined') {
    obs = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (settled) return;
        if (permanentMarks.has(entry.name)) {
          finishPermanent();
          return;
        }
        if (entry.name === 'web.gpu.lost') {
          onChange(true);
        } else if (entry.name === 'web.gpu.restored') {
          onChange(false);
        }
      }
    });
    try { obs.observe({ type: 'mark', buffered: true }); } catch {}
  }
}
export function watchKeyboardDismiss(onDismiss) {
  let touchDown = 0;
  window.addEventListener('touchstart', () => { touchDown++; }, { passive: true, capture: true });
  const end = () => { touchDown = Math.max(0, touchDown - 1); };
  window.addEventListener('touchend', end, { passive: true, capture: true });
  window.addEventListener('touchcancel', end, { passive: true, capture: true });
  window.addEventListener('focusout', ev => {
    const tag = ev.target?.tagName;
    if (tag !== 'TEXTAREA' && tag !== 'INPUT') return;
    queueMicrotask(() => {
      if (touchDown > 0) return;
      const a = document.activeElement?.tagName;
      if (a === 'TEXTAREA' || a === 'INPUT') return;
      onDismiss();
    });
  });
}
export function watchDevicePixelRatio(onChange) {
  const read = () => {
    const dpr = window.devicePixelRatio;
    return typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0 ? dpr : 0;
  };
  let last = read();
  let media = null;
  let rafId = 0;
  const watch = () => {
    media?.removeEventListener('change', onMediaChange);
    media = null;
    if (last <= 0 || typeof matchMedia !== 'function') return;
    let m = matchMedia(`(resolution: ${last}dppx)`);
    if (!m.matches) {
      const wk = matchMedia(`(-webkit-device-pixel-ratio: ${last})`);
      if (wk.matches) m = wk;
    }
    media = m;
    media.addEventListener('change', onMediaChange, { once: true });
  };
  const check = (rewatchIfUnchanged) => {
    const next = read();
    if (next === last) {
      if (rewatchIfUnchanged) watch();
      return;
    }
    last = next;
    watch();
    if (next > 0) onChange(next);
  };
  const onMediaChange = () => check(true);
  const onResize = () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      check(false);
    });
  };
  watch();
  window.addEventListener('resize', onResize, { passive: true });
}
