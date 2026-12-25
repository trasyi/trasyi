// 📌 Public-repo check: the tree must be publishable as-is.
// Fails on secret material, keystores, tailnet/private addresses, and
// credential-looking assignments. Reports file + category only, never values.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dir, '..');
const skipDirs = new Set(['node_modules', 'dist', '.git', 'build', '.gradle']);
const patterns: Array<{ category: string; re: RegExp; valueGroup?: number }> = [
  { category: 'private key material', re: /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/ },
  {
    category: 'tailnet CGNAT address',
    re: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/,
  },
  { category: 'GitHub token', re: /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/ },
  { category: 'AWS access key', re: /AKIA[0-9A-Z]{16}/ },
  { category: 'Slack token', re: /xox[baprs]-[A-Za-z0-9-]{10,}/ },
  { category: 'JWT', re: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  {
    category: 'credential assignment',
    re: /(?:^|[^A-Za-z])(?:token|secret|password|passwd|api[_-]?key)\s*[:=]\s*["']([^"'\s]{8,})["']/i,
    valueGroup: 1,
  },
  {
    category: 'env-style credential',
    re: /^\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API[_-]?KEY)[A-Z0-9_]*=([^\s#]{8,})/m,
    valueGroup: 1,
  },
  { category: 'bearer token literal', re: /Bearer\s+([A-Za-z0-9._-]{24,})/, valueGroup: 1 },
];
const placeholderRe =
  /^(?:\$|\{\{|<|x+$)|test|fake|example|dummy|sample|placeholder|change[-_]?me|your[-_]|choose/i;
const binaryExt = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|mp3|mp4|zip|pdf|jar|class)$/i;
const forbiddenExt = /\.(keystore|jks|p12|pem|key)$/i;

const problems: string[] = [];

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (skipDirs.has(entry)) continue;
    const p = join(dir, entry);
    const stat = lstatSync(p);
    if (stat.isSymbolicLink()) {
      problems.push(`${relative(root, p)}: symlink is not publishable as-is`);
      continue;
    }
    if (stat.isDirectory()) yield* walk(p);
    else yield p;
  }
}

for (const file of walk(root)) {
  const rel = relative(root, file);
  if (rel === 'bun.lock') continue;
  const base = rel.split('/').at(-1) ?? rel;
  if (forbiddenExt.test(rel)) {
    problems.push(`${rel}: forbidden key material file`);
    continue;
  }
  if (
    (base.startsWith('.env') && base !== '.env.example') ||
    base === 'keystore.properties' ||
    base === 'timetable.local.json' ||
    base.endsWith('.timetable.local.json')
  ) {
    problems.push(`${rel}: operator-only file must not be committed`);
    continue;
  }
  if (binaryExt.test(rel)) continue;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const { category, re, valueGroup } of patterns) {
    const match = text.match(re);
    if (!match) continue;
    if (valueGroup && placeholderRe.test(match[valueGroup]!)) continue;
    problems.push(`${rel}: ${category}`);
  }
}

if (problems.length > 0) {
  console.error('Public-repo check failed:\n' + problems.join('\n'));
  process.exit(1);
}
console.log('public-repo check ok');
