import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Hazard / restricted / closed-road polygon (DAR §7.4, §9.2).
 *
 * This is the only source the safety gate trusts for "is the area or route
 * safe". With no official feed available (G2 ADR-D5) rows are entered by a
 * dispatcher or reported by a field team, and every row records who said it,
 * when, and how confident they were. If there is no row, the gate says
 * UNCONFIRMED rather than assuming safety.
 *
 * `geom` is DB-only (raw SQL).
 */
@Entity('public_hazard_zones')
export class PublicHazardZoneEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** FLOOD | DANGER | RESTRICTED | ROAD_CLOSED */
  @Column({ type: 'varchar', length: 20 })
  @Index()
  kind: string;

  @Column({ type: 'smallint', default: 2 })
  severity: number;

  /** False means the gate must assume the route is impassable. */
  @Column({ type: 'boolean', default: false })
  passable: boolean;

  @Column({ type: 'varchar', length: 160 })
  source_name: string;

  /** OFFICIAL | FIELD_TEAM | DISPATCHER | ADAPTER */
  @Column({ type: 'varchar', length: 20 })
  source_kind: string;

  @Column({ type: 'varchar', length: 20, default: 'FIELD_REPORT' })
  confidence: string;

  @Column({ type: 'timestamptz' })
  observed_at: Date;

  /** After this instant the zone no longer counts as current evidence. */
  @Column({ type: 'timestamptz', nullable: true })
  expires_at: Date | null;

  @Column({ type: 'uuid', nullable: true })
  created_by: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}
