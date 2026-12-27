// Thin bridge to the Tauri runtime (global API, no bundler plugin required).

function getTauri() {
  return window.__TAURI__ || null;
}

export function invoke(cmd, args = {}) {
  const t = getTauri();
  if (t && t.core && typeof t.core.invoke === 'function') {
    return t.core.invoke(cmd, args);
  }
  if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
    return window.__TAURI_INTERNALS__.invoke(cmd, args);
  }
  return Promise.reject(new Error(`Tauri API unavailable (command: ${cmd})`));
}

export function convertFileSrc(path) {
  const t = getTauri();
  if (t && t.core && typeof t.core.convertFileSrc === 'function') {
    return t.core.convertFileSrc(path);
  }
  if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.convertFileSrc === 'function') {
    return window.__TAURI_INTERNALS__.convertFileSrc(path);
  }
  // Fallback to the asset protocol URL shape used by Tauri v2.
  return `asset://localhost/${encodeURIComponent(path)}`;
}

export function listen(event, handler) {
  const t = getTauri();
  if (t && t.event && typeof t.event.listen === 'function') {
    return t.event.listen(event, handler);
  }
  return Promise.resolve(() => {});
}
