import { WorkflowTrigger } from '@immich/plugin-sdk';
import { Kysely } from 'kysely';
import { ClsServiceManager } from 'nestjs-cls';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import type { DB } from 'src/schema/index.js';
import { IntegrityReport, WorkflowResult } from 'src/enum.js';
import { ActivityRepository } from 'src/repositories/activity.repository.js';
import { AlbumRepository } from 'src/repositories/album.repository.js';
import { CryptoRepository } from 'src/repositories/crypto.repository.js';
import { DuplicateRepository } from 'src/repositories/duplicate.repository.js';
import { IntegrityRepository } from 'src/repositories/integrity.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { NotificationRepository } from 'src/repositories/notification.repository.js';
import { PersonRepository } from 'src/repositories/person.repository.js';
import { StackRepository } from 'src/repositories/stack.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { VaultRepository } from 'src/repositories/vault.repository.js';
import { WorkflowRepository } from 'src/repositories/workflow.repository.js';
import { BaseService } from 'src/services/base.service.js';
import { setVaultAccessContext } from 'src/utils/vault-access.js';
import { newMediumService } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let db: Kysely<DB>;
const crypto = new CryptoRepository();
const pin = '654987';
beforeAll(async () => {
  db = await getKyselyDB();
});
const run = <T>(auth: AuthDto, fn: () => Promise<T>) =>
  ClsServiceManager.getClsService().run(async () => {
    setVaultAccessContext(auth);
    return fn();
  });
const setup = async () => {
  const { ctx } = newMediumService(BaseService, { database: db, real: [], mock: [LoggingRepository] });
  const { user } = await ctx.newUser({ password: await crypto.hashBcrypt('synthetic-proof', 4) });
  const { result: session } = await ctx.newSession({ userId: user.id });
  const auth = factory.auth({ user: { id: user.id }, session: { id: session.id } });
  const vault = new VaultRepository(db, crypto);
  await vault.attempt(auth, { operation: 'setup', password: 'synthetic-proof', pin });
  await vault.attempt(auth, { operation: 'unlock', pin });
  const { asset: ordinary } = await ctx.newAsset({ ownerId: user.id });
  const { asset: hidden } = await ctx.newAsset({ ownerId: user.id });
  const { album } = await ctx.newAlbum({ ownerId: user.id }, [hidden.id]);
  const hideAndLock = async () => {
    expect(await vault.setHidden(auth, album.id, true)).toBe(true);
    await vault.lock(auth);
  };
  return { ctx, user, session, auth, vault, ordinary, hidden, album, hideAndLock };
};

it('does not split a duplicate pair just by opening cleanup under locked CLS', async () => {
  const s = await setup();
  const duplicateId = factory.uuid();
  await db.updateTable('asset').set({ duplicateId }).where('id', 'in', [s.ordinary.id, s.hidden.id]).execute();
  await s.hideAndLock();
  await run(s.auth, () => new DuplicateRepository(db).cleanupSingletonGroups(s.user.id));
  const stored = await db
    .selectFrom('asset')
    .select('duplicateId')
    .where('id', 'in', [s.ordinary.id, s.hidden.id])
    .execute();
  expect(stored.map(({ duplicateId }) => duplicateId)).toEqual([duplicateId, duplicateId]);
});

it('rejects whole mixed-stack collapse and merge instead of detaching a protected child', async () => {
  const s = await setup();
  const { stack: source } = await s.ctx.newStack({ ownerId: s.user.id }, [s.ordinary.id, s.hidden.id]);
  const { asset: targetAsset } = await s.ctx.newAsset({ ownerId: s.user.id });
  const { asset: targetSecond } = await s.ctx.newAsset({ ownerId: s.user.id });
  const { stack: target } = await s.ctx.newStack({ ownerId: s.user.id }, [targetAsset.id, targetSecond.id]);
  await s.hideAndLock();
  const stacks = new StackRepository(db);
  await run(s.auth, async () => {
    await expect(stacks.create({ ownerId: s.user.id }, [s.ordinary.id, targetAsset.id])).rejects.toThrow('unavailable');
    await expect(stacks.merge({ sourceId: source.id, targetId: target.id })).rejects.toThrow('unavailable');
    await expect(stacks.delete(source.id)).rejects.toThrow('unavailable');
  });
  const children = await db
    .selectFrom('asset')
    .select(['id', 'stackId'])
    .where('id', 'in', [s.ordinary.id, s.hidden.id])
    .execute();
  expect(children.every(({ stackId }) => stackId === source.id)).toBe(true);
  expect(await db.selectFrom('stack').select('id').where('id', '=', source.id).executeTakeFirst()).toBeDefined();
});

it('preserves a person group during structural empty cleanup and rejects partial protected-face merge', async () => {
  const s = await setup();
  const { person: source } = await s.ctx.newPerson({ ownerId: s.user.id });
  const { person: target } = await s.ctx.newPerson({ ownerId: s.user.id });
  const { assetFace: privateFace } = await s.ctx.newAssetFace({
    assetId: s.hidden.id,
    personGroupId: source.personGroupId,
  });
  const { assetFace: visibleFace } = await s.ctx.newAssetFace({
    assetId: s.ordinary.id,
    personGroupId: source.personGroupId,
  });
  await db
    .updateTable('person')
    .set({ faceAssetId: privateFace.id })
    .where('ownerId', '=', s.user.id)
    .where('personGroupId', '=', source.personGroupId)
    .execute();
  await s.hideAndLock();
  const people = new PersonRepository(db);
  await run(s.auth, async () => {
    await people.deleteEmptyGroups();
    await expect(
      people.reassignFaces({
        oldPersonGroupId: source.personGroupId,
        newPersonGroupId: target.personGroupId,
        ownerId: s.user.id,
      }),
    ).rejects.toThrow('unavailable');
    await expect(people.delete([source.personGroupId], s.user.id)).rejects.toThrow('unavailable');
  });
  expect(
    await db.selectFrom('person_group').select('id').where('id', '=', source.personGroupId).executeTakeFirst(),
  ).toBeDefined();
  const faces = await db
    .selectFrom('asset_face')
    .select('personGroupId')
    .where('id', 'in', [privateFace.id, visibleFace.id])
    .execute();
  expect(faces.every(({ personGroupId }) => personGroupId === source.personGroupId)).toBe(true);
});

it.each(['unhide', 'remove-all'])(
  'rechecks revocation after a vault-row barrier before %s can remove protection',
  async (action) => {
    const s = await setup();
    expect(await s.vault.setHidden(s.auth, s.album.id, true)).toBe(true);
    let ready!: () => void;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (ready = resolve));
    const barrier = new Promise<void>((resolve) => (release = resolve));
    const holding = db.transaction().execute(async (tx) => {
      await tx.selectFrom('user_vault').select('userId').where('userId', '=', s.user.id).forUpdate().execute();
      ready();
      await barrier;
    });
    await held;
    const pending =
      action === 'unhide'
        ? s.vault.setHidden(s.auth, s.album.id, false)
        : run(s.auth, () => new AlbumRepository(db).removeAssetsFromAll([s.hidden.id]));
    // This commits while the mutation cannot get past the vault-row barrier.
    await s.vault.lock(s.auth);
    release();
    await holding;
    if (action === 'unhide') expect(await pending).toBe(false);
    else await expect(pending).rejects.toThrow('unavailable');
    expect(
      await db.selectFrom('user_hidden_album').select('albumId').where('albumId', '=', s.album.id).executeTakeFirst(),
    ).toBeDefined();
    expect(
      await db
        .selectFrom('album_asset')
        .select('assetId')
        .where('albumId', '=', s.album.id)
        .where('assetId', '=', s.hidden.id)
        .executeTakeFirst(),
    ).toBeDefined();
  },
);

it('never serves a stale or legacy crop after a feature-face change or a late generation job', async () => {
  const s = await setup();
  const { person } = await s.ctx.newPerson({ ownerId: s.user.id });
  const { assetFace: privateFace } = await s.ctx.newAssetFace({
    assetId: s.hidden.id,
    personGroupId: person.personGroupId,
  });
  const { assetFace: visibleFace } = await s.ctx.newAssetFace({
    assetId: s.ordinary.id,
    personGroupId: person.personGroupId,
  });
  const people = new PersonRepository(db);
  await people.update({ ...person, faceAssetId: privateFace.id });
  await people.publishThumbnail({
    ...person,
    sourceFaceId: privateFace.id,
    sourceAssetId: s.hidden.id,
    thumbnailPath: '/synthetic/private-crop.jpeg',
  });
  await s.hideAndLock();
  await run(s.auth, async () => {
    await expect(people.getForThumbnail(person)).resolves.toEqual(expect.objectContaining({ thumbnailPath: null }));
    // Simulate the native feature-face selection before the asynchronous job finishes.
    await people.update({ ownerId: s.user.id, personGroupId: person.personGroupId, faceAssetId: visibleFace.id });
    await expect(people.getForThumbnail(person)).resolves.toEqual(expect.objectContaining({ thumbnailPath: null }));
    await people.publishThumbnail({
      ...person,
      sourceFaceId: visibleFace.id,
      sourceAssetId: s.ordinary.id,
      thumbnailPath: '/synthetic/visible-version.jpeg',
    });
    await people.publishThumbnail({
      ...person,
      sourceFaceId: privateFace.id,
      sourceAssetId: s.hidden.id,
      thumbnailPath: '/synthetic/stale-private-version.jpeg',
    });
    await expect(people.getForThumbnail(person)).resolves.toEqual(
      expect.objectContaining({ thumbnailPath: '/synthetic/visible-version.jpeg' }),
    );
    // A migration captured old bytes before the new crop publication. Generic
    // path writes must discard provenance, never retain the current visible source.
    await people.update({
      ownerId: s.user.id,
      personGroupId: person.personGroupId,
      thumbnailPath: '/synthetic/migrated-old-private.jpeg',
    });
    await expect(people.getForThumbnail(person)).resolves.toEqual(expect.objectContaining({ thumbnailPath: null }));
    await people.updateAll([{ ownerId: s.user.id, personGroupId: person.personGroupId, faceAssetId: privateFace.id }]);
    const changed = await db
      .selectFrom('person')
      .select(['thumbnailPath', 'thumbnailSourceAssetId'])
      .where('ownerId', '=', s.user.id)
      .where('personGroupId', '=', person.personGroupId)
      .executeTakeFirstOrThrow();
    expect(changed).toEqual({ thumbnailPath: '', thumbnailSourceAssetId: null });
  });
  await db
    .updateTable('person')
    .set({ thumbnailPath: '/synthetic/legacy-crop.jpeg', thumbnailSourceAssetId: null })
    .where('ownerId', '=', s.user.id)
    .where('personGroupId', '=', person.personGroupId)
    .execute();
  await run(
    s.auth,
    async () =>
      await expect(people.getForThumbnail(person)).resolves.toEqual(expect.objectContaining({ thumbnailPath: null })),
  );
});

it('redacts mutation DTOs while preserving cover and denying known notification IDs', async () => {
  const s = await setup();
  const { album: overlap } = await s.ctx.newAlbum({ ownerId: s.user.id, albumThumbnailAssetId: s.hidden.id }, [
    s.ordinary.id,
    s.hidden.id,
  ]);
  const notifications = new NotificationRepository(db);
  const notice = await notifications.create({
    userId: s.user.id,
    title: 'private album',
    description: 'secret',
    data: { albumId: s.album.id },
  });
  await s.hideAndLock();
  await run(s.auth, async () => {
    const updated = await new AlbumRepository(db).update(overlap.id, { albumName: 'renamed' }, s.user.id);
    expect(updated.albumThumbnailAssetId).toBeNull();
    await expect(notifications.update(notice.id, { readAt: new Date() })).rejects.toThrow();
  });
  const storedAlbum = await db
    .selectFrom('album')
    .select('albumThumbnailAssetId')
    .where('id', '=', overlap.id)
    .executeTakeFirstOrThrow();
  expect(storedAlbum.albumThumbnailAssetId).toBe(s.hidden.id);
  const storedNotice = await db
    .selectFrom('notification')
    .select('readAt')
    .where('id', '=', notice.id)
    .executeTakeFirstOrThrow();
  expect(storedNotice.readAt).toBeNull();
});

it('denies Integrity path-only original and cached person crop while retaining structural tracked-path knowledge', async () => {
  const s = await setup();
  const integrity = new IntegrityRepository(db);
  const { person } = await s.ctx.newPerson({
    ownerId: s.user.id,
    thumbnailPath: '/synthetic/person-private.jpeg',
    thumbnailSourceAssetId: s.hidden.id,
  });
  const original = await integrity.create({ path: s.hidden.originalPath, type: IntegrityReport.UntrackedFile });
  const crop = await integrity.create({ path: person.thumbnailPath, type: IntegrityReport.UntrackedFile });
  await s.hideAndLock();
  await run(s.auth, async () => {
    await expect(integrity.getById(original.id)).rejects.toThrow();
    await expect(integrity.getById(crop.id)).rejects.toThrow();
    expect(await integrity.getTrackedPaths([s.hidden.originalPath, person.thumbnailPath])).toHaveLength(2);
  });
});

it('retains a nonempty protected tag during global empty-tag maintenance', async () => {
  const s = await setup();
  const { tag } = await s.ctx.newTag({ userId: s.user.id, value: 'private-tag' });
  await s.ctx.newTagAsset({ tagIds: [tag.id!], assetIds: [s.hidden.id] });
  await s.hideAndLock();
  const logger = { setContext: vi.fn(), log: vi.fn() } as unknown as LoggingRepository;
  await run(s.auth, () => new TagRepository(db, logger).deleteEmptyTags());
  expect(await db.selectFrom('tag').select('id').where('id', '=', tag.id!).executeTakeFirst()).toBeDefined();
  expect(await db.selectFrom('tag_asset').select('assetId').where('tagId', '=', tag.id!).execute()).toHaveLength(1);
});

it('recognizes companion-only shared audiences and their session rooms', async () => {
  const s = await setup();
  const { user: viewer } = await s.ctx.newUser();
  const { result: viewerSession } = await s.ctx.newSession({ userId: viewer.id });
  const { asset: motion } = await s.ctx.newAsset({ ownerId: s.user.id });
  await db.updateTable('asset').set({ livePhotoVideoId: motion.id }).where('id', '=', s.hidden.id).execute();
  const { album: shared } = await s.ctx.newAlbum({ ownerId: s.user.id }, [motion.id]);
  await db
    .insertInto('album_user')
    .values({ albumId: shared.id, userId: viewer.id, role: 'viewer' as never })
    .execute();
  await s.hideAndLock();
  expect(await s.vault.hasAffectedHiddenAlbums(viewer.id)).toBe(true);
  expect(await s.vault.hasAffectedHiddenAlbums(viewerSession.id)).toBe(true);
  expect(await s.vault.invalidationAudience(s.user.id, s.album.id)).toContain(viewer.id);
});

it('moves a shared person cluster structurally without leaving protected faces behind', async () => {
  const s = await setup();
  const { user: other } = await s.ctx.newUser();
  const { person: original } = await s.ctx.newPerson({ ownerId: s.user.id });
  await db.insertInto('person').values({ ownerId: other.id, personGroupId: original.personGroupId }).execute();
  const { assetFace: face } = await s.ctx.newAssetFace({ assetId: s.hidden.id, personGroupId: original.personGroupId });
  const cluster = await db
    .insertInto('cluster_group')
    .values({ name: 'synthetic cluster' })
    .returning('id')
    .executeTakeFirstOrThrow();
  await s.hideAndLock();
  await run(s.auth, () => new PersonRepository(db).reassignCluster({ userId: s.user.id, newClusterId: cluster.id }));
  const person = await db
    .selectFrom('person')
    .select('personGroupId')
    .where('ownerId', '=', s.user.id)
    .executeTakeFirstOrThrow();
  const storedFace = await db
    .selectFrom('asset_face')
    .select('personGroupId')
    .where('id', '=', face.id)
    .executeTakeFirstOrThrow();
  expect(person.personGroupId).not.toBe(original.personGroupId);
  expect(storedFace.personGroupId).toBe(person.personGroupId);
  const otherPerson = await db
    .selectFrom('person')
    .select('personGroupId')
    .where('ownerId', '=', other.id)
    .executeTakeFirstOrThrow();
  expect(otherPerson.personGroupId).toBe(original.personGroupId);
});

it('filters protected overlap activity and workflow asset logs before counts and limits', async () => {
  const s = await setup();
  const { album: overlap } = await s.ctx.newAlbum({ ownerId: s.user.id }, [s.ordinary.id, s.hidden.id]);
  await db
    .insertInto('activity')
    .values([
      { albumId: overlap.id, userId: s.user.id, assetId: s.hidden.id, comment: 'private', isLiked: false },
      { albumId: overlap.id, userId: s.user.id, assetId: s.ordinary.id, comment: 'visible', isLiked: false },
      { albumId: overlap.id, userId: s.user.id, assetId: null, comment: 'album-level', isLiked: false },
    ])
    .execute();
  const workflow = await db
    .insertInto('workflow')
    .values({ ownerId: s.user.id, trigger: WorkflowTrigger.AssetCreate })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db
    .insertInto('workflow_log')
    .values([
      {
        workflowId: workflow.id,
        result: WorkflowResult.Completed,
        triggerDataId: s.hidden.id,
        runId: factory.uuid(),
        createdAt: new Date('2026-01-02'),
      },
      {
        workflowId: workflow.id,
        result: WorkflowResult.Completed,
        triggerDataId: s.ordinary.id,
        runId: factory.uuid(),
        createdAt: new Date('2026-01-01'),
      },
    ])
    .execute();
  await s.hideAndLock();
  await run(s.auth, async () => {
    const activities = await new ActivityRepository(db).search({ albumId: overlap.id });
    expect(activities.map(({ comment }) => comment).sort((a, b) => (a ?? '').localeCompare(b ?? ''))).toEqual([
      'album-level',
      'visible',
    ]);
    expect(await new ActivityRepository(db).getStatistics({ albumId: overlap.id })).toEqual({ comments: 2, likes: 0 });
    const logs = await new WorkflowRepository(db).getLogs(workflow.id, { limit: 1 });
    expect(logs.map(({ triggerDataId }) => triggerDataId)).toEqual([s.ordinary.id]);
  });
});
