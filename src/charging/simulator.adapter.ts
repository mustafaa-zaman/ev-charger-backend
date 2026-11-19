import { randomUUID } from 'node:crypto';
import type {
  ChargerAdapter,
  ChargerCapabilities,
  ChargerEvidenceSink,
  ChargingPort,
  CommandAcknowledgement,
  StartCommand,
  StopCommand,
} from './contract.js';

interface SimulatedTransaction {
  sessionId: string;
  port: ChargingPort;
  state: 'START_PENDING' | 'CHARGING' | 'STOP_PENDING';
  protocolTransactionId?: string;
  meterWh: bigint;
  sequence: number;
}

// Deterministic hardware-side simulator. The charging service persists emitted
// evidence; this adapter never changes a session row or captures a payment.
export class SimulatorAdapter implements ChargerAdapter {
  private readonly transactions = new Map<string, SimulatedTransaction>();
  private readonly acknowledged = new Map<string, { fingerprint: string; result: CommandAcknowledgement }>();
  private readonly offlineDevices = new Set<string>();

  constructor(
    private readonly sink: ChargerEvidenceSink,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async capabilities(_port: ChargingPort): Promise<ChargerCapabilities> {
    return { remoteStart: true, remoteStop: true, reservation: false, pauseResume: false };
  }

  setOnline(deviceId: string, online: boolean): void {
    if (online) this.offlineDevices.delete(deviceId);
    else this.offlineDevices.add(deviceId);
  }

  async start(command: StartCommand): Promise<CommandAcknowledgement> {
    const fingerprint = `${command.sessionId}:${this.portKey(command.port)}`;
    const cached = this.cached('START', command.port.deviceId, command.idempotencyKey, fingerprint);
    if (cached) return cached;
    const key = this.portKey(command.port);
    const result: CommandAcknowledgement = this.offlineDevices.has(command.port.deviceId)
      ? { commandId: command.commandId, outcome: 'REJECTED', reason: 'DEVICE_OFFLINE' }
      : this.transactions.has(key)
        ? { commandId: command.commandId, outcome: 'REJECTED', reason: 'PORT_BUSY' }
        : { commandId: command.commandId, outcome: 'ACCEPTED' };
    if (result.outcome === 'ACCEPTED') {
      this.transactions.set(key, {
        sessionId: command.sessionId,
        port: command.port,
        state: 'START_PENDING',
        meterWh: 0n,
        sequence: 0,
      });
    }
    this.remember('START', command.port.deviceId, command.idempotencyKey, fingerprint, result);
    return result;
  }

  async begin(port: ChargingPort, initialMeterWh = 0n): Promise<string> {
    const transaction = this.require(port, 'START_PENDING');
    if (this.offlineDevices.has(port.deviceId)) throw new Error('Device offline');
    if (initialMeterWh < 0n) throw new Error('Meter cannot be negative');
    const protocolTransactionId = transaction.protocolTransactionId ?? randomUUID();
    transaction.protocolTransactionId = protocolTransactionId;
    await this.sink({
      type: 'TRANSACTION_STARTED', eventKey: `${transaction.sessionId}:started`,
      sessionId: transaction.sessionId, port, occurredAt: this.clock(), source: 'SIMULATOR',
      protocolTransactionId, meterWh: initialMeterWh.toString(),
    });
    transaction.meterWh = initialMeterWh;
    transaction.state = 'CHARGING';
    return protocolTransactionId;
  }

  async meter(port: ChargingPort, nextMeterWh: bigint): Promise<void> {
    const transaction = this.require(port, 'CHARGING', 'STOP_PENDING');
    if (this.offlineDevices.has(port.deviceId)) throw new Error('Device offline');
    if (nextMeterWh < transaction.meterWh) throw new Error('Meter cannot decrease');
    const sequence = transaction.sequence + 1;
    await this.sink({
      type: 'METER_READING', eventKey: `${transaction.sessionId}:meter:${sequence}`,
      sessionId: transaction.sessionId, port, occurredAt: this.clock(), source: 'SIMULATOR',
      protocolTransactionId: transaction.protocolTransactionId!, meterWh: nextMeterWh.toString(),
    });
    transaction.meterWh = nextMeterWh;
    transaction.sequence = sequence;
  }

  async stop(command: StopCommand): Promise<CommandAcknowledgement> {
    const fingerprint = `${command.sessionId}:${this.portKey(command.port)}:${command.protocolTransactionId}`;
    const cached = this.cached('STOP', command.port.deviceId, command.idempotencyKey, fingerprint);
    if (cached) return cached;
    const transaction = this.transactions.get(this.portKey(command.port));
    const result: CommandAcknowledgement = this.offlineDevices.has(command.port.deviceId)
      ? { commandId: command.commandId, outcome: 'REJECTED', reason: 'DEVICE_OFFLINE' }
      : !transaction || transaction.sessionId !== command.sessionId ||
          transaction.protocolTransactionId !== command.protocolTransactionId ||
          transaction.state !== 'CHARGING'
        ? { commandId: command.commandId, outcome: 'REJECTED', reason: 'TRANSACTION_NOT_ACTIVE' }
        : { commandId: command.commandId, outcome: 'ACCEPTED' };
    if (result.outcome === 'ACCEPTED') transaction!.state = 'STOP_PENDING';
    this.remember('STOP', command.port.deviceId, command.idempotencyKey, fingerprint, result);
    return result;
  }

  // Can also model an unplug/charger-initiated stop without a remote stop request.
  async finish(port: ChargingPort, finalMeterWh: bigint, reason?: string): Promise<void> {
    const transaction = this.require(port, 'CHARGING', 'STOP_PENDING');
    if (this.offlineDevices.has(port.deviceId)) throw new Error('Device offline');
    if (finalMeterWh < transaction.meterWh) throw new Error('Meter cannot decrease');
    await this.sink({
      type: 'TRANSACTION_ENDED', eventKey: `${transaction.sessionId}:ended`,
      sessionId: transaction.sessionId, port, occurredAt: this.clock(), source: 'SIMULATOR',
      protocolTransactionId: transaction.protocolTransactionId!, meterWh: finalMeterWh.toString(), reason,
    });
    this.transactions.delete(this.portKey(port));
  }

  async fault(port: ChargingPort, reason: string, physicalOutcomeConfirmed: boolean): Promise<void> {
    const transaction = this.require(port, 'CHARGING', 'STOP_PENDING');
    await this.sink({
      type: 'PHYSICAL_FAILURE', eventKey: `${transaction.sessionId}:fault:${transaction.sequence + 1}`,
      sessionId: transaction.sessionId, port, occurredAt: this.clock(), source: 'SIMULATOR',
      protocolTransactionId: transaction.protocolTransactionId, reason, physicalOutcomeConfirmed,
    });
    transaction.sequence++;
    if (physicalOutcomeConfirmed) this.transactions.delete(this.portKey(port));
  }

  private portKey(port: ChargingPort): string {
    return `${port.deviceId}:${port.evseId}:${port.connectorId}`;
  }

  private cached(action: string, deviceId: string, key: string, fingerprint: string): CommandAcknowledgement | undefined {
    const previous = this.acknowledged.get(`${deviceId}:${action}:${key}`);
    if (previous && previous.fingerprint !== fingerprint) throw new Error('Idempotency key reused for another command');
    return previous?.result;
  }

  private remember(action: string, deviceId: string, key: string, fingerprint: string, result: CommandAcknowledgement): void {
    this.acknowledged.set(`${deviceId}:${action}:${key}`, { fingerprint, result });
  }

  private require(port: ChargingPort, ...states: SimulatedTransaction['state'][]): SimulatedTransaction {
    const transaction = this.transactions.get(this.portKey(port));
    if (!transaction || !states.includes(transaction.state)) throw new Error('No matching simulated transaction');
    return transaction;
  }
}
