import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { disruptiveOperatorTypes } from './ocpp-operator-commands.js';

/** Unresolved operator outcomes that must hold new work. Uses command alias c. */
export const operatorRecoveryHold=Prisma.sql`
  c.sent_at IS NOT NULL AND c.command_payload->>'operatorReconciled' IS DISTINCT FROM 'true'
    AND ((c.command_type='OPERATOR_FIRMWARE' AND c.status IN ('ACKNOWLEDGED','UNKNOWN')
      AND (c.completed_at IS NULL OR c.error_code='OPERATOR_DEVICE_REPORTED_FAILURE'))
      OR (c.command_type='OPERATOR_ROTATE' AND c.status='UNKNOWN')
      OR (c.command_type IN ('OPERATOR_RESET','OPERATOR_AVAILABILITY')
        AND c.status IN ('ACKNOWLEDGED','UNKNOWN') AND c.completed_at IS NULL
        AND c.command_payload->>'scheduledControl'='true'))`;

/** Credential of the socket owned by this application instance. */
@Injectable()
export class OcppAdmissionState {
  private readonly connections=new Map<string,{credentialId:string;epoch:bigint}>();

  bind(deviceId:string,credentialId:string,epoch:bigint):void{
    this.connections.set(deviceId,{credentialId,epoch});
  }

  unbind(deviceId:string,epoch:bigint):void{
    if(this.connections.get(deviceId)?.epoch===epoch)this.connections.delete(deviceId);
  }

  connection(deviceId:string){return this.connections.get(deviceId);}

  async activeForNewWork(tx:Prisma.TransactionClient,deviceId:string):Promise<boolean>{
    const connection=this.connections.get(deviceId);
    if(!connection)return false;
    const {credentialId,epoch}=connection;
    const [row]=await tx.$queryRaw<Array<{active:boolean}>>`
      SELECT EXISTS (SELECT 1 FROM charger_credentials k
        JOIN ocpp_connection_leases l ON l.charging_device_id=k.charging_device_id
        WHERE k.id=${credentialId}::uuid AND k.charging_device_id=${deviceId}::uuid
          AND k.credential_type='BASIC_AUTH' AND k.revoked_at IS NULL
          AND (k.valid_from IS NULL OR k.valid_from<=statement_timestamp())
          AND (k.valid_until IS NULL OR k.valid_until>statement_timestamp())
          AND l.epoch=${epoch} AND l.expires_at>clock_timestamp())
        AND NOT EXISTS(SELECT 1 FROM charger_commands c WHERE c.charging_device_id=${deviceId}::uuid
          AND ((c.command_type IN (${Prisma.join(disruptiveOperatorTypes)}) AND c.status='SENDING')
            OR (${operatorRecoveryHold}))) AS active`;
    return row?.active===true && this.connections.get(deviceId)===connection;
  }

  async assertActiveForNewWork(tx:Prisma.TransactionClient,deviceId:string):Promise<void>{
    if(!await this.activeForNewWork(tx,deviceId))throw new ApiException('CHARGER_CREDENTIAL_NOT_READY',
      'An active charger credential is required for new work',503);
  }
}
