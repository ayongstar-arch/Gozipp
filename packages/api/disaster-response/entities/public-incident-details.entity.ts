import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Disaster-specific detail for one public_service_requests row (1:1).
 *
 * The shared request pipeline keeps its own status vocabulary; the DAR twelve
 * state lifecycle lives in `incident_state` here so shuttle/hospital/residence
 * behaviour is never changed (G2 §4).
 *
 * The PostGIS `geom` column is deliberately not mapped: it is written and
 * queried with raw SQL so a geography type is never round-tripped through the
 * entity mapper. Use DisasterIncidentService for anything geo-related.
 */
@Entity('public_incident_details')
export class PublicIncidentDetailsEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', unique: true })
  @Index()
  request_id: string;

  @Column({ type: 'varchar', length: 40 })
  @Index()
  category: string;

  @Column({ type: 'varchar', length: 30, default: 'SUBMITTED' })
  @Index()
  incident_state: string;

  @Column({ type: 'varchar', length: 4, default: 'P3' })
  @Index()
  priority: string;

  @Column({ type: 'int', default: 1 })
  affected_count: number;

  @Column({ type: 'int', default: 0 })
  vulnerable_elderly: number;

  @Column({ type: 'int', default: 0 })
  vulnerable_children: number;

  @Column({ type: 'int', default: 0 })
  vulnerable_disabled: number;

  @Column({ type: 'int', default: 0 })
  vulnerable_medical: number;

  @Column({ type: 'boolean', default: true })
  reporter_is_victim: boolean;

  @Column({ type: 'varchar', length: 120, nullable: true })
  reporter_name: string | null;

  /** Citizen (passenger) that filed the request — the only ownership proof used by /disaster/me. */
  @Column({ type: 'uuid', nullable: true })
  @Index()
  requester_user_id: string | null;

  @Column({ type: 'int', nullable: true })
  flood_depth_cm: number | null;

  @Column({ type: 'text', nullable: true })
  address_text: string | null;

  @Column({ type: 'uuid', nullable: true, unique: true })
  client_request_id: string | null;

  @Column({ type: 'timestamptz' })
  terms_accepted_at: Date;

  @Column({ type: 'uuid', nullable: true })
  verified_by: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  verified_at: Date | null;

  @Column({ type: 'varchar', length: 40, nullable: true })
  verified_source: string | null;

  @Column({ type: 'varchar', length: 160, nullable: true })
  referred_to: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  referred_at: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
