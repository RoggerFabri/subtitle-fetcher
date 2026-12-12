// The fetch-all queue: runs title ids through `run` with bounded concurrency,
// lets in-flight work finish after stop(), and auto-stops when too many titles
// in a row come back with nothing downloaded (a provider is likely out of
// downloads). Pure logic — no DOM — so tests can drive it in Node.
export function createQueue({ ids, run, concurrency = 2, emptyStopAfter = 5, onProgress = () => {} }) {
  const total = ids.length;
  let next = 0;
  let stoppedReason = null;

  function stop() {
    // A stop that skips nothing — every id is already in flight — is not a
    // user stop; the queue just finishes normally.
    if (!stoppedReason && next < total) stoppedReason = 'user';
  }

  async function start() {
    let done = 0;
    let downloaded = 0;
    let emptyStreak = 0;

    async function worker() {
      while (!stoppedReason) {
        const i = next++;
        if (i >= total) return;
        let result;
        try {
          result = await run(ids[i]);
        } catch {
          result = null; // a rejected fetch counts as an empty result
        }
        const got = result?.downloaded || 0;
        downloaded += got;
        done += 1;
        emptyStreak = got === 0 ? emptyStreak + 1 : 0;
        if (!stoppedReason && emptyStreak >= emptyStopAfter) stoppedReason = 'empty';
        onProgress({ done, total, downloaded, running: !stoppedReason && next < total });
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
    return { done, total, downloaded, stoppedReason };
  }

  return { start, stop };
}
