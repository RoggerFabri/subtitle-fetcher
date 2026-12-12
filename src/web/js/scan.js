import { state } from './state.js';
import { emit } from './events.js';
import { apiPostScan, apiGetScanStatus } from './api.js';
import { refreshReport } from './data.js';
import { setStatus, clearStatus } from './status.js';
import { toast, fmt } from './utils.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export function isScanning() {
  return state.scan.running;
}

function show(s) {
  state.scan = { running: true, current: s.current || 0, total: s.total || 0, source: s.source || '' };
  const auto = s.source === 'autoscan';
  const text = s.total > 0
    ? `${auto ? 'Auto-scan' : 'Scanning'} ${fmt(s.current)} of ${fmt(s.total)}`
    : (auto ? 'Auto-scan running' : 'Scanning your library');
  setStatus('scan', { text, progress: s.total > 0 ? s.current / s.total : undefined });
  emit('scan');
}

async function finish(message) {
  state.scan = { running: false, current: 0, total: 0, source: '' };
  clearStatus('scan');
  emit('scan');
  toast(message);
  await refreshReport();
}

let polling = false;

export async function startScan() {
  if (state.scan.running) return;
  try {
    await apiPostScan();
  } catch (err) {
    toast(`Couldn't start the scan. ${err.message || ''}`.trim(), { type: 'error' });
    return;
  }
  polling = true;
  show({ current: 0, total: 0 });
  try {
    for (;;) {
      await sleep(1000);
      let s;
      try { s = await apiGetScanStatus(); } catch { continue; }
      if (!s.running) break;
      show(s);
    }
  } finally {
    polling = false;
  }
  await finish('Scan finished');
}

// Scans started by the server's own schedule show up here too.
export function startAutoScanMonitor() {
  setInterval(async () => {
    if (polling) return;
    let s;
    try { s = await apiGetScanStatus(); } catch { return; }
    if (s.running) show(s);
    else if (state.scan.running) await finish('Auto-scan finished');
  }, 5000);
}
