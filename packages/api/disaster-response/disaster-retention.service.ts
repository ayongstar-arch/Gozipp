import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { RETENTION_DAYS, formatUnknownError } from './disaster-response.constants';
import { DisasterAlertService } from './disaster-alert.service';
import { DisasterAvailabilityService } from './disaster-availability.service';
import { DisasterCapabilityService } from './disaster-capability.service';
import { DisasterHazardService } from './disaster-hazard.service';

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Retention + housekeeping sweep (DAR §13, §15).
 *
 * Runs on its own unref'd timer rather than being added to the public
 * platform's worker, so disaster housekeeping can never slow down or block
 * shuttle work:
 *   - expired certificates stop counting as capability evidence
 *   - teams with no position update for 6 hours stop being "available"
 *   - expired hazard polygons stop blocking routes forever
 *   - published alerts flip to EXPIRED
 *   - closed incidents older than 90 days lose phone/name/precise location
 */
@Injectable()
export class DisasterRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DisasterRetentionService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly dataSource: DataSource,
    private readonly capabilities: DisasterCapabilityService,
    private readonly availability: DisasterAvailabilityService,
    private readonly hazards: DisasterHazardService,
    private readonly alerts: DisasterAlertService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => {
      void this.sweep().catch(() => undefined);
    }, SWEEP_INTERVAL_MS);
    if (this.timer.unref) this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async sweep(): Promise<Record<string, number>> {
    const result: Record<string, number> = {};

    try {
      result.expiredCapabilities = await this.capabilities.expireSweep();
      result.staleTeams = await this.availability.expireStale(6);
      result.expiredHazards = await this.hazards.expireSweep();
      result.expiredAlerts = await this.alerts.expireSweep();
      result.anonymizedIncidents = await this.anonymizeClosedIncidents(RETENTION_DAYS.incidentPii);
    } catch (err) {
      this.logger.warn(`Disaster retention sweep failed: ${formatUnknownError(err)}`);
    }

    return result;
  }

  /**
   * DAR §13: keep only what is needed. After the window a closed incident keeps
   * its outcome and audit trail but loses the reporter identity and exact point.
   */
  private async anonymizeClosedIncidents(days: number): Promise<number> {
    const rows: Array<{ request_id: string }> = await this.dataSource.query(
      `WITH stale AS (
         SELECT id, request_id
           FROM public_incident_details
          WHERE incident_state IN ('RESOLVED','CANCELLED','REFERRED','UNABLE_TO_COMPLETE')
            AND updated_at < now() - ($1 || ' days')::interval
            AND (reporter_name IS NOT NULL
                 OR requester_user_id IS NOT NULL
                 OR address_text IS NOT NULL
                 OR geom IS NOT NULL)
          LIMIT 500
       )
       UPDATE public_incident_details d
          SET reporter_name = NULL,
              requester_user_id = NULL,
              address_text = NULL,
              geom = NULL,
              updated_at = now()
         FROM stale
        WHERE d.id = stale.id
       RETURNING d.request_id`,
      [String(days)],
    );

    if (!rows.length) return 0;

    const requestIds = rows.map((row) => row.request_id);
    await this.dataSource.query(
      `UPDATE public_service_requests
          SET requester_phone = 'anon:' || substr(md5(requester_phone), 1, 16),
              need_description = NULL,
              pickup_lat = NULL,
              pickup_lng = NULL
        WHERE id = ANY($1::uuid[])`,
      [requestIds],
    );

    return rows.length;
  }
}
