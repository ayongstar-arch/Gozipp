import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Disaster alert (DAR §10.1) with the governance fields of §10.2.
 *
 * Kept separate from assistance requests by design: news must never be created
 * as a side effect of someone asking for help, and unverified field reports are
 * never presented as an authority announcement.
 *
 * `area_geom` is DB-only (raw SQL).
 */
@Entity('public_disaster_alerts')
export class PublicDisasterAlertEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 40 })
  @Index()
  category: string;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'text' })
  body: string;

  @Column({ type: 'varchar', length: 160, nullable: true })
  source_name: string | null;

  @Column({ type: 'text', nullable: true })
  source_url: string | null;

  @Column({ type: 'uuid', nullable: true })
  publisher_id: string | null;

  /** ORG | AUTHORITY | SYSTEM */
  @Column({ type: 'varchar', length: 20 })
  publisher_kind: string;

  /** OFFICIAL | VERIFIED | FIELD_REPORT | UNVERIFIED */
  @Column({ type: 'varchar', length: 20, default: 'FIELD_REPORT' })
  confidence: string;

  @Column({ type: 'varchar', length: 20, default: 'DRAFT' })
  @Index()
  status: string;

  @Column({ type: 'uuid', nullable: true })
  @Index()
  organization_id: string | null;

  @Column({ type: 'boolean', default: true })
  is_public: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  published_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  expires_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  review_due_at: Date | null;

  @Column({ type: 'uuid', nullable: true })
  retracted_by: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  retracted_at: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
