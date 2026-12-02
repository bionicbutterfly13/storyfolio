// fork: journal graph - the people, places, events, groups and things the journal pages name. Loaded from an outside
// store, which owns the ids; the server only reads these tables (src/repositories/journal-graph.repository.ts).
import { Column, type Generated, PrimaryColumn, Table } from '@immich/sql-tools';

@Table('journal_graph_entity')
export class JournalGraphEntityTable {
  @PrimaryColumn({ type: 'integer' })
  id!: number;

  // 'person' | 'place' | 'event' | 'group' | 'thing'
  @Column({ type: 'text' })
  type!: string;

  @Column({ type: 'text' })
  name!: string;

  // empty: an entity's kind for a viewer comes from the kinds read on the pages that viewer may see
  @Column({ type: 'text', nullable: true })
  kind!: string | null;

  @Column({ type: 'text', nullable: true })
  note!: string | null;

  @Column({ type: 'text', array: true, default: [] })
  aliases!: Generated<string[]>;
}
