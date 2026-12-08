import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

@Entity('public_shuttle_routes')
@Index('idx_public_shuttle_routes_org', ['organization_id', 'is_active'])
export class PublicShuttleRouteEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  organization_id: string;

  @Column({ type: 'uuid' })
  service_area_id: string;

  @Column({ length: 30 })
  code: string;

  @Column({ length: 200 })
  name_th: string;

  @Column({ length: 200, nullable: true })
  name_en: string | null;

  @Column({ length: 30, default: 'FIXED_LOOP' })
  route_mode: 'FIXED_LOOP' | 'POINT_TO_POINT' | 'FLEX_ZONE';

  @Column({ type: 'int', default: 15, nullable: true })
  headway_mins: number | null;

  @Column({ default: true })
  is_active: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}

@Entity('public_shuttle_stops')
export class PublicShuttleStopEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  organization_id: string;

  @Column({ type: 'uuid' })
  route_id: string;

  @Column({ type: 'int' })
  stop_sequence: number;

  @Column({ length: 200 })
  name_th: string;

  @Column({ length: 200, nullable: true })
  name_en: string | null;

  // Managed explicitly via PostGIS ST_MakePoint / ST_AsGeoJSON
  @Column({ type: 'text', select: false, nullable: true })
  location: any;

  @Column({ type: 'int', default: 60 })
  geofence_radius_m: number;

  @Column({ default: false })
  is_accessible: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}

@Entity('public_emergency_handoff_logs')
@Index('idx_public_emg_handoff_org_created', ['organization_id', 'created_at'])
export class PublicEmergencyHandoffLogEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', nullable: true })
  organization_id: string | null;

  @Column({ type: 'uuid' })
  passenger_id: string;

  @Column({ type: 'text', select: false, nullable: true })
  caller_location: any;

  @Column({ type: 'double precision', nullable: true })
  accuracy_m: number | null;

  @Column({ type: 'text', nullable: true })
  resolved_address: string | null;

  @Column({ length: 40, default: 'EMS_1669' })
  handoff_target: 'EMS_1669' | 'LOCAL_MUNICIPAL_DESK';

  @Column({ default: false })
  org_alerted: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}

@Entity('public_vehicles')
@Index('idx_public_vehicles_org_active', ['organization_id', 'is_active', 'verification_status'])
export class PublicVehicleEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  organization_id: string;

  @Column({ type: 'uuid', nullable: true })
  assigned_provider_id: string | null;

  @Column({ length: 30 })
  plate: string;

  @Column({ length: 40, default: 'EV_GOLF_SHUTTLE' })
  vehicle_type: 'EV_GOLF_SHUTTLE' | 'VAN' | 'MINIBUS' | 'SEDAN' | 'WHEELCHAIR_VAN';

  @Column({ type: 'int', default: 4 })
  seat_capacity: number;

  @Column({ type: 'int', default: 0 })
  wheelchair_slots: number;

  @Column({ length: 20, default: 'PENDING' })
  verification_status: 'PENDING' | 'VERIFIED' | 'SUSPENDED';

  @Column({ type: 'date', nullable: true })
  insurance_expiry_date: string | null;

  @Column({ default: true })
  is_active: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}

@Entity('public_vehicle_documents')
@Index('idx_public_vehicle_docs_vehicle', ['vehicle_id'])
export class PublicVehicleDocumentEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  organization_id: string;

  @Column({ type: 'uuid' })
  vehicle_id: string;

  @Column({ length: 40 })
  doc_type: string;

  @Column({ type: 'text' })
  file_url: string;

  @Column({ type: 'date', nullable: true })
  expiry_date: string | null;

  @Column({ length: 20, default: 'PENDING' })
  status: 'PENDING' | 'VERIFIED' | 'REJECTED';

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}
