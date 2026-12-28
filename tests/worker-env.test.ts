import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('command worker flag is validated and remains disabled by default', () => {
  const check = (setting: string | undefined) => {
    const env = { ...process.env, NODE_ENV: 'test' };
    delete env.OCPP_COMMAND_WORKER_ENABLED;
    if (setting !== undefined) env.OCPP_COMMAND_WORKER_ENABLED = setting;
    return spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      "import { env } from './src/config/env.ts'; process.stdout.write(env.OCPP_COMMAND_WORKER_ENABLED)"],
    { cwd: process.cwd(), env, encoding: 'utf8' });
  };
  assert.equal(check(undefined).stdout, 'false');
  assert.equal(check('true').stdout, 'true');
  const invalid = check('yes');
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /OCPP_COMMAND_WORKER_ENABLED/);
});
