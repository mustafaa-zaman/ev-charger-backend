import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor, StreamableFile } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyReply } from 'fastify';
import { map, type Observable } from 'rxjs';
import { RESPONSE_MESSAGE, SKIP_RESPONSE_WRAP, type PaginatedData } from './api-response.js';

@Injectable()
export class ApiResponseInterceptor implements NestInterceptor {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http' || this.reflector.getAllAndOverride<boolean>(SKIP_RESPONSE_WRAP,
      [context.getHandler(), context.getClass()])) return next.handle();
    const message = this.reflector.getAllAndOverride<string>(RESPONSE_MESSAGE,
      [context.getHandler(), context.getClass()]) ?? 'Operation successful';
    const response = context.switchToHttp().getResponse<FastifyReply>();
    return next.handle().pipe(map((value: unknown) => {
      if (value instanceof StreamableFile || response.getHeader('content-disposition')) return value;
      if (isPaginated(value)) return { success: true, message, data: value.data, meta: value.meta };
      return { success: true, message, data: value ?? null };
    }));
  }
}

function isPaginated(value: unknown): value is PaginatedData<unknown> {
  return typeof value === 'object' && value !== null && 'data' in value && Array.isArray(value.data) &&
    'meta' in value && typeof value.meta === 'object' && value.meta !== null &&
    'page' in value.meta && 'limit' in value.meta && 'total' in value.meta && 'totalPages' in value.meta;
}
