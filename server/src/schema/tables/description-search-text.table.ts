// fork: search text - the stored search form of asset_exif.description: transcription markers removed, unaccented,
// abbreviation dots dropped (descriptionSearchTextSql). Kept in step by the description_search_text_sync triggers on
// asset_exif, so all-text search reads it instead of cleaning every page per query, and its trigram index backs the
// ILIKE pre-filter.
import { Column, ForeignKeyColumn, Index, Table } from '@immich/sql-tools';
import { AssetExifTable } from 'src/schema/tables/asset-exif.table.js';

@Table('description_search_text')
@Index({
  name: 'description_search_text_trgm_idx',
  using: 'gin',
  expression: '"text" gin_trgm_ops',
})
export class DescriptionSearchTextTable {
  @ForeignKeyColumn(() => AssetExifTable, { onDelete: 'CASCADE', primary: true })
  assetId!: string;

  @Column({ type: 'text' })
  text!: string;
}
