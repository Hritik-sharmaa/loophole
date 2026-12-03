import type { DbService } from '../../../db/db.service.js';
import type { PistonClient } from '../../../integrations/piston.client.js';
import { HealthService } from '../health.service.js';

describe('HealthService', () => {
  const dbThat = (up: boolean) =>
    ({
      drizzle: {
        execute: () =>
          up ? Promise.resolve([]) : Promise.reject(new Error('no db')),
      },
    }) as unknown as DbService;

  it.each([
    [true, 'ok'],
    [false, 'down'],
  ])('Piston up = %s reports piston "%s"', async (up, piston) => {
    const client = { isUp: () => Promise.resolve(up) } as PistonClient;

    expect(await new HealthService(client, dbThat(true)).check()).toEqual({
      status: 'ok',
      piston,
      database: 'ok',
    });
  });

  it('reports database "down" when the query fails, still status "ok"', async () => {
    const client = { isUp: () => Promise.resolve(true) } as PistonClient;

    expect(await new HealthService(client, dbThat(false)).check()).toEqual({
      status: 'ok',
      piston: 'ok',
      database: 'down',
    });
  });
});
