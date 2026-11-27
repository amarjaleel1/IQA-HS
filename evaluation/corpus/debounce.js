/**
 * Delay a function until the user stops typing.
 * Used by search boxes so a request is sent once, not on every keystroke.
 */
export function debounce(fn, waitMs = 250) {
  let timer = null;
  return function debounced(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), waitMs);
  };
}

export function throttle(fn, intervalMs = 100) {
  let last = 0;
  return (...args) => {
    const now = Date.now();
    if (now - last >= intervalMs) {
      last = now;
      fn(...args);
    }
  };
}
