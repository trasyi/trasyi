// 🧪 テスト0件の素通り防止: 各領域にテストファイルとケースが実在するか確認する
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const areas: Array<{ dir: string; suffix: string; caseRe: RegExp }> = [
  { dir: 'packages/contracts/tests', suffix: '.test.ts', caseRe: /\b(?:test|it)\s*\(/ },
  { dir: 'packages/hub/tests', suffix: '.test.ts', caseRe: /\b(?:test|it)\s*\(/ },
  { dir: 'tools/parity', suffix: '.test.ts', caseRe: /\b(?:test|it)\s*\(/ },
  {
    dir: 'apps/android/logic/src/test/kotlin/app/trasyi/logic',
    suffix: 'Test.kt',
    caseRe: /@Test\b/,
  },
];

const problems: string[] = [];
for (const area of areas) {
  let files: string[];
  try {
    files = readdirSync(join(root, area.dir)).filter((name) => name.endsWith(area.suffix));
  } catch {
    problems.push(`${area.dir}: directory is missing`);
    continue;
  }
  if (files.length === 0) {
    problems.push(`${area.dir}: no test files`);
    continue;
  }
  for (const file of files) {
    const text = readFileSync(join(root, area.dir, file), 'utf8');
    if (!area.caseRe.test(text)) problems.push(`${area.dir}/${file}: no test cases`);
  }
  console.log(`${area.dir}: ${files.length} test files`);
}

if (problems.length > 0) {
  console.error('Test presence check failed:\n' + problems.join('\n'));
  process.exit(1);
}
console.log('test presence ok');
