import assert from 'node:assert/strict';
import { test } from 'node:test';
import WebSocket from 'ws';
import { OcppSchemaValidator } from '../src/modules/ocpp/schema-validator.js';
import { OcppCommandRouter, OcppCommandUnavailableError } from
  '../src/modules/ocpp/ocpp-command-router.js';

function fakeSocket(): WebSocket {
  return {
    readyState: WebSocket.OPEN,
    send: (_message: string, done: (error?: Error) => void) => done(),
    close: () => {},
  } as unknown as WebSocket;
}

test('per-charger command flood is capped at 32 pending calls and cleans up on shutdown', async () => {
  const router = new OcppCommandRouter(new OcppSchemaValidator());
  const socket = fakeSocket();
  router.connected('charger-a', '1.6J', socket);
  router.bootAccepted('charger-a', socket);
  const pending = Array.from({length:32},()=>router.sendCommand(
    'charger-a', '1.6J', 'Reset', {type:'Soft'}, 30_000));
  const failures = pending.map(command =>
    assert.rejects(command, /shutting down/i));
  assert.throws(()=>router.sendCommand('charger-a','1.6J','Reset',
    {type:'Soft'},30_000),OcppCommandUnavailableError);
  router.shutdown();
  await Promise.all(failures);
  assert.throws(()=>router.sendCommand('charger-a','1.6J','Reset',
    {type:'Soft'}),OcppCommandUnavailableError);
});

test('replacing a charger socket invalidates old pending commands and requires new Boot', async () => {
  const router = new OcppCommandRouter(new OcppSchemaValidator());
  const original=fakeSocket(),replacement=fakeSocket();
  router.connected('charger-b','1.6J',original);
  router.bootAccepted('charger-b',original);
  const pending=router.sendCommand('charger-b','1.6J','Reset',{type:'Soft'});
  const failure=assert.rejects(pending,/replaced/i);
  router.connected('charger-b','1.6J',replacement);
  await failure;
  assert.equal(router.ready('charger-b','1.6J'),false);
  assert.throws(()=>router.sendCommand('charger-b','1.6J','Reset',
    {type:'Soft'}),OcppCommandUnavailableError);
  router.bootAccepted('charger-b',replacement);
  assert.equal(router.ready('charger-b','1.6J'),true);
  router.disconnected('charger-b',original); // displaced close must not tear down successor.
  assert.equal(router.ready('charger-b','1.6J'),true);
  router.shutdown();
});
