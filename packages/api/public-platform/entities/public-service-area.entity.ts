import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';

/**
 * A geographic area an organization/service is authorized to operate in.
 * Center + radius covers the Foundation stage; an optional PostGIS polygon is
 * available for later, more precise boundaries (dispatch does not read it yet).
 */
@Entity('public_service_areas')
export class PublicServiceAreaEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', nullable: true })
  @Index()
  organization_id: string | null;

  @Column({ type: 'uuid', nullable: true })
  service_type_id: string | null;

  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ type: 'float' })
  center_lat: number;

  @Column({ type: 'float' })
  center_lng: number;

  @Column({ type: 'float', default: 2000 })
  radius_m: number;

  @Column({
    type: 'geometry',
    spatialFeatureType: 'Polygon',
    srid: 4326,
    nullable: true,
  })
  @Index({ spatial: true })
  boundary: any;

  @Column({ type: 'boolean', default: true })
  is_active: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}
