import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';

/** Append-only audit trail for every Public-domain write. Never updated or deleted. */
@Entity('public_audit_logs')
export class PublicAuditLogEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** ADMIN | ORG_MEMBER | PROVIDER | SYSTEM */
  @Column({ type: 'varchar', length: 20 })
  actor_type: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  actor_id: string | null;

  @Column({ type: 'uuid', nullable: true })
  @Index()
  organization_id: string | null;

  @Column({ type: 'varchar', length: 50, nullable: true })
  actor_role: string | null;

  @Column({ type: 'varchar', length: 100 })
  action: string;

  @Column({ type: 'varchar', length: 50 })
  @Index()
  entity_type: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  @Index()
  entity_id: string | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata: Record<string, any> | null;

  @CreateDateColumn({ type: 'timestamptz' })
  @Index()
  created_at: Date;
}
