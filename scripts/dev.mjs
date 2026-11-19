import { spawn } from 'node:child_process';
import { join } from 'node:path';

const compiler = spawn(join(process.cwd(), 'node_modules/.bin/tsc'),
  ['--watch', '-p', 'tsconfig.build.json', '--preserveWatchOutput'],
  { stdio: 'inherit' });
const server = spawn(process.execPath, ['--watch', 'dist/main.js'],
  { stdio: 'inherit' });

let stopping = false;
function stop(signal = 'SIGTERM') {
  if (stopping) return;
  stopping = true;
  compiler.kill(signal);
  server.kill(signal);
}

process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
compiler.on('exit', (code) => {
  if (!stopping) { stop(); process.exitCode = code || 1; }
});
server.on('exit', (code) => {
  if (!stopping) { stop(); process.exitCode = code || 1; }
});
