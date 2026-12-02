import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, ManyToOne, JoinColumn, Index } from 'typeorm';
import { PublicProviderEntity } from './public-provider.entity';

/** One row per required verification check a provider must pass (master prompt section 5). */
@Entity('public_provider_verifications')
export class PublicProviderVerificationEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  @Index()
  provider_id: string;

  @ManyToOne(() => PublicProviderEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'provider_id' })
  provider: PublicProviderEntity;

  /** IDENTITY | ORGANIZATION | VEHICLE | DRIVER_QUALIFICATION | SERVICE_ELIGIBILITY | SERVICE_AREA */
  @Column({ type: 'varchar', length: 30 })
  verification_type: string;

  /** PENDING | APPROVED | REJECTED */
  @Column({ type: 'varchar', length: 20, default: 'PENDING' })
  status: string;

  @Column({ type: 'varchar', length: 100, nullable: true })
  reviewed_by: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  reviewed_at: Date | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;
}
