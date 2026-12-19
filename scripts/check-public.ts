// ------------------------------------------------------------
// Public-repo check: the tree must be publishable as-is.
// Fails on secret material, keystores, tailnet/private addresses, and
// credential-looking assignments. Reports file + category only, never values.
// ------------------------------------------------------------
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dir, '..');
const skipDirs = new Set(['node_modules', 'dist', '.git', 'build', '.gradle']);
const patterns: Array<{ category: string; re: RegExp }> = [
  { category: 'private key material', re: /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/ },
  {
    category: 'tailnet CGNAT address',
    re: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/,
  },
  {
    category: 'credential assignment',
    re: /(?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["'][^"'\s]{8,}["']/i,
  },
  { category: 'bearer token literal', re: /Bearer\s+[A-Za-z0-9._-]{24,}/ },
];
const forbiddenExt = /\.(keystore|jks|p12|pem|key)$/i;
const allowFiles = new Set(['scripts/check-public.ts']);

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (skipDirs.has(entry)) continue;
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

const problems: string[] = [];
for (const file of walk(root)) {
  const rel = relative(root, file);
  if (rel === 'bun.lock') continue;
  if (forbiddenExt.test(rel)) {
    problems.push(`${rel}: forbidden key material file`);
    continue;
  }
  if (allowFiles.has(rel)) continue;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const { category, re } of patterns) {
    if (re.test(text)) problems.push(`${rel}: ${category}`);
  }
}

if (problems.length > 0) {
  console.error('Public-repo check failed:\n' + problems.join('\n'));
  process.exit(1);
}
console.log('public-repo check ok');
