import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";

@Entity({ name: "telemetry_events" })
@Index("idx_telemetry_event_name_created_at", ["eventName", "createdAt"])
@Index("idx_telemetry_user_created_at", ["userId", "createdAt"])
@Index("idx_telemetry_severity_created_at", ["severity", "createdAt"])
export class TelemetryEvent {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column({ type: "varchar", length: 64 })
  eventName!: string;

  @Column({ type: "varchar", length: 24, default: "info" })
  severity!: string;

  @Column({ type: "varchar", length: 48, nullable: true })
  category!: string | null;

  @Column({ type: "int", nullable: true })
  userId!: number | null;

  @Column({ type: "varchar", length: 128, nullable: true })
  anonymousId!: string | null;

  @Column({ type: "varchar", length: 128, nullable: true })
  sessionId!: string | null;

  @Column({ type: "varchar", length: 48, nullable: true })
  platform!: string | null;

  @Column({ type: "varchar", length: 48, nullable: true })
  clientVersion!: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  matchId!: string | null;

  @Column({ type: "varchar", length: 64, nullable: true })
  appState!: string | null;

  @Column({ type: "simple-json", nullable: true })
  payload!: Record<string, unknown> | null;

  @CreateDateColumn()
  createdAt!: Date;
}
