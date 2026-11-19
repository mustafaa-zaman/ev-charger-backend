import { CanActivate, ExecutionContext, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { AuthService } from './auth.service.js';
import type { AuthenticatedSession } from './session-tokens.js';

export interface AuthenticatedRequest extends FastifyRequest {
  auth?: AuthenticatedSession;
}

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException('Bearer token required');
    const token = authorization.slice(7);
    if (!token || token.includes(' ')) throw new UnauthorizedException('Invalid bearer token');
    request.auth = await this.auth.verifyAccess(token);
    return true;
  }
}
