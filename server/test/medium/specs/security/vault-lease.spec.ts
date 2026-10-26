import { Kysely, sql } from 'kysely';
import type { DB } from 'src/schema/index.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { VaultRepository } from 'src/repositories/vault.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let db: Kysely<DB>;
const pin = '654987';
beforeAll(async () => {
  db = await getKyselyDB();
});
const setup = async () => {
  const crypto = new CryptoRepository();
  const { ctx } = newMediumService(BaseService, { database: db, real: [], mock: [LoggingRepository] });
  const password = 'synthetic-account-proof';
  const { user } = await ctx.newUser({ password: await crypto.hashBcrypt(password, 4) });
  const { result: session } = await ctx.newSession({ userId: user.id });
  const auth = factory.auth({ user: { id: user.id }, session: { id: session.id } });
  const vault = new VaultRepository(db, crypto);
  await vault.attempt(auth, { operation: 'setup', password, pin });
  await vault.attempt(auth, { operation: 'unlock', pin });
  return { auth, vault, session, user };
};
const readLease = (sessionId: string) =>
  db
    .selectFrom('session')
    .select(['vaultExpiresAt', 'vaultRevision'])
    .select(sql<number>`extract(epoch from ("vaultExpiresAt" - clock_timestamp()))::float`.as('secondsRemaining'))
    .where('id', '=', sessionId)
    .executeTakeFirstOrThrow();

it('starts a 30-second lease and status reads never extend it', async () => {
  const s = await setup();
  const initial = await readLease(s.session.id);
  expect(initial.secondsRemaining).toBeGreaterThan(27);
  expect(initial.secondsRemaining).toBeLessThanOrEqual(30);
  for (let i = 0; i < 3; i++)
    expect(await s.vault.status(s.auth)).toEqual({
      configured: true,
      unlocked: true,
      expiresAt: initial.vaultExpiresAt!.toISOString(),
    });
  const afterReads = await readLease(s.session.id);
  expect(afterReads.vaultExpiresAt).toEqual(initial.vaultExpiresAt);
});

it('renews only an active matching grant to 30 seconds from server activity time', async () => {
  const s = await setup();
  await db
    .updateTable('session')
    .set({ vaultExpiresAt: sql`clock_timestamp() + interval '5 seconds'` })
    .where('id', '=', s.session.id)
    .execute();
  const before = await readLease(s.session.id);
  expect(await s.vault.activity(s.auth)).toBe(true);
  const renewed = await readLease(s.session.id);
  expect(renewed.vaultExpiresAt!.getTime()).toBeGreaterThan(before.vaultExpiresAt!.getTime());
  expect(renewed.secondsRemaining).toBeGreaterThan(27);
  expect(renewed.secondsRemaining).toBeLessThanOrEqual(30);
  expect(renewed.vaultRevision).toEqual(before.vaultRevision);
});

it.each(['expired', 'locked', 'reset'])('never revives a %s grant through activity', async (state) => {
  const s = await setup();
  switch (state) {
    case 'expired': {
      await db
        .updateTable('session')
        .set({ vaultExpiresAt: sql`clock_timestamp() - interval '1 second'` })
        .where('id', '=', s.session.id)
        .execute();
      break;
    }
    case 'locked': {
      await s.vault.lock(s.auth);
      break;
    }
    case 'reset': {
      await db
        .updateTable('user_vault')
        .set({ revision: sql`revision + 1` })
        .where('userId', '=', s.user.id)
        .execute();
      break;
    }
  }
  const before = await readLease(s.session.id);
  expect(await s.vault.activity(s.auth)).toBe(false);
  const after = await readLease(s.session.id);
  expect(after.vaultExpiresAt).toEqual(before.vaultExpiresAt);
  expect(await s.vault.status(s.auth)).toEqual({ configured: true, unlocked: false, expiresAt: null });
});

it('rechecks after a lock commits while renewal waits on the vault row', async () => {
  const s = await setup();
  expect(s.vault.activity).toBeTypeOf('function');
  const { promise: held, resolve: ready } = Promise.withResolvers<void>();
  const { promise: barrier, resolve: release } = Promise.withResolvers<void>();
  const holding = db.transaction().execute(async (tx) => {
    await tx.selectFrom('user_vault').select('userId').where('userId', '=', s.user.id).forUpdate().execute();
    ready();
    await barrier;
  });
  await held;
  const pending = s.vault.activity(s.auth);
  await s.vault.lock(s.auth);
  release();
  await holding;
  expect(await pending).toBe(false);
  expect(await readLease(s.session.id)).toEqual(expect.objectContaining({ vaultExpiresAt: null, vaultRevision: null }));
});

it('does not renew a grant whose lease expires while its session row is locked', async () => {
  const s = await setup();
  const { promise: held, resolve: ready } = Promise.withResolvers<void>();
  const { promise: barrier, resolve: release } = Promise.withResolvers<void>();
  const holding = db.transaction().execute(async (tx) => {
    await tx.selectFrom('session').select('id').where('id', '=', s.session.id).forUpdate().execute();
    ready();
    await barrier;
    await tx
      .updateTable('session')
      .set({ vaultExpiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where('id', '=', s.session.id)
      .execute();
  });
  await held;
  const pending = s.vault.activity(s.auth);
  release();
  await holding;
  expect(await pending).toBe(false);
  expect(await s.vault.status(s.auth)).toEqual({ configured: true, unlocked: false, expiresAt: null });
});

it('requires a live actual session and never renews with API-key or shared-link credentials', async () => {
  const s = await setup();
  await expect(
    s.vault.activity({ ...s.auth, apiKey: { id: factory.uuid(), permissions: ['all'] } } as typeof s.auth),
  ).rejects.toThrow('session');
  await expect(s.vault.activity({ ...s.auth, sharedLink: { id: factory.uuid() } } as typeof s.auth)).rejects.toThrow(
    'session',
  );
  await db
    .updateTable('session')
    .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
    .where('id', '=', s.session.id)
    .execute();
  const before = await readLease(s.session.id);
  await expect(s.vault.activity(s.auth)).rejects.toThrow('active session');
  const after = await readLease(s.session.id);
  expect(after.vaultExpiresAt).toEqual(before.vaultExpiresAt);
});

it('reports a cleared grant only once so repeated startup locks are idempotent', async () => {
  const s = await setup();
  expect(await s.vault.lock(s.auth)).toBe(true);
  expect(await s.vault.lock(s.auth)).toBe(false);
  expect(await readLease(s.session.id)).toEqual(expect.objectContaining({ vaultExpiresAt: null, vaultRevision: null }));
});
