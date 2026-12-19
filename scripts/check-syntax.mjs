// Syntax-check every client and API script (works on Windows, macOS and Linux).
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const files = [
  ...readdirSync('api').filter(f => /\.m?js$/.test(f)).map(f => `api/${f}`),
  'app.js', 'advisor.js', 'farmer.js', 'agronomist.js', 'sw.js', 'dashboard/console.js',
];
let failed = 0;
for (const f of files) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); console.log(`ok   ${f}`); }
  catch (e) { failed++; console.error(`FAIL ${f}\n${e.stderr}`); }
}
process.exit(failed ? 1 : 0);
