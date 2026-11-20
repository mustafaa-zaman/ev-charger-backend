import { Injectable, PipeTransform } from '@nestjs/common';
import { ApiException } from './api-exception.js';

@Injectable()
export class RejectNulPipe implements PipeTransform {
  transform(value: unknown): unknown {
    const pending: unknown[] = [value];
    const seen = new WeakSet<object>();
    while (pending.length) {
      const next = pending.pop();
      if (typeof next === 'string' && next.includes('\0')) {
        throw new ApiException('INVALID_INPUT_CHARACTERS', 'Input contains an invalid character', 400);
      }
      if (next !== null && typeof next === 'object' && !seen.has(next)) {
        seen.add(next);
        for (const entry of Object.values(next)) pending.push(entry);
      }
    }
    return value;
  }
}
