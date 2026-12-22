export function hasWebLocks() {
  try {
    return typeof navigator !== 'undefined' && !!navigator.locks && typeof navigator.locks.request === 'function';
  } catch {
    return false;
  }
}
export function newAbortController() {
  try {
    return typeof AbortController === 'function' ? new AbortController() : undefined;
  } catch {
    return undefined;
  }
}
export function abortController(ac) {
  try {
    if (ac && typeof ac.abort === 'function') ac.abort();
  } catch {}
}
export function requestWebLock(name, ac, onSettled) {
  let settled = false;
  const settle = (granted, release, aborted) => {
    if (settled) return;
    settled = true;
    onSettled(granted, release, aborted);
  };
  const isAborted = (err) => {
    try {
      if (ac && ac.signal && ac.signal.aborted) return true;
    } catch {}
    try {
      return !!(err && err.name === 'AbortError');
    } catch {
      return false;
    }
  };
  try {
    if (!hasWebLocks()) {
      settle(false, undefined, false);
      return;
    }
    const signal = ac && ac.signal;
    const opts = signal ? { signal } : {};
    navigator.locks.request(name, opts, () => new Promise(resolve => {
      settle(true, resolve, false);
    })).catch(err => {
      settle(false, undefined, isAborted(err));
    });
  } catch (err) {
    settle(false, undefined, isAborted(err));
  }
}
