import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, ManyToOne, JoinColumn, Index } from 'typeorm';
import { PublicOrganizationEntity } from './public-organization.entity';

/**
 * Staff of an organization portal. Links loosely (by id, no FK) to an existing
 * admins/passengers row when the person already has a GOZIPP account, so this
 * table never constrains or cascades onto existing identity tables.
 */
@Entity('public_organization_members')
@Index(['organization_id', 'phone'], { unique: true })
export class PublicOrganizationMemberEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  @Index()
  organization_id: string;

  @ManyToOne(() => PublicOrganizationEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organization_id' })
  organization: PublicOrganizationEntity;

  /** Loose reference only — no FK to admins/passengers (see Database ERD audit). */
  @Column({ type: 'uuid', nullable: true })
  linked_admin_id: string | null;

  @Column({ type: 'uuid', nullable: true })
  linked_passenger_id: string | null;

  @Column({ type: 'varchar', length: 150 })
  display_name: string;

  @Column({ type: 'varchar', length: 20 })
  phone: string;

  /** ORG_ADMIN | DISPATCHER | STAFF */
  @Column({ type: 'varchar', length: 30, default: 'STAFF' })
  role_in_org: string;

  @Column({ type: 'varchar', length: 20, default: 'ACTIVE' })
  status: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}
