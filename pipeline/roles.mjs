// Role key, role records, report parsing.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);

export function roleKey(url, urlKey) {
  const posting = urlKey.aggregatorPostingId(url);
  const id = posting ? `${posting.domain}:${posting.id}` : urlKey.normalizeUrl(url);
  return createHash('sha256').update(id).digest('hex').slice(0, 16);
}

export const keyFor = (config, url) => roleKey(url, require(join(config.careerOpsDir, 'url-key.mjs')));

const rolePath = (config, key) => join(config.dataDir, 'pipeline-state', 'roles', `${key}.json`);

// The file is shared between machines and its values become paths: one that does not fit its name is ignored.
export function readRole(config, url) {
  const key = keyFor(config, url);
  try {
    const role = JSON.parse(readFileSync(rolePath(config, key), 'utf8'));
    return role?.key === key && (!role.cv || role.cv.path === `output/cv-${key}.pdf`) ? role : null;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

export function writeRole(config, role) {
  const path = rolePath(config, role.key);
  mkdirSync(join(path, '..'), { recursive: true });
  // Rename, so a killed process never leaves half a record.
  writeFileSync(`${path}.tmp`, JSON.stringify(role, null, 2));
  renameSync(`${path}.tmp`, path);
}

const unquote = (s) => {
  const v = s.trim();
  try { if (v.startsWith('"')) return JSON.parse(v); } catch { /* keep as written */ }
  return v.replace(/^(["'])(.*)\1$/, '$2');
};

export function parseReport(markdown) {
  const md = markdown.replace(/\r/g, '');
  const field = (name) => md.match(new RegExp(`^\\*\\*${name}:\\*\\*[ \\t]*(.*)$`, 'm'))?.[1].trim() ?? '';
  const summary = md.match(/^## Machine Summary\s*```ya?ml\n([\s\S]*?)^```/m)?.[1] ?? '';
  const scalar = (name) => unquote(summary.match(new RegExp(`^${name}:(.*)$`, 'm'))?.[1] ?? '');
  const list = (name) => [...(summary.match(new RegExp(`^${name}:[ \\t]*\\n((?:[ \\t]+-.*\\n?)+)`, 'm'))?.[1] ?? '')
    .matchAll(/-[ \t]+(.*)/g)].map((m) => unquote(m[1]));
  const heading = md.match(/^# [^:\n]+:\s*(.+?)\s+[—–]\s+(.+)$/m);
  const verdict = md.match(/^## Verdict.*\n+(.+)$/m)?.[1] ?? field('Decision');
  const score = scalar('score').match(/^(\d+(?:\.\d+)?)(?![\d.])/)
    ?? field('Score').match(/^(\d+(?:\.\d+)?)\s*\/\s*5\b/);
  return {
    url: field('URL'),
    company: scalar('company') || heading?.[1] || '',
    title: scalar('role') || heading?.[2] || '',
    score: score ? Number(score[1]) : null,
    verdict: verdict.replace(/\*\*/g, '').trim(),
    gaps: [...list('hard_stops'), ...list('soft_gaps')],
  };
}
