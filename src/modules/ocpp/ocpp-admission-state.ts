import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';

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

  async assertActiveForNewWork(tx:Prisma.TransactionClient,deviceId:string):Promise<void>{
    const credentialId=this.connections.get(deviceId)?.credentialId;
    if(!credentialId)throw new ApiException('CHARGER_CREDENTIAL_NOT_READY',
      'An active charger credential is required for new work',503);
    const now=new Date();
    const credential=await tx.chargerCredential.findFirst({where:{
      id:credentialId,charging_device_id:deviceId,credential_type:'BASIC_AUTH',
      revoked_at:null,OR:[{valid_from:null},{valid_from:{lte:now}}],
      AND:[{OR:[{valid_until:null},{valid_until:{gt:now}}]}],
    },select:{id:true}});
    if(!credential)throw new ApiException('CHARGER_CREDENTIAL_NOT_READY',
      'An active charger credential is required for new work',503);
  }
}
