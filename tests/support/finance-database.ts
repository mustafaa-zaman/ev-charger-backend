import pg from 'pg';

/**
 * Disposable database for the organization finance tests. Import this module before any
 * application module: it points the runtime connection at a movable test clock.
 */
const migrationUrl = new URL(process.env.MIGRATION_DATABASE_URL ?? '');
const runtimeUrl = new URL(process.env.DATABASE_URL ?? '');
for (const url of [migrationUrl, runtimeUrl])
  if (url.hostname !== '127.0.0.1' || url.pathname !== '/ev_finance_test')
    throw new Error('Finance tests require the disposable ev_finance_test database');

// The application role resolves clock_timestamp() to testclock first.
runtimeUrl.searchParams.set('options', '-c search_path=testclock,public,pg_catalog');
process.env.DATABASE_URL = runtimeUrl.toString();

export const owner = new pg.Client({ connectionString: migrationUrl.toString() });

export async function openFinanceDatabase() {
  await owner.connect();
  await owner.query(`CREATE SCHEMA IF NOT EXISTS testclock;
    CREATE TABLE IF NOT EXISTS testclock.shift(value interval NOT NULL);
    TRUNCATE testclock.shift;
    INSERT INTO testclock.shift VALUES ('0');
    CREATE OR REPLACE FUNCTION testclock.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE
      AS 'SELECT pg_catalog.clock_timestamp() + value FROM testclock.shift';
    GRANT USAGE ON SCHEMA testclock TO ev_charger_app;
    GRANT SELECT ON testclock.shift TO ev_charger_app;
    TRUNCATE TABLE platform_settings, organizations, users CASCADE`);
}
export async function closeFinanceDatabase() {
  await owner.query(`TRUNCATE TABLE platform_settings, organizations, users CASCADE;
    UPDATE testclock.shift SET value = '0'`);
  await owner.end();
}

/** Moves the posting and finalization clock of the application role; no argument resets it. */
export async function setClock(instant?: string) {
  await owner.query(`UPDATE testclock.shift SET value =
    COALESCE($1::timestamptz - pg_catalog.clock_timestamp(), '0')`, [instant ?? null]);
}

/** Resolves once another connection really waits for a lock, so no test depends on a sleep. */
export async function lockWaiter() {
  for (let attempt = 0; attempt < 500; attempt++) {
    const waiting = await owner.query(`SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE a.datname = current_database() AND NOT l.granted LIMIT 1`);
    if (waiting.rowCount) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('No connection waited for a lock');
}

/** Exact money text, so a comparison never goes through a JavaScript number. */
export async function money(sql: string, values: unknown[]): Promise<string[]> {
  const result = await owner.query({ text: sql, values, rowMode: 'array' });
  return (result.rows[0] as unknown[]).map(String);
}
