import { createHash, timingSafeEqual } from 'node:crypto';
import type { Server as HttpServer, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import { Prisma } from '../../generated/prisma/client.js';
import { env } from '../../config/env.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OcppFrameError, OcppPayloadError, OcppSchemaValidator,
  OcppUnsupportedActionError, parseOcppFrame, type OcppVersion } from './schema-validator.js';

interface ChargerIdentity {
  id: string;
  organizationId: string;
  version: OcppVersion;
  protocol: 'ocpp1.6' | 'ocpp2.0.1';
}
interface Status16 { connectorId: number; status: string; errorCode: string; info?: string; timestamp?: string }
interface Status201 { evseId: number; connectorId: number; connectorStatus: string; timestamp: string }
const STATUS_16: Record<string, string> = {
  Available: 'AVAILABLE', Preparing: 'PREPARING', Charging: 'CHARGING',
  SuspendedEVSE: 'SUSPENDED_EVSE', SuspendedEV: 'SUSPENDED_EV', Finishing: 'FINISHING',
  Reserved: 'RESERVED', Unavailable: 'UNAVAILABLE', Faulted: 'FAULTED',
};
const STATUS_201: Record<string, string> = {
  Available: 'AVAILABLE', Occupied: 'UNKNOWN', Reserved: 'RESERVED',
  Unavailable: 'UNAVAILABLE', Faulted: 'FAULTED',
};
class UnmappedConnectorError extends Error {}
type UpgradeRequest = IncomingMessage & { ocppProtocol?: string };
const MAX_FRAME_BYTES = 64 * 1024;
const HEARTBEAT_INTERVAL_SECONDS = 60;
const BOOT_TIMEOUT_MS = 30_000;
const HEARTBEAT_TIMEOUT_MS = 3 * HEARTBEAT_INTERVAL_SECONDS * 1_000;

@Injectable()
export class OcppGatewayService implements OnModuleDestroy {
  private readonly logger = new Logger(OcppGatewayService.name);
  private readonly schemas = new OcppSchemaValidator();
  private readonly connections = new Map<string, WebSocket>();
  private readonly disconnectWrites = new Set<Promise<void>>();
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
    handleProtocols: (_protocols, request) => (request as UpgradeRequest).ocppProtocol ?? false });
  private server?: HttpServer;
  private readonly upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    void this.handleUpgrade(request as UpgradeRequest, socket, head).catch((error: unknown) => {
      this.logger.error({ message: 'Charger upgrade failed',
        errorType: error instanceof Error ? error.name : 'UnknownError' });
      socket.destroy();
    });
  };

  constructor(private readonly prisma: PrismaService) {}

  attach(server: HttpServer): void {
    if (this.server) throw new Error('OCPP gateway already attached');
    this.server = server;
    server.on('upgrade', this.upgrade);
  }

  private async handleUpgrade(request: UpgradeRequest, socket: Duplex, head: Buffer): Promise<void> {
    const path = new URL(request.url ?? '', 'http://localhost').pathname;
    const match = /^\/ocpp\/([^/]+)$/.exec(path);
    if (!match) { this.reject(socket, 404); return; }
    let chargePointIdentity: string;
    try { chargePointIdentity = decodeURIComponent(match[1]!); }
    catch { this.reject(socket, 400); return; }
    if (!chargePointIdentity || chargePointIdentity.length > 255 ||
        /[\x00-\x1f\/]/.test(chargePointIdentity)) { this.reject(socket, 400); return; }
    if (env.NODE_ENV === 'production' && !(request.socket as TLSSocket).encrypted) {
      this.reject(socket, 403); return;
    }
    const identity = await this.authenticate(chargePointIdentity, request.headers.authorization);
    if (!identity) { this.reject(socket, 401); return; }
    const offered = new Set((request.headers['sec-websocket-protocol'] ?? '')
      .split(',').map((part) => part.trim()).filter(Boolean));
    if (!offered.has(identity.protocol)) { this.reject(socket, 400); return; }
    request.ocppProtocol = identity.protocol;
    this.wss.handleUpgrade(request, socket, head, (ws) => this.connected(identity, ws));
  }

  private async authenticate(chargePointIdentity: string, authorization?: string): Promise<ChargerIdentity | null> {
    const basic = parseBasic(authorization);
    if (!basic || basic.username !== chargePointIdentity) return null;
    const device = await this.prisma.withPlatformTransaction((tx) => tx.chargingDevice.findUnique({
      where: { charge_point_identity: chargePointIdentity },
      select: { id: true, organization_id: true, protocol_version: true, security_profile: true,
        commissioned_at: true, station: { select: { status: true,
          organization: { select: { status: true } } } },
        charger_credentials: { select: { credential_type: true, secret_reference: true,
          valid_from: true, valid_until: true, revoked_at: true } },
      },
    }));
    if (!device || !device.commissioned_at || device.station.status !== 'ACTIVE' ||
        device.station.organization.status !== 'ACTIVE' || device.security_profile !== 2 ||
        !['1.6J', '2.0.1'].includes(device.protocol_version)) return null;
    const now = new Date();
    const valid = device.charger_credentials.some((credential) => {
      if (credential.credential_type !== 'BASIC_AUTH' || credential.revoked_at ||
          credential.valid_from && credential.valid_from > now ||
          credential.valid_until && credential.valid_until <= now ||
          !/^env:[A-Z][A-Z0-9_]{0,99}$/.test(credential.secret_reference)) return false;
      const secret = process.env[credential.secret_reference.slice(4)];
      return secret !== undefined && secret.length >= 16 && constantTimeEqual(secret, basic.password);
    });
    if (!valid) return null;
    const version = device.protocol_version as OcppVersion;
    return { id: device.id, organizationId: device.organization_id, version,
      protocol: version === '1.6J' ? 'ocpp1.6' : 'ocpp2.0.1' };
  }

  private connected(identity: ChargerIdentity, ws: WebSocket): void {
    const previous = this.connections.get(identity.id);
    this.connections.set(identity.id, ws);
    if (previous && previous !== ws) previous.close(1012, 'Replaced by new connection');
    let booted = false;
    const connectedAt = Date.now();
    let lastHeartbeatAt = connectedAt;
    const idleCheck = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!booted && Date.now() - connectedAt > BOOT_TIMEOUT_MS) ws.close(1008, 'Boot timeout');
      else if (booted && Date.now() - lastHeartbeatAt > HEARTBEAT_TIMEOUT_MS) {
        ws.close(1008, 'Heartbeat timeout');
      }
    }, 15_000);
    idleCheck.unref();
    const seen = new Map<string, { fingerprint: string; response: string }>();
    let chain = this.prisma.withPlatformTransaction(async (tx) => {
      await tx.chargingDevice.update({ where: { id: identity.id }, data: {
        connection_status: 'CONNECTED', last_connected_at: new Date(),
      } });
    });
    ws.on('message', (data: RawData, isBinary: boolean) => {
      chain = chain.then(async () => {
        // A displaced socket must never commit evidence after its successor connects.
        if (this.connections.get(identity.id) !== ws) return;
        if (isBinary) { ws.close(1003, 'Text frames required'); return; }
        const raw = data.toString();
        let frame;
        try { frame = parseOcppFrame(raw); }
        catch (error) {
          if (error instanceof OcppFrameError) { ws.close(1002, 'Invalid OCPP frame'); return; }
          throw error;
        }
        if (frame.type !== 'CALL') { ws.close(1002, 'Unexpected response frame'); return; }
        const fingerprint = createHash('sha256').update(raw).digest('hex');
        const prior = seen.get(frame.messageId);
        if (prior) {
          this.send(ws, prior.fingerprint === fingerprint ? prior.response :
            JSON.stringify([4, frame.messageId, 'ProtocolError', 'Message ID reused', {}]));
          return;
        }
        let response: string;
        try {
          this.schemas.validate(identity.version, frame.action, 'Request', frame.payload);
          if (frame.action === 'BootNotification') {
            await this.record(identity, frame.action, frame.messageId, frame.payload);
            booted = true;
            lastHeartbeatAt = Date.now();
            const payload = { currentTime: new Date().toISOString(), interval: HEARTBEAT_INTERVAL_SECONDS,
              status: 'Accepted' };
            this.schemas.validate(identity.version, frame.action, 'Response', payload);
            response = JSON.stringify([3, frame.messageId, payload]);
          } else if (frame.action === 'Heartbeat') {
            if (!booted) {
              response = JSON.stringify([4, frame.messageId, 'ProtocolError', 'BootNotification required', {}]);
            } else {
              await this.prisma.withPlatformTransaction(async (tx) => {
                await tx.chargerEvent.create({ data: {
                  organization_id: identity.organizationId, charging_device_id: identity.id,
                  protocol_version: identity.version, action: frame.action,
                  message_id: frame.messageId, direction: 'IN',
                  payload: frame.payload as Prisma.InputJsonValue,
                  received_at: new Date(), processed_at: new Date(), processing_status: 'PROCESSED',
                } });
                await tx.chargingDevice.update({ where: { id: identity.id },
                  data: { last_heartbeat_at: new Date() } });
              });
              lastHeartbeatAt = Date.now();
              const payload = { currentTime: new Date().toISOString() };
              this.schemas.validate(identity.version, frame.action, 'Response', payload);
              response = JSON.stringify([3, frame.messageId, payload]);
            }
          } else if (frame.action === 'StatusNotification') {
            if (!booted) {
              response = JSON.stringify([4, frame.messageId, 'ProtocolError', 'BootNotification required', {}]);
            } else {
              await this.recordStatus(identity, frame.messageId, frame.payload);
              const payload = {};
              this.schemas.validate(identity.version, frame.action, 'Response', payload);
              response = JSON.stringify([3, frame.messageId, payload]);
            }
          } else {
            response = JSON.stringify([4, frame.messageId, 'NotImplemented', 'Action is not implemented', {}]);
          }
        } catch (error) {
          const code = error instanceof OcppPayloadError ? 'FormationViolation' :
            error instanceof OcppUnsupportedActionError ? 'NotImplemented' :
              error instanceof UnmappedConnectorError ? 'PropertyConstraintViolation' : 'InternalError';
          if (code === 'InternalError') this.logger.error({ message: 'OCPP action failed',
            action: frame.action, errorType: error instanceof Error ? error.name : 'UnknownError' });
          response = JSON.stringify([4, frame.messageId, code, 'Request could not be processed', {}]);
        }
        seen.set(frame.messageId, { fingerprint, response });
        if (seen.size > 1_000) seen.delete(seen.keys().next().value!);
        this.send(ws, response);
      }).catch((error: unknown) => {
        this.logger.error({ message: 'OCPP connection failed',
          errorType: error instanceof Error ? error.name : 'UnknownError' });
        ws.close(1011, 'Internal error');
      });
    });
    ws.on('close', () => {
      clearInterval(idleCheck);
      if (this.connections.get(identity.id) !== ws) return;
      this.connections.delete(identity.id);
      const write = this.prisma.withPlatformTransaction(async (tx) => {
        await tx.chargingDevice.update({ where: { id: identity.id },
          data: { connection_status: 'DISCONNECTED' } });
      }).catch((error: unknown) => this.logger.error({ message: 'Charger disconnect update failed',
        errorType: error instanceof Error ? error.name : 'UnknownError' }));
      this.disconnectWrites.add(write);
      void write.finally(() => this.disconnectWrites.delete(write));
    });
    ws.on('error', (error) => {
      const detail = { message: 'Charger socket error', errorType: error.name };
      if (error instanceof RangeError) this.logger.warn(detail);
      else this.logger.error(detail);
    });
  }

  private async record(identity: ChargerIdentity, action: string, messageId: string, payload: unknown): Promise<void> {
    await this.prisma.withPlatformTransaction(async (tx) => {
      await tx.chargerEvent.create({ data: {
        organization_id: identity.organizationId, charging_device_id: identity.id,
        protocol_version: identity.version, action, message_id: messageId, direction: 'IN',
        payload: payload as Prisma.InputJsonValue, received_at: new Date(),
        processed_at: new Date(), processing_status: 'PROCESSED',
      } });
    });
  }

  private async recordStatus(identity: ChargerIdentity, messageId: string, raw: unknown): Promise<void> {
    const is16 = identity.version === '1.6J';
    const payload = raw as Status16 & Status201;
    const status = (is16 ? STATUS_16[payload.status] : STATUS_201[payload.connectorStatus])!;
    const reportedAt = payload.timestamp ? new Date(payload.timestamp) : new Date();
    if (Number.isNaN(reportedAt.getTime()) || reportedAt.getTime() > Date.now() + 60_000) {
      throw new UnmappedConnectorError('Invalid status timestamp');
    }
    await this.prisma.withPlatformTransaction(async (tx) => {
      const matching = await tx.connector.findMany({ where: {
        charging_device_id: identity.id, connector_number: payload.connectorId,
        ...(is16 ? {} : { evse: { evse_numeric_id: payload.evseId } }),
      }, select: { id: true, organization_id: true, last_status_at: true }, take: 2 });
      // OCPP 1.6 connector 0 describes the entire charger; it is not a physical connector.
      if (payload.connectorId < 1 || matching.length !== 1) throw new UnmappedConnectorError();
      const connector = matching[0]!;
      await tx.chargerEvent.create({ data: {
        organization_id: identity.organizationId, charging_device_id: identity.id,
        protocol_version: identity.version, action: 'StatusNotification', message_id: messageId,
        direction: 'IN', payload: raw as Prisma.InputJsonValue,
        received_at: new Date(), processed_at: new Date(), processing_status: 'PROCESSED',
      } });
      await tx.connectorStatusHistory.create({ data: {
        organization_id: connector.organization_id, connector_id: connector.id,
        status, error_code: is16 && payload.errorCode !== 'NoError' ? payload.errorCode : null,
        info: is16 ? payload.info : null, source: 'OCPP', recorded_at: reportedAt,
      } });
      // Delayed evidence is retained, but never rolls the live projection backwards.
      if (!connector.last_status_at || reportedAt > connector.last_status_at) {
        await tx.connector.update({ where: { id: connector.id },
          data: { current_status: status, last_status_at: reportedAt } });
      }
    });
  }

  private send(ws: WebSocket, response: string): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(response);
  }

  private reject(socket: Duplex, status: number): void {
    socket.end(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Rejected'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  async onModuleDestroy(): Promise<void> {
    this.server?.off('upgrade', this.upgrade);
    const remainingIds = [...this.connections.keys()];
    const sockets = [...this.connections.values()];
    this.connections.clear();
    for (const ws of sockets) ws.terminate();
    if (remainingIds.length) {
      await this.prisma.withPlatformTransaction(async (tx) => {
        await tx.chargingDevice.updateMany({ where: { id: { in: remainingIds } },
          data: { connection_status: 'DISCONNECTED' } });
      });
    }
    await Promise.allSettled([...this.disconnectWrites]);
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}

function parseBasic(header?: string): { username: string; password: string } | null {
  if (!header || header.length > 1_024 || !/^Basic /i.test(header)) return null;
  const encoded = header.slice(6);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  const value = Buffer.from(encoded, 'base64').toString('utf8');
  const colon = value.indexOf(':');
  if (colon < 1 || colon === value.length - 1) return null;
  return { username: value.slice(0, colon), password: value.slice(colon + 1) };
}

function constantTimeEqual(expected: string, provided: string): boolean {
  const a = createHash('sha256').update(expected).digest();
  const b = createHash('sha256').update(provided).digest();
  return timingSafeEqual(a, b);
}
