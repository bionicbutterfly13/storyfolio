import { ForeignKeyColumn, Table } from '@immich/sql-tools';
import { AlbumTable } from 'src/schema/tables/album.table.js';
import { UserTable } from 'src/schema/tables/user.table.js';

@Table('user_hidden_album')
export class UserHiddenAlbumTable {
  @ForeignKeyColumn(() => UserTable, { primary: true, onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  userId!: string;

  @ForeignKeyColumn(() => AlbumTable, { primary: true, index: true, onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  albumId!: string;
}
