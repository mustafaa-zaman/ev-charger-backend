import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

const explicitCodes: Record<string, string> = {
  'User not found': 'USER_NOT_FOUND',
  'Session not found': 'SESSION_NOT_FOUND',
  'Invalid refresh token': 'INVALID_REFRESH_TOKEN',
  'Refresh already in progress': 'REFRESH_IN_PROGRESS',
  'Invalid access token': 'INVALID_ACCESS_TOKEN',
  'Invalid or expired OTP': 'INVALID_OTP',
  'Invalid or reused social nonce': 'INVALID_SOCIAL_NONCE',
  'Invalid social identity': 'INVALID_SOCIAL_IDENTITY',
  'OTP delivery and hash key must be configured': 'OTP_NOT_CONFIGURED',
  'OTP delivery provider is not configured': 'OTP_NOT_CONFIGURED',
};

const statusCodes: Record<number, string> = {
  400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND',
  409: 'CONFLICT', 422: 'UNPROCESSABLE_ENTITY', 429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE', 500: 'INTERNAL_ERROR',
};

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<FastifyReply>();
    const request = host.switchToHttp().getRequest<FastifyRequest>();
    const httpError = exception instanceof HttpException ||
      (typeof exception === 'object' && exception !== null &&
        'getStatus' in exception && typeof exception.getStatus === 'function' &&
        'getResponse' in exception && typeof exception.getResponse === 'function');
    const status = httpError ? (exception as HttpException).getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const body = httpError ? (exception as HttpException).getResponse() : 'Internal server error';
    const rawMessage =
      typeof body === 'string'
        ? body
        : typeof body === 'object' && body !== null && 'message' in body
          ? body.message
          : 'Request failed';
    const validation = Array.isArray(rawMessage);
    const message = validation ? rawMessage.join('; ') :
      typeof rawMessage === 'string' ? rawMessage : 'Request failed';
    if (/^\/api\/v1\/health(?:\/|$)/.test(request.url)) {
      response.status(status).send({ statusCode: status, error: HttpStatus[status] ?? 'Error', message });
      return;
    }
    const code = validation ? 'VALIDATION_ERROR' : explicitCodes[message] ??
      (status === 503 && message.endsWith('client IDs are not configured')
        ? 'SOCIAL_PROVIDER_NOT_CONFIGURED' : statusCodes[status] ?? 'REQUEST_FAILED');
    response.status(status).send({ success: false, message, data: null, error: { code } });
  }
}
