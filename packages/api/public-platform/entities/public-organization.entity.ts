import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

/**
 * A tenant of the GOZIPP Public network: a hospital, condominium, community group,
 * transit operator or public agency. Fully additive — no column here is read by
 * any existing MOTO/TAXI code path.
 */
@Entity('public_organizations')
export class PublicOrganizationEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 200 })
  name: string;

  /** One of HOSPITAL | RESIDENCE | COMMUNITY | TRANSIT | EMERGENCY | OTHER. Advisory only. */
  @Column({ type: 'varchar', length: 30, default: 'OTHER' })
  @Index()
  primary_domain: string;

  @Column({ type: 'varchar', length: 150, nullable: true })
  contact_name: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  contact_phone: string | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  contact_email: string | null;

  /** PENDING -> ACTIVE -> SUSPENDED -> REVOKED. See ProviderVerificationService for transition rules. */
  @Column({ type: 'varchar', length: 20, default: 'PENDING' })
  @Index()
  status: string;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
