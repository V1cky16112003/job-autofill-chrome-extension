// A small stand-in for the career-ops file of the same name, so the tests run on a fresh clone.
// Only what pipeline/roles.mjs uses. Set CAREER_OPS_DIR to test against a real career-ops.
const parse = (raw) => { try { return new URL(raw); } catch { return null; } };

export function aggregatorPostingId(raw) {
  const url = parse(raw);
  if (!url || !/(^|\.)linkedin\.com$/.test(url.hostname)) return null;
  const id = url.searchParams.get('currentJobId') ?? url.pathname.match(/^\/jobs\/view\/(?:.*-)?(\d{7,})\/?$/)?.[1];
  return id ? { domain: 'linkedin.com', id } : null;
}

export function normalizeUrl(raw) {
  const url = parse(raw);
  if (!url) return '';
  for (const name of [...url.searchParams.keys()]) if (/^utm_/.test(name)) url.searchParams.delete(name);
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url.href.replace(/\/$/, '');
}
