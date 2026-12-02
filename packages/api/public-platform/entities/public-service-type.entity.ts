import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, Index } from 'typeorm';

/** Catalog entry for one Public service (e.g. "Hospital internal transport"). */
@Entity('public_service_types')
export class PublicServiceTypeEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** EMERGENCY | HOSPITAL | RESIDENCE | COMMUNITY | TRANSIT */
  @Column({ type: 'varchar', length: 30 })
  @Index()
  domain: string;

  @Column({ type: 'varchar', length: 50, unique: true })
  code: string;

  @Column({ type: 'varchar', length: 150 })
  name_th: string;

  @Column({ type: 'varchar', length: 150 })
  name_en: string;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  required_verification_types: string[];

  @Column({ type: 'boolean', default: true })
  is_active: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}
