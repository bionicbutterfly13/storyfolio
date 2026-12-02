// fork: journal graph - a relation between two entities. start/end are partial ISO dates as text (YYYY, YYYY-MM or
// YYYY-MM-DD). Ids come from the outside store.
import { Column, ForeignKeyColumn, PrimaryColumn, Table } from '@immich/sql-tools';
import { JournalGraphEntityTable } from 'src/schema/tables/journal-graph-entity.table.js';

@Table('journal_graph_relation')
export class JournalGraphRelationTable {
  @PrimaryColumn({ type: 'integer' })
  id!: number;

  @ForeignKeyColumn(() => JournalGraphEntityTable, { type: 'integer', onDelete: 'CASCADE' })
  srcId!: number;

  @ForeignKeyColumn(() => JournalGraphEntityTable, { type: 'integer', onDelete: 'CASCADE' })
  dstId!: number;

  @Column({ type: 'text' })
  type!: string;

  @Column({ type: 'text', nullable: true })
  start!: string | null;

  @Column({ type: 'text', nullable: true })
  end!: string | null;
}
