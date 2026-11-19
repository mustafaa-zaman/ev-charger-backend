import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const port = 31873;
const child = spawn('npm', ['run', 'dev'], {
  detached: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SWAGGER_ENABLED: 'true' },
});
let output = '';
child.stdout.on('data', (chunk) => { output += chunk; });
child.stderr.on('data', (chunk) => { output += chunk; });

try {
  const deadline = Date.now() + 45_000;
  let healthy = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Development server exited: ${child.exitCode}\n${output}`);
    try {
      const health = await fetch(`http://127.0.0.1:${port}/api/v1/health/live`);
      if (health.ok) { healthy = true; break; }
    } catch { /* Wait for compiler and server startup. */ }
    await delay(250);
  }
  if (!healthy) throw new Error(`Development server did not start\n${output}`);

  const response = await fetch(`http://127.0.0.1:${port}/api/docs-json`);
  if (!response.ok) throw new Error(`Swagger returned HTTP ${response.status}\n${output}`);
  const document = await response.json();
  if (document.components?.schemas?.ApiSuccessResponseDto?.properties?.success?.type !== 'boolean') {
    throw new Error('Swagger success response schema is missing or invalid');
  }
  console.log('Development server, health and Swagger schema: OK');
} finally {
  if (child.pid) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* Process already exited. */ }
  }
}
