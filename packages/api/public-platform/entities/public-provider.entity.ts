import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

/**
 * A verified-network member able to receive Public dispatch assignments:
 * an individual, an organization-attached provider, a fleet operator, or a public agency.
 *
 * linked_driver_id is OPTIONAL and intentionally not enforced anywhere yet — whether an
 * existing MOTO driver may also serve as a Public provider, and whether that requires a
 * shared active-assignment lock, is an open decision (Stage 0 audit, section 10) left to
 * PublicDispatch (a later stage). Setting this field here does not grant the driver any
 * Public capability by itself.
 */
@Entity('public_providers')
export class PublicProviderEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** INDIVIDUAL | ORGANIZATION | FLEET_OPERATOR | PUBLIC_AGENCY */
  @Column({ type: 'varchar', length: 20 })
  @Index()
  category: string;

  @Column({ type: 'uuid', nullable: true })
  @Index()
  organization_id: string | null;

  /** Loose reference to drivers.id — no FK, not auto-populated. */
  @Column({ type: 'uuid', nullable: true })
  linked_driver_id: string | null;

  @Column({ type: 'varchar', length: 150 })
  display_name: string;

  @Column({ type: 'varchar', length: 20, unique: true })
  phone: string;

  /** APPLIED -> UNDER_REVIEW -> VERIFIED -> ACTIVE -> SUSPENDED -> REVOKED */
  @Column({ type: 'varchar', length: 20, default: 'APPLIED' })
  @Index()
  status: string;

  /** Domains (HOSPITAL/RESIDENCE/COMMUNITY/TRANSIT/EMERGENCY) this provider is eligible for.
   *  Populated only by an explicit activation decision, never automatically. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  eligible_domains: string[];

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
