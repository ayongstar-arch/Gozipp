import { Column, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Shelter / relief distribution point / medical post (DAR §5.1, §9.2).
 *
 * Service areas describe where an organization *operates*; a shelter needs
 * capacity, occupancy and provenance (who says it is open, when, how
 * trustworthy). Those do not belong in public_service_areas (G2 ADR-D6).
 *
 * `geom` is DB-only (raw SQL).
 */
@Entity('public_shelters')
export class PublicShelterEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** SHELTER | RELIEF_POINT | MEDICAL_POST */
  @Column({ type: 'varchar', length: 20 })
  @Index()
  kind: string;

  @Column({ type: 'uuid', nullable: true })
  @Index()
  organization_id: string | null;

  @Column({ type: 'varchar', length: 160 })
  name: string;

  @Column({ type: 'text', nullable: true })
  address_text: string | null;

  @Column({ type: 'int', nullable: true })
  capacity: number | null;

  @Column({ type: 'int', nullable: true })
  occupancy: number | null;

  /** OPEN | FULL | CLOSED */
  @Column({ type: 'varchar', length: 20, default: 'OPEN' })
  @Index()
  status: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  contact_phone: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  source_name: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  observed_at: Date | null;

  @Column({ type: 'varchar', length: 20, default: 'FIELD_REPORT' })
  confidence: string;

  @Column({ type: 'uuid', nullable: true })
  verified_by: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  verified_at: Date | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
