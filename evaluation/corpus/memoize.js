/**
 * Memoize a pure function: results are kept in a Map keyed by the JSON of the arguments.
 * The map grows without bound, so use it only for small argument domains.
 */
export function memoize(fn) {
  const results = new Map();
  return (...args) => {
    const key = JSON.stringify(args);
    if (!results.has(key)) results.set(key, fn(...args));
    return results.get(key);
  };
}
