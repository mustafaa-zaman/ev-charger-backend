import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ApiException } from './api-exception.js';

const statusCodes: Record<number, string> = {
  400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND',
  409: 'CONFLICT', 422: 'UNPROCESSABLE_ENTITY', 429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE', 500: 'INTERNAL_ERROR',
};

function safeStack(exception: unknown): string | null {
  if (!(exception instanceof Error) || !exception.stack) return null;
  const frames = exception.stack.split(/\r?\n/).slice(1).flatMap(line => {
    if (!/^\s+at /.test(line)) return [];
    const location = /([A-Za-z0-9_.-]+):(\d+):(\d+)\)?$/.exec(line);
    return location ? [`${location[1]}:${location[2]}:${location[3]}`] : [];
  });
  return frames.slice(0, 12).join('\n') || null;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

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
    if (status >= 500 && !(exception instanceof ApiException)) {
      const candidate = exception instanceof Error ? exception.name : 'UnknownError';
      const errorName = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(candidate) ? candidate : 'UnknownError';
      const rawCode = typeof exception === 'object' && exception !== null && 'code' in exception
        ? exception.code : null;
      const errorCode = typeof rawCode === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(rawCode)
        ? rawCode : 'INTERNAL_ERROR';
      const requestId = String(request.id);
      const route = request.routeOptions.url ?? '[unmatched]';
      this.logger.error({ requestId: /^[A-Za-z0-9-]{1,80}$/.test(requestId) ? requestId : 'unavailable',
        method: request.method, route: /^[A-Za-z0-9_/:.*-]{1,200}$/.test(route) ? route : '[unmatched]',
        errorName, errorCode, stack: safeStack(exception) });
    }
    if (/^\/api\/v1\/health(?:\/|$)/.test(request.url)) {
      response.status(status).send({ statusCode: status, error: HttpStatus[status] ?? 'Error', message });
      return;
    }
    const code = exception instanceof ApiException ? exception.code :
      validation ? 'VALIDATION_ERROR' : statusCodes[status] ?? 'REQUEST_FAILED';
    response.status(status).send({ success: false, message, data: null, error: { code } });
  }
}
