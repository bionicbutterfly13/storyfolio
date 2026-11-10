// fork: entry dates. Every date written on a page (asset_exif.description) as an entry header or mention, plus
// interim YYYY-MM-DD tags. Derived data: POST /entry-dates/sync rebuilds an asset's rows from scratch.
import { Column, ForeignKeyColumn, Index, Table } from '@immich/sql-tools';
import { AssetTable } from 'src/schema/tables/asset.table.js';

@Table('asset_entry_date')
@Index({ name: 'asset_entry_date_date_idx', columns: ['date'] })
export class AssetEntryDateTable {
  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', primary: true, index: false })
  assetId!: string;

  @Column({ type: 'integer', primary: true })
  line!: number;

  @Column({ type: 'date', primary: true })
  date!: string;

  // 'header' | 'mention' | 'tag'
  @Column({ type: 'character varying' })
  source!: string;

  @Column({ type: 'real' })
  confidence!: number;

  @Column({ type: 'character varying', default: '' })
  text!: string;
}
