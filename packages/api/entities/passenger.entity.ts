import { Entity, Column, PrimaryGeneratedColumn, CreateDateColumn, UpdateDateColumn, Index } from 'typeorm';

@Entity('passengers')
export class PassengerEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ unique: true, nullable: true })
  @Index()
  phone: string;

  @Column()
  name: string;

  @Column({ nullable: true })
  email: string;

  @Column({ nullable: true })
  avatar_url: string;

  @Column({ nullable: true })
  profile_pic_url: string;

  // Auth
  @Column({ type: 'enum', enum: ['OTP', 'LINE', 'GOOGLE'], default: 'OTP' })
  auth_provider: string;

  @Column({ nullable: true })
  pin_hash: string; // bcrypt hash of 6-digit PIN

  @Column({ nullable: true })
  provider_id: string; // LINE userId or Google sub

  @Column({ nullable: true })
  webauthn_current_challenge: string; // Stores challenge for WebAuthn Registration/Authentication

  // Credits
  @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 })
  points_balance: number;

  @Column({ default: 0 })
  total_rides: number;

  @Column({ default: 3 })
  free_rides_remaining: number;

  @Column({ type: 'int', default: 0 })
  community_points_balance: number;

  // Referral
  @Column({ nullable: true })
  referral_code: string;

  @Column({ nullable: true }) // New column for tracking who referred this passenger
  referred_by_id: string;

  /** Set instead of referred_by_id when a driver's QR or code brought this passenger. */
  @Column({ type: 'uuid', nullable: true })
  referred_by_driver_id: string | null;

  /** The first real ride was with the driver who invited them: an admin decides on the reward. */
  @Column({ type: 'timestamptz', nullable: true })
  referral_review_at: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  referral_rejected_at: Date | null;

  /** When the inviter was rewarded for this passenger's first real ride. */
  @Column({ type: 'timestamptz', nullable: true })
  referral_rewarded_at: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at: Date;
}
