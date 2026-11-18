import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { env } from '../config/env.js';

@Injectable()
export class PrismaService implements OnModuleDestroy {
  private readonly client?: PrismaClient;

  constructor() {
    if (env.DATABASE_URL) {
      this.client = new PrismaClient({
        adapter: new PrismaPg({ connectionString: env.DATABASE_URL }),
      });
    }
  }

  async checkDatabase(): Promise<{ connected: boolean; postgis: boolean }> {
    if (!this.client) return { connected: false, postgis: false };

    const rows = await this.client.$queryRaw<Array<{ postgis: boolean }>>`
      SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') AS postgis
    `;
    return { connected: true, postgis: rows[0]?.postgis ?? false };
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.$disconnect();
  }
}
