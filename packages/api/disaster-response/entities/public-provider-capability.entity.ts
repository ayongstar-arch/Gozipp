import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, Unique } from 'typeorm';

/**
 * Capability a rescue/volunteer provider holds (DAR §6.2).
 *
 * Kept in its own table on purpose: the shared VERIFICATION_TYPES enum in
 * public-platform is used by hospital/residence/shuttle and is never widened by
 * disaster work (G2 ADR-D3).
 */
@Entity('public_provider_capabilities')
@Unique('uq_public_provider_capability', ['provider_id', 'capability'])
export class PublicProviderCapabilityEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  @Index()
  provider_id: string;

  @Column({ type: 'varchar', length: 40 })
  capability: string;

  /** PENDING -> ACTIVE -> EXPIRED | REVOKED */
  @Column({ type: 'varchar', length: 20, default: 'PENDING' })
  @Index()
  status: string;

  @Column({ type: 'text', nullable: true })
  certificate_ref: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  issued_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  expires_at: Date | null;

  @Column({ type: 'uuid', nullable: true })
  verified_by: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  verified_at: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}
