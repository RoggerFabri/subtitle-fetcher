import { fmt } from './utils.js';

// The fetch-all queue: runs title ids through `run` with bounded concurrency,
// lets in-flight work finish after stop(), and auto-stops when too many titles
// in a row come back with nothing downloaded (a provider is likely out of
// downloads). Pure logic — no DOM — so tests can drive it in Node.
export function createQueue({ ids, run, concurrency = 2, emptyStopAfter = 5, onProgress = () => {} }) {
  const total = ids.length;
  let next = 0;
  let stoppedReason = null;
  const active = new Set(); // ids whose run() promise is currently pending
  const doneIds = new Set(); // ids whose run() has settled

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
        active.add(ids[i]);
        try {
          result = await run(ids[i]);
        } catch {
          result = null; // a rejected fetch counts as an empty result
        } finally {
          active.delete(ids[i]);
          doneIds.add(ids[i]);
        }
        const got = result?.downloaded || 0;
        downloaded += got;
        done += 1;
        emptyStreak = got === 0 ? emptyStreak + 1 : 0;
        if (!stoppedReason && emptyStreak >= emptyStopAfter) stoppedReason = 'empty';
        onProgress({ done, total, downloaded, running: !stoppedReason && next < total,
          activeIds: [...active], doneIds: [...doneIds] });
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, worker));
    return { done, total, downloaded, stoppedReason };
  }

  return { start, stop };
}

// The fetch-all status line. Pure so tests can pin the wording; consumers must
// use the id sets from onProgress, never positions (completion is out of order).
export function queueStatusText(done, total, downloaded) {
  const titles = `Fetching ${fmt(done)} of ${fmt(total)} titles`;
  return downloaded > 0 ? `${titles} · ${fmt(downloaded)} subtitle${downloaded === 1 ? '' : 's'} so far` : titles;
}
