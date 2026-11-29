'use client';

import { useState, useEffect, useCallback } from 'react';
import { adminFetch } from '@/lib/adminApi';

export type ActivityEventType =
  | 'TRIP_COMPLETED'
  | 'DRIVER_JOINED'
  | 'NEW_REGISTRATION'
  | 'QUEUE_OVERRIDE'
  | 'ALERT';

export interface ActivityEvent {
  id: string;
  type: ActivityEventType;
  description: string;
  timestamp: Date;
  actor?: string;
}

export interface KpiData {
  activeDrivers: number;
  pendingDrivers: number;
  pendingVehicles: number;
  totalDrivers: number;
  totalPassengers: number;
  tripsToday: number;
  completedTripsToday: number;
  revenueToday: number;
  avgWaitTime: string;
  systemHealth: 'HEALTHY' | 'WARNING' | 'CRITICAL';
  serviceBreakdown: {
    motoTripsToday: number;
    taxiTripsToday: number;
    motoDriversOnline: number;
    taxiDriversOnline: number;
    totalTaxiVehicles: number;
  };
  taxiFlags: {
    matchingEnabled: boolean;
    dispatchEnabled: boolean;
    publicBookingEnabled: boolean;
  };
}

export interface HourlyTrip {
  hour: string;
  count: number;
}

export interface DailyRevenue {
  day: string;
  amount: number;
  trips?: number;
}

export interface ActiveQueueSummary {
  id: string;
  name: string;
  area: string;
  queueCount: number;
}

function mapAuditActionToType(action: string): ActivityEventType {
  if (action?.includes('QUEUE')) return 'QUEUE_OVERRIDE';
  if (action?.includes('DRIVER_APPROVED')) return 'DRIVER_JOINED';
  if (action?.includes('REJECT') || action?.includes('SUSPEND')) return 'ALERT';
  if (action?.includes('CONFIG')) return 'NEW_REGISTRATION';
  return 'TRIP_COMPLETED';
}

export function useAdminDashboard() {
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [kpis, setKpis] = useState<KpiData>({
    activeDrivers: 0,
    pendingDrivers: 0,
    pendingVehicles: 0,
    totalDrivers: 0,
    totalPassengers: 0,
    tripsToday: 0,
    completedTripsToday: 0,
    revenueToday: 0,
    avgWaitTime: '0s',
    systemHealth: 'HEALTHY',
    serviceBreakdown: {
      motoTripsToday: 0,
      taxiTripsToday: 0,
      motoDriversOnline: 0,
      taxiDriversOnline: 0,
      totalTaxiVehicles: 0,
    },
    taxiFlags: {
      matchingEnabled: false,
      dispatchEnabled: false,
      publicBookingEnabled: false,
    },
  });
  const [hourlyTrips, setHourlyTrips] = useState<HourlyTrip[]>([]);
  const [dailyRevenue, setDailyRevenue] = useState<DailyRevenue[]>([]);
  const [recentActivity, setRecentActivity] = useState<ActivityEvent[]>([]);
  const [activeQueues, setActiveQueues] = useState<ActiveQueueSummary[]>([]);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      const [stats, activityRes, queuesRes] = await Promise.all([
        adminFetch<any>('/api/v1/admin/dashboard/stats'),
        adminFetch<any>('/api/v1/admin/dashboard/activity').catch(() => ({ activities: [] })),
        adminFetch<any>('/api/v1/admin/queues/active').catch(() => []),
      ]);

      const waitSec = Number(stats?.avgWaitTimeSeconds || 0);
      const waitDisplay = waitSec >= 60 ? `${(waitSec / 60).toFixed(1)} นาที` : `${waitSec} วินาที`;
      const dbOk = stats?.systemHealth?.database === 'OK';

      setKpis({
        activeDrivers: stats?.activeDrivers ?? 0,
        pendingDrivers: stats?.pendingDrivers ?? 0,
        pendingVehicles: stats?.pendingVehicles ?? 0,
        totalDrivers: stats?.totalDrivers ?? 0,
        totalPassengers: stats?.totalPassengers ?? 0,
        tripsToday: stats?.tripsToday ?? 0,
        completedTripsToday: stats?.completedTripsToday ?? 0,
        revenueToday: stats?.financials?.revenueToday ?? 0,
        avgWaitTime: waitDisplay,
        systemHealth: dbOk ? 'HEALTHY' : 'WARNING',
        serviceBreakdown: stats?.serviceBreakdown || {
          motoTripsToday: 0,
          taxiTripsToday: 0,
          motoDriversOnline: 0,
          taxiDriversOnline: 0,
          totalTaxiVehicles: 0,
        },
        taxiFlags: stats?.taxiFlags || {
          matchingEnabled: false,
          dispatchEnabled: false,
          publicBookingEnabled: false,
        },
      });

      setHourlyTrips(Array.isArray(stats?.hourlyTrips) ? stats.hourlyTrips : []);
      setDailyRevenue(Array.isArray(stats?.dailyRevenue) ? stats.dailyRevenue : []);

      const acts = Array.isArray(activityRes?.activities) ? activityRes.activities : [];
      setRecentActivity(
        acts.map((a: any) => ({
          id: a.id,
          type: mapAuditActionToType(a.action),
          description: `${a.action} — ${a.resourceType}${a.resourceId ? ` (${String(a.resourceId).slice(0, 12)})` : ''}`,
          timestamp: new Date(a.timestamp || Date.now()),
          actor: a.actorRole || a.actor || 'ADMIN',
        })),
      );

      setActiveQueues(Array.isArray(queuesRes) ? queuesRes.slice(0, 5) : []);
    } catch (e: any) {
      setError(e?.message || 'ไม่สามารถเชื่อมต่อฐานข้อมูล KPI สดได้');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 30000);
    return () => clearInterval(timer);
  }, [refresh]);

  return {
    kpis,
    hourlyTrips,
    dailyRevenue,
    recentActivity,
    activeQueues,
    isLoading,
    error,
    refresh,
  };
}
