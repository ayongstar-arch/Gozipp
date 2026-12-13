import { Column, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Operational availability of a team (DAR §6.3).
 *
 * Deliberately separate from public_providers.status, which is the
 * administrative lifecycle (APPLIED/UNDER_REVIEW/VERIFIED/ACTIVE/SUSPENDED/
 * REVOKED). "Suspended" is administrative, "Completed" belongs to an
 * assignment — neither is an availability state (G2 ADR-D6-1).
 *
 * `geom` is DB-only (raw SQL), same convention as public_incident_details.
 */
@Entity('public_provider_availability')
export class PublicProviderAvailabilityEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', unique: true })
  @Index()
  provider_id: string;

  /** OFFLINE | AVAILABLE | ASSIGNED | ON_MISSION | TEMPORARILY_UNAVAILABLE */
  @Column({ type: 'varchar', length: 30, default: 'OFFLINE' })
  @Index()
  status: string;

  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ type: 'double precision', nullable: true })
  lat: number | null;

  @Column({ type: 'double precision', nullable: true })
  lng: number | null;

  /** When the team last said "I am available" — used as the dispatch tie-break. */
  @Column({ type: 'timestamptz', nullable: true })
  available_at: Date | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
