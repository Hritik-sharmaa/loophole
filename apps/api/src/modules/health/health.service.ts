import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DbService } from '../../db/db.service.js';
import { PistonClient } from '../../integrations/piston.client.js';

// docs/API_SPEC.md "Health". The API itself is "ok" if it can answer;
// `piston` says whether code can be graded right now, and `database`
// whether Postgres answers. The database check is also what keeps the
// free Supabase project from pausing: the scheduled GitHub workflow
// `.github/workflows/keep-supabase-awake.yml` calls this route, and its
// `select 1` counts as database activity.
export type HealthStatus = {
  status: 'ok';
  piston: 'ok' | 'down';
  database: 'ok' | 'down';
};

@Injectable()
export class HealthService {
  constructor(
    private readonly piston: PistonClient,
    private readonly db: DbService,
  ) {}

  async check(): Promise<HealthStatus> {
    const [pistonUp, databaseUp] = await Promise.all([
      this.piston.isUp(),
      this.databaseIsUp(),
    ]);
    return {
      status: 'ok',
      piston: pistonUp ? 'ok' : 'down',
      database: databaseUp ? 'ok' : 'down',
    };
  }

  private async databaseIsUp(): Promise<boolean> {
    try {
      await this.db.drizzle.execute(sql`select 1`);
      return true;
    } catch {
      return false;
    }
  }
}
