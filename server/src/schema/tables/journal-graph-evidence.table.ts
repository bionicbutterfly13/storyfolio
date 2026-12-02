// fork: journal graph - a page (asset) that is evidence for a relation, with the time it gives as written.
import { Column, ForeignKeyColumn, type Generated, Table } from '@immich/sql-tools';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import { JournalGraphRelationTable } from 'src/schema/tables/journal-graph-relation.table.js';

@Table('journal_graph_evidence')
export class JournalGraphEvidenceTable {
  // the primary key (relationId, assetId) already serves lookups by relation
  @ForeignKeyColumn(() => JournalGraphRelationTable, {
    type: 'integer',
    onDelete: 'CASCADE',
    primary: true,
    index: false,
  })
  relationId!: number;

  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', primary: true })
  assetId!: string;

  @Column({ type: 'text', nullable: true })
  whenText!: string | null;

  @Column({ type: 'boolean', default: false })
  unsure!: Generated<boolean>;
}
