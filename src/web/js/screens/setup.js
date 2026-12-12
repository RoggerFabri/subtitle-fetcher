// First-run checklist state, derived from data already on screen (GET /api/health
// and /api/report): no new API. Pure — no DOM — so tests can drive it in Node.
export function setupSteps(health, media) {
  const providers = health?.providers || {};
  const provider = Object.values(providers).some(p => p?.configured && p?.enabled);
  const scanned = (media || []).some(m => (m.total_count || 0) > 0);
  return { provider, scanned, done: provider && scanned };
}
