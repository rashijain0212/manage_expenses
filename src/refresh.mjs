// Refresh controller. Guarantees: one request at a time, results from an old
// session are discarded, unchanged data does not trigger a re-render, and
// failures back off instead of hammering the API.

export const BASE_INTERVAL = 60_000;
export const MAX_INTERVAL = 15 * 60_000;

export function createRefresher({ load, onData, onChecked, onError, now = Date.now }) {
  let epoch = 0, inFlight = null, failures = 0, fingerprint = null, lastSuccess = null;

  async function run() {
    if (inFlight) return inFlight;
    const mine = epoch;
    inFlight = (async () => {
      try {
        const result = await load();
        if (mine !== epoch) return "discarded";
        failures = 0;
        lastSuccess = now();
        const changed = result.fingerprint !== fingerprint;
        fingerprint = result.fingerprint;
        if (changed) onData(result, lastSuccess);
        else onChecked?.(lastSuccess);
        return changed ? "changed" : "unchanged";
      } catch (error) {
        if (mine !== epoch) return "discarded";
        failures += 1;
        onError(error);
        return "failed";
      } finally {
        if (mine === epoch) inFlight = null;
      }
    })();
    return inFlight;
  }

  return {
    run,
    // Forget everything, e.g. on sign-out. Any request still in the air is ignored.
    reset() { epoch += 1; inFlight = null; failures = 0; fingerprint = null; lastSuccess = null; },
    nextDelay(error) {
      const backoff = Math.min(MAX_INTERVAL, BASE_INTERVAL * 2 ** failures);
      return error?.code === "quota" ? Math.max(backoff, 2 * BASE_INTERVAL) : backoff;
    },
    get busy() { return inFlight !== null; },
    get failures() { return failures; },
    get lastSuccess() { return lastSuccess; },
  };
}
