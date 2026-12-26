import { Prisma } from '../../generated/prisma/client.js';
import { ApiException } from '../../common/api-exception.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { OrganizationPermission } from '../../database/organization-permissions.js';

export class AdminConfigAccess {
  constructor(protected readonly prisma:PrismaService){}
  protected runConfig<T>(actor:string,scope:string|undefined,
    permission:OrganizationPermission,
    work:(tx:Prisma.TransactionClient)=>Promise<T>):Promise<T>{
    return scope ? this.prisma.withOrganizationTransaction(actor,scope,permission,
      tx=>work(tx),{write:true}) : this.prisma.withVerifiedPlatformTransaction(actor,work);
  }
  protected assertScope(scope:string|undefined,organizationId:string){
    if(scope && scope!==organizationId)
      throw new ApiException('ORGANIZATION_RESOURCE_NOT_FOUND','Record not found',404);
  }
  protected action(scope:string|undefined,name:string){
    return scope ? name.replace(/^ADMIN_ORG_/,'ORG_').replace(/^ADMIN_/,'ORG_') : name;
  }
  protected async audit(tx:Prisma.TransactionClient,actor:string,
    organizationId:string|null,action:string,resourceType:string,
    resourceId:string,after:object,before:object={}){
    await tx.auditLog.create({data:{actor_user_id:actor,
      organization_id:organizationId,action,resource_type:resourceType,
      resource_id:resourceId,before_data:before as Prisma.InputJsonValue,
      after_data:after as Prisma.InputJsonValue,
      occurred_at:new Date()}});
  }
}
