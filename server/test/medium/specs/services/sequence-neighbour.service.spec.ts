// fork: sequence navigation
import { Kysely } from 'kysely';
import { AssetVisibility } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { PartnerRepository } from 'src/repositories/partner.repository.js';
import { DB } from 'src/schema/index.js';
import { SequenceNeighbourService } from 'src/services/sequence-neighbour.service.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

const setup = (db?: Kysely<DB>) =>
  newMediumService(SequenceNeighbourService, {
    database: db || defaultDatabase,
    real: [AssetRepository, AccessRepository, PartnerRepository],
    mock: [LoggingRepository],
  });

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

type Ctx = ReturnType<typeof setup>['ctx'];

/** an asset as the timeline sees it (the timeline inner-joins asset_exif) */
const addAsset = async (ctx: Ctx, ownerId: string, at: string, dto: Parameters<Ctx['newAsset']>[0] = {}) => {
  const date = new Date(at);
  const { asset } = await ctx.newAsset({ ownerId, localDateTime: date, fileCreatedAt: date, ...dto });
  await ctx.newExif({ assetId: asset.id, make: 'Canon' });
  return asset;
};

/** ids sharing a random prefix whose order is set by the last digit */
const idsInOrder = () => {
  const prefix = factory.uuid().slice(0, -1);
  return (n: number) => `${prefix}${n}`;
};

describe(SequenceNeighbourService.name, { timeout: 120_000 }, () => {
  it('orders like the timeline: local date, then capture time, then file name (not id)', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const auth = factory.auth({ user });
    const T = '2024-05-01T10:00:00.000Z';
    const id = idsInOrder();

    const before = await addAsset(ctx, user.id, '2024-04-30T10:00:00.000Z');
    // same timestamp; file-name order (a, b, c) differs from id order (b, c, a)
    const a = await addAsset(ctx, user.id, T, { id: id(3), originalFileName: 'a.jpg' });
    const b = await addAsset(ctx, user.id, T, { id: id(1), originalFileName: 'b.jpg' });
    const c = await addAsset(ctx, user.id, T, { id: id(2), originalFileName: 'c.jpg' });
    // local date decides first: x is on 05-01 locally even though its UTC capture time is later than y's
    const x = await addAsset(ctx, user.id, T, {
      localDateTime: new Date('2024-05-01T23:00:00.000Z'),
      fileCreatedAt: new Date('2024-05-02T05:00:00.000Z'),
      originalFileName: 'x.jpg',
    });
    const y = await addAsset(ctx, user.id, T, {
      localDateTime: new Date('2024-05-02T01:00:00.000Z'),
      fileCreatedAt: new Date('2024-05-02T04:00:00.000Z'),
      originalFileName: 'y.jpg',
    });

    const order = [before, a, b, c, x, y];
    for (const [i, asset] of order.entries()) {
      await expect(sut.getNeighbours(auth, asset.id)).resolves.toEqual({
        previous: order[i - 1]?.id,
        next: order[i + 1]?.id,
      });
    }
  });

  it("skips stack children, trashed, archived, hidden and other users' assets", async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const { user: other } = await ctx.newUser();
    const auth = factory.auth({ user });

    const first = await addAsset(ctx, user.id, '2024-06-01T10:00:00.000Z');
    const primary = await addAsset(ctx, user.id, '2024-06-01T10:00:01.000Z');
    const child = await addAsset(ctx, user.id, '2024-06-01T10:00:02.000Z');
    await ctx.newStack({ ownerId: user.id }, [primary.id, child.id]);
    await addAsset(ctx, user.id, '2024-06-01T10:00:03.000Z', { deletedAt: new Date() });
    await addAsset(ctx, user.id, '2024-06-01T10:00:04.000Z', { visibility: AssetVisibility.Archive });
    await addAsset(ctx, user.id, '2024-06-01T10:00:05.000Z', { visibility: AssetVisibility.Hidden });
    await addAsset(ctx, other.id, '2024-06-01T10:00:06.000Z');
    const last = await addAsset(ctx, user.id, '2024-06-01T10:00:07.000Z');

    await expect(sut.getNeighbours(auth, first.id)).resolves.toEqual({ previous: undefined, next: primary.id });
    await expect(sut.getNeighbours(auth, primary.id)).resolves.toEqual({ previous: first.id, next: last.id });
    await expect(sut.getNeighbours(auth, last.id)).resolves.toEqual({ previous: primary.id, next: undefined });
  });

  it('includes partner assets only when the partner is shown in the timeline', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const { user: shown } = await ctx.newUser();
    const { user: hidden } = await ctx.newUser();
    await ctx.newPartner({ sharedById: shown.id, sharedWithId: user.id, inTimeline: true });
    await ctx.newPartner({ sharedById: hidden.id, sharedWithId: user.id, inTimeline: false });
    const auth = factory.auth({ user });

    const mine = await addAsset(ctx, user.id, '2024-07-01T10:00:00.000Z');
    await addAsset(ctx, hidden.id, '2024-07-01T10:00:01.000Z');
    const partner = await addAsset(ctx, shown.id, '2024-07-01T10:00:02.000Z');
    const partnerArchived = await addAsset(ctx, shown.id, '2024-07-01T10:00:03.000Z', {
      visibility: AssetVisibility.Archive,
    });

    await expect(sut.getNeighbours(auth, mine.id)).resolves.toEqual({ previous: undefined, next: partner.id });
    await expect(sut.getNeighbours(auth, partner.id)).resolves.toEqual({ previous: mine.id, next: undefined });
    expect(partnerArchived.id).toBeDefined();
  });

  it('requires read access to the asset', async () => {
    const { sut, ctx } = setup();
    const { user } = await ctx.newUser();
    const { user: other } = await ctx.newUser();
    const asset = await addAsset(ctx, other.id, '2024-08-01T10:00:00.000Z');

    await expect(sut.getNeighbours(factory.auth({ user }), asset.id)).rejects.toThrow();
  });
});
