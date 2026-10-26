import { Column, ForeignKeyColumn, type Generated, Int8, Table, Timestamp } from '@immich/sql-tools';
import { UserTable } from 'src/schema/tables/user.table.js';

@Table('user_vault')
export class UserVaultTable {
  @ForeignKeyColumn(() => UserTable, { primary: true, onDelete: 'CASCADE', onUpdate: 'CASCADE' })
  userId!: string;

  @Column({ nullable: true })
  pinHash!: string | null;

  @Column({ type: 'bigint', default: 0 })
  revision!: Generated<Int8>;

  @Column({ type: 'integer', default: 0 })
  failedAttempts!: Generated<number>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  cooldownUntil!: Timestamp | null;
}
