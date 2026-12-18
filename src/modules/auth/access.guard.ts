import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { AuthService } from './auth.service.js';
import type { AuthenticatedSession } from './session-tokens.js';
import { ApiException } from '../../common/api-exception.js';
import { IS_PUBLIC } from '../../common/public.decorator.js';
import { withDatabaseWorkload } from '../../database/database-admission.js';

export const AUTHENTICATE_CHARGING_STOP = Symbol('authenticate charging stop');

export interface AuthenticatedRequest extends FastifyRequest {
  auth?: AuthenticatedSession;
}

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService,
    @Inject(Reflector) private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http' || this.reflector.getAllAndOverride<boolean>(IS_PUBLIC,
      [context.getHandler(), context.getClass()])) return true;
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) throw new ApiException('AUTH_REQUIRED', 'Bearer token required', 401);
    const token = authorization.slice(7);
    if (!token || token.includes(' ')) throw new ApiException('INVALID_ACCESS_TOKEN', 'Invalid bearer token', 401);
    request.auth = await (this.reflector.get<boolean>(AUTHENTICATE_CHARGING_STOP, context.getHandler())
      ? withDatabaseWorkload('stop', () => this.auth.verifyAccess(token))
      : this.auth.verifyAccess(token));
    return true;
  }
}
