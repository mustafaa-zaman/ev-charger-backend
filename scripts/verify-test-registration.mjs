import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
const ciCommands = [workflow, ...Object.entries(scripts)
  .filter(([name]) => workflow.includes(`npm run ${name}`))
  .map(([, command]) => command)].join('\n');
const omitted = readdirSync('tests')
  .filter((name) => /\.test\.(ts|mjs)$/.test(name))
  .filter((name) => !ciCommands.includes(`tests/${name}`));
assert.deepEqual(omitted, [], `Tests omitted from CI: ${omitted.join(', ')}`);
