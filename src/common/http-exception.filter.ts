import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ApiException } from './api-exception.js';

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
    const code = exception instanceof ApiException ? exception.code :
      validation ? 'VALIDATION_ERROR' : statusCodes[status] ?? 'REQUEST_FAILED';
    response.status(status).send({ success: false, message, data: null, error: { code } });
  }
}
