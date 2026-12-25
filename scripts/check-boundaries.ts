// 📌 Enforced module boundaries (see DESIGN.md):
// - packages/contracts imports nothing from hub/web/tools.
// - hub domain imports only contracts + hub domain (pure logic, no infra).
// - hub infra imports contracts + domain + infra, never app/main.
// - apps/web imports only contracts (and its own files / npm deps).
// - tools/parity may import contracts + hub (it is a test harness).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dir, '..');
const areas: Array<{ dir: string; name: string; allowed: string[] }> = [
  { dir: 'packages/contracts', name: 'contracts', allowed: ['contracts'] },
  { dir: 'packages/hub/src/domain', name: 'hub-domain', allowed: ['contracts', 'hub-domain'] },
  {
    dir: 'packages/hub/src/infra',
    name: 'hub-infra',
    allowed: ['contracts', 'hub-domain', 'hub-infra'],
  },
  {
    dir: 'packages/hub/src',
    name: 'hub-app',
    allowed: ['contracts', 'hub-domain', 'hub-infra', 'hub-app'],
  },
  { dir: 'apps/web/src', name: 'web', allowed: ['contracts', 'web'] },
  {
    dir: 'tools/parity',
    name: 'parity',
    allowed: ['contracts', 'hub-domain', 'hub-infra', 'hub-app', 'parity'],
  },
];

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx)$/.test(entry)) yield p;
  }
}

function areaOf(path: string): string | null {
  const rel = relative(root, path);
  if (rel.startsWith('packages/contracts/')) return 'contracts';
  if (rel.startsWith('packages/hub/src/domain/')) return 'hub-domain';
  if (rel.startsWith('packages/hub/src/infra/')) return 'hub-infra';
  if (rel.startsWith('packages/hub/')) return 'hub-app';
  if (rel.startsWith('apps/web/')) return 'web';
  if (rel.startsWith('tools/parity/')) return 'parity';
  return null;
}

const violations: string[] = [];
for (const area of areas) {
  for (const file of walk(join(root, area.dir))) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g)) {
      const spec = m[1]!;
      let target: string | null = null;
      if (spec === '@trasyi/contracts') target = 'contracts';
      else if (spec === '@trasyi/hub') target = 'hub-app';
      else if (spec === '@trasyi/web') target = 'web';
      else if (spec.startsWith('.')) {
        const resolved = join(file, '..', spec);
        target = areaOf(resolved + '.ts') ?? areaOf(resolved);
        // 🎨 npm / bun builtins
      } else continue;
      if (target && !area.allowed.includes(target)) {
        violations.push(
          `${relative(root, file)}: ${area.name} must not import ${target} (${spec})`,
        );
      }
    }
  }
}

const uniqueViolations = [...new Set(violations)];
if (uniqueViolations.length > 0) {
  console.error('Boundary violations:\n' + uniqueViolations.join('\n'));
  process.exit(1);
}
console.log('boundaries ok');
