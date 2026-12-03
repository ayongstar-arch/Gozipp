import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

/**
 * A rider/requester asking for a GOZIPP Public service: the generic request model proposed
 * in the Stage 1 Design Blueprint (section 2), shared by RESIDENCE, HOSPITAL and COMMUNITY.
 *
 * EMERGENCY is deliberately not a valid `domain` value here yet — that domain is blocked
 * pending open decisions D1 (shared MOTO/Public driver identity) and D3 (legal/regulatory
 * review), per the blueprint's recommended Stage 3 sequencing. TRANSIT has no request row in
 * Phase 1 (read-only schedule/zone information via the existing Service Catalog/Service Area).
 *
 * No foreign key to any existing table (passengers, drivers, trips): requester_phone is a
 * loose, unenforced reference, consistent with the rest of the Foundation schema.
 */
@Entity('public_service_requests')
export class PublicServiceRequestEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** RESIDENCE | HOSPITAL | COMMUNITY (EMERGENCY and TRANSIT are not valid here — see above). */
  @Column({ type: 'varchar', length: 30 })
  @Index()
  domain: string;

  @Column({ type: 'uuid', nullable: true })
  @Index()
  service_type_id: string | null;

  /** Set when the request is organization-scoped (RESIDENCE always; COMMUNITY/HOSPITAL optionally). */
  @Column({ type: 'uuid', nullable: true })
  @Index()
  organization_id: string | null;

  /** Loose reference — no FK to passengers. */
  @Column({ type: 'varchar', length: 20 })
  requester_phone: string;

  @Column({ type: 'double precision', nullable: true })
  pickup_lat: number | null;

  @Column({ type: 'double precision', nullable: true })
  pickup_lng: number | null;

  @Column({ type: 'text', nullable: true })
  need_description: string | null;

  /** Nullable — set for Hospital-style scheduled requests (e.g. a discharge pickup time). */
  @Column({ type: 'timestamptz', nullable: true })
  scheduled_for: Date | null;

  /** NORMAL | HIGH — not an emergency-priority field; EMERGENCY is a separate, not-yet-enabled domain. */
  @Column({ type: 'varchar', length: 10, default: 'NORMAL' })
  urgency: string;

  /** REQUESTED -> MATCHING -> ASSIGNED -> ACCEPTED -> EN_ROUTE -> IN_PROGRESS -> COMPLETED,
   *  with CANCELLED/UNFULFILLED reachable from any pre-COMPLETED state. */
  @Column({ type: 'varchar', length: 20, default: 'REQUESTED' })
  @Index()
  status: string;

  @Column({ type: 'text', nullable: true })
  cancel_reason: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
