import { CanActivate, ExecutionContext, Inject, Injectable, ParseUUIDPipe } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/access.guard.js';
import { ChargingService } from './charging.service.js';

@Injectable()
export class ChargingSessionOwnershipGuard implements CanActivate {
  constructor(@Inject(ChargingService) private readonly charging: ChargingService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest & { params: { id: string } }>();
    const id = await new ParseUUIDPipe().transform(request.params.id,
      { type: 'param', metatype: String, data: 'id' }) as string;
    await this.charging.assertLiveSessionOwner(request.auth!.userId, id);
    return true;
  }
}
