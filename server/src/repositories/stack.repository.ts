import { ForbiddenException, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { InjectKysely } from 'nestjs-kysely';
import type { ExpressionBuilder, Insertable, Kysely, Updateable } from 'kysely';
import { columns } from 'src/database.js';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { DB } from 'src/schema/index.js';
import { StackTable } from 'src/schema/tables/stack.table.js';
import { asUuid, withDefaultVisibility } from 'src/utils/database.js';
import {
  getVaultAccessContext,
  lockVaultMutationContext,
  vaultAssetFilter,
  vaultAssetMutationFilter,
  vaultAssetPredicate,
  withVaultStackMutation,
} from 'src/utils/vault-access.js';

export interface StackSearch {
  ownerId: string;
  primaryAssetId?: string;
}

const withAssets = (eb: ExpressionBuilder<DB, 'stack'>, withTags = false) => {
  return jsonArrayFrom(
    eb
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .selectAll('asset')
      .innerJoinLateral(
        (eb) =>
          eb
            .selectFrom('asset_exif')
            .$call(vaultAssetFilter('asset_exif.assetId'))
            .select(columns.exif)
            .whereRef('asset_exif.assetId', '=', 'asset.id')
            .as('exifInfo'),
        (join) => join.onTrue(),
      )
      .$if(withTags, (eb) =>
        eb.select((eb) =>
          jsonArrayFrom(
            eb
              .selectFrom('tag')
              .select(columns.tag)
              .innerJoin('tag_asset', 'tag.id', 'tag_asset.tagId')
              .$call(vaultAssetFilter('tag_asset.assetId'))
              .whereRef('tag_asset.assetId', '=', 'asset.id'),
          ).as('tags'),
        ),
      )
      .select((eb) => eb.fn.toJson('exifInfo').as('exifInfo'))
      .where('asset.deletedAt', 'is', null)
      .whereRef('asset.stackId', '=', 'stack.id')
      .$call(withDefaultVisibility)
      .orderBy('asset.fileCreatedAt', 'asc'),
  ).as('assets');
};

@Injectable()
export class StackRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({ params: [{ ownerId: DummyValue.UUID }] })
  search(query: StackSearch) {
    return this.db
      .selectFrom('stack')
      .$call(vaultAssetFilter('stack.primaryAssetId'))
      .selectAll('stack')
      .select(withAssets)
      .where('stack.ownerId', '=', query.ownerId)
      .$if(!!query.primaryAssetId, (eb) => eb.where('stack.primaryAssetId', '=', query.primaryAssetId!))
      .execute();
  }

  async create(entity: Omit<Insertable<StackTable>, 'primaryAssetId'>, assetIds: string[]) {
    return this.db.transaction().execute(async (tx) => {
      const context = getVaultAccessContext();
      if (context) {
        await lockVaultMutationContext(tx, context);
        const blocked = await tx
          .selectFrom('asset')
          .select('asset.id')
          .where((eb) =>
            eb.or([
              eb('asset.id', 'in', assetIds),
              eb(
                'asset.stackId',
                'in',
                eb.selectFrom('stack').select('stack.id').where('stack.primaryAssetId', 'in', assetIds),
              ),
            ]),
          )
          .where(sql<boolean>`NOT (${vaultAssetPredicate('asset.id', context)})`)
          .executeTakeFirst();
        if (blocked) throw new ForbiddenException('Stack contains unavailable media');
      }
      const stacks = await tx
        .selectFrom('stack')
        .where('stack.ownerId', '=', entity.ownerId)
        .where('stack.primaryAssetId', 'in', assetIds)
        .select('stack.id')
        .select((eb) =>
          jsonArrayFrom(
            eb
              .selectFrom('asset')
              .select('asset.id')
              .whereRef('asset.stackId', '=', 'stack.id')
              .where('asset.deletedAt', 'is', null),
          ).as('assets'),
        )
        .execute();

      const uniqueIds = new Set<string>(assetIds);

      // children
      for (const stack of stacks) {
        if (stack.assets && stack.assets.length > 0) {
          for (const asset of stack.assets) {
            uniqueIds.add(asset.id);
          }
        }
      }

      if (stacks.length > 0) {
        await tx
          .deleteFrom('stack')
          .where(
            'id',
            'in',
            stacks.map((stack) => stack.id),
          )
          .execute();
      }

      const newRecord = await tx
        .insertInto('stack')
        .values({ ...entity, primaryAssetId: assetIds[0] })
        .returning('id')
        .executeTakeFirstOrThrow();

      await tx
        .updateTable('asset')
        .$call(vaultAssetMutationFilter('asset.id'))
        .set({
          stackId: newRecord.id,
          updatedAt: new Date(),
        })
        .where('id', 'in', [...uniqueIds])
        .execute();

      return tx
        .selectFrom('stack')
        .$call(vaultAssetFilter('stack.primaryAssetId'))
        .selectAll('stack')
        .select(withAssets)
        .where('id', '=', newRecord.id)
        .executeTakeFirstOrThrow();
    });
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  async delete(id: string): Promise<void> {
    await withVaultStackMutation(this.db, [id], (tx) => tx.deleteFrom('stack').where('id', '=', asUuid(id)).execute());
  }

  async deleteAll(ids: string[]): Promise<void> {
    await withVaultStackMutation(this.db, ids, (tx) => tx.deleteFrom('stack').where('id', 'in', ids).execute());
  }

  update(id: string, entity: Updateable<StackTable>) {
    return withVaultStackMutation(this.db, [id], (tx) =>
      tx
        .updateTable('stack')
        .set(entity)
        .where('id', '=', asUuid(id))
        .returningAll('stack')
        .returning((eb) => withAssets(eb, true))
        .executeTakeFirstOrThrow(),
    );
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getById(id: string) {
    return this.db
      .selectFrom('stack')
      .$call(vaultAssetFilter('stack.primaryAssetId'))
      .selectAll()
      .select((eb) => withAssets(eb, true))
      .where('id', '=', asUuid(id))
      .executeTakeFirst();
  }

  @GenerateSql({ params: [DummyValue.UUID, DummyValue.UUID] })
  getForAssetRemoval(assetId: string) {
    return this.db
      .selectFrom('asset')
      .$call(vaultAssetFilter('asset.id'))
      .leftJoin('stack', 'stack.id', 'asset.stackId')
      .$call(vaultAssetFilter('stack.primaryAssetId'))
      .select(['stackId as id', 'stack.primaryAssetId'])
      .where('asset.id', '=', assetId)
      .executeTakeFirst();
  }

  @GenerateSql({ params: [{ sourceId: DummyValue.UUID, targetId: DummyValue.UUID }] })
  merge({ sourceId, targetId }: { sourceId: string; targetId: string }) {
    return withVaultStackMutation(this.db, [sourceId, targetId], (tx) =>
      tx
        .updateTable('asset')
        .$call(vaultAssetMutationFilter('asset.id'))
        .set({ stackId: targetId })
        .where('asset.stackId', '=', sourceId)
        .execute(),
    );
  }
}
