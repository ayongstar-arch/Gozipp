import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';

/**
 * One provider's assignment to a PublicServiceRequest. A request may go through several
 * assignments if a provider declines (DECLINED) and the request is re-matched.
 *
 * ACCEPTED is the only status that may ever be shown to a requester as "a responder has
 * confirmed" — see the Stage 1 Design Blueprint's "help is coming" gate (written for
 * EMERGENCY, but the same ACCEPTED-before-confirmation principle applies here too).
 */
@Entity('public_service_assignments')
export class PublicAssignmentEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  @Index()
  request_id: string;

  @Column({ type: 'uuid' })
  @Index()
  provider_id: string;

  /** ASSIGNED -> ACCEPTED -> EN_ROUTE -> IN_PROGRESS -> COMPLETED, or DECLINED/CANCELLED. */
  @Column({ type: 'varchar', length: 20, default: 'ASSIGNED' })
  @Index()
  status: string;

  @Column({ type: 'timestamptz', nullable: true })
  accepted_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  resolved_at: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}
