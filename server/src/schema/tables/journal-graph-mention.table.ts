// fork: journal graph - a page (asset) that names an entity, with the name as written on that page.
import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import { JournalGraphEntityTable } from 'src/schema/tables/journal-graph-entity.table.js';

@Table('journal_graph_mention')
export class JournalGraphMentionTable {
  // the primary key (entityId, assetId) already serves lookups by entity
  @ForeignKeyColumn(() => JournalGraphEntityTable, {
    type: 'integer',
    onDelete: 'CASCADE',
    primary: true,
    index: false,
  })
  entityId!: number;

  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', primary: true })
  assetId!: string;

  @Column({ type: 'text' })
  name!: string;

  // the kind as read on this page ('town', 'home', 'fictional')
  @Column({ type: 'text', nullable: true })
  kind!: string | null;

  @Column({ type: 'boolean', default: false })
  unsure!: Generated<boolean>;
}
