import { Capacitor } from '@capacitor/core';
import { LocalNotifications, LocalNotificationSchema } from '@capacitor/local-notifications';
import {
  LocalNotificationPreferences,
  Property,
  RentObligation,
  Tenant,
  Unit,
} from '../types/assetTrack';
import {
  diffDaysDateOnly,
  resolveCycleDueDate,
  shiftBillingCycle,
  toDateOnlyInTimeZone,
} from '../domain/rentWorkflow';
import { formatIndianDate } from '../utils/formatters';

export type NotificationPermissionStatus =
  | 'granted'
  | 'denied'
  | 'prompt'
  | 'unsupported';

export interface ScheduledOfflineAlertPreview {
  id: number;
  category: 'rent_due' | 'overdue' | 'lease_expiry';
  title: string;
  body: string;
  scheduledDateIso: string; // YYYY-MM-DD
  scheduledAtIso: string;   // ISO timestamp
  unitCode: string;
  tenantName: string;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: LocalNotificationPreferences = {
  enabled: true,
  rentDueAlerts: true,
  overdueAlerts: true,
  leaseExpiryAlerts: true,
  reminderHour: 9,
};

const ASSET_TRACK_NOTIF_CHANNEL_ID = 'asset_track_rent_alerts';
const ASSET_TRACK_NOTIF_ID_MIN = 1000;
const ASSET_TRACK_NOTIF_ID_MAX = 1999;
const LAST_WEB_ALERT_DATE_KEY = 'asset_track_last_web_alert_date_v1';

function buildTriggerTimestamp(dateIso: string, hour: number): Date {
  const [y, m, d] = dateIso.split('-').map(Number);
  const clampedHour = Math.min(22, Math.max(6, Math.round(hour || 9)));
  return new Date(y, (m || 1) - 1, d || 1, clampedHour, 0, 0, 0);
}

function addDaysIso(dateIso: string, deltaDays: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

export async function getNotificationPermissionStatus(): Promise<NotificationPermissionStatus> {
  if (Capacitor.isNativePlatform()) {
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display === 'granted') return 'granted';
      if (perm.display === 'denied') return 'denied';
      return 'prompt';
    } catch {
      return 'unsupported';
    }
  }

  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  return 'prompt';
}

export async function requestNotificationPermission(): Promise<NotificationPermissionStatus> {
  if (Capacitor.isNativePlatform()) {
    try {
      const perm = await LocalNotifications.requestPermissions();
      if (perm.display === 'granted') return 'granted';
      if (perm.display === 'denied') return 'denied';
      return 'prompt';
    } catch {
      return 'unsupported';
    }
  }

  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    const result = await Notification.requestPermission();
    if (result === 'granted') return 'granted';
    if (result === 'denied') return 'denied';
    return 'prompt';
  } catch {
    return 'unsupported';
  }
}

function isValidCalendarIso(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Deterministically plans upcoming offline alerts (rent due, overdue, and lease expiries)
 * purely from local vault data on device.
 */
export function buildOfflineAlertPlan(params: {
  units: Unit[];
  tenants: Tenant[];
  properties: Property[];
  obligations: RentObligation[];
  preferences?: LocalNotificationPreferences;
  referenceDateIso?: string;
}): ScheduledOfflineAlertPreview[] {
  const prefs = params.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES;
  if (!prefs.enabled) return [];

  const todayIso =
    params.referenceDateIso ?? toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
  const currentCycle = todayIso.slice(0, 7);
  const nextCycle = shiftBillingCycle(currentCycle, 1);

  const tenantById = new Map(params.tenants.map((t) => [t.id, t]));
  const propertyById = new Map(params.properties.map((p) => [p.id, p]));
  const alerts: ScheduledOfflineAlertPreview[] = [];
  let nextId = ASSET_TRACK_NOTIF_ID_MIN;

  for (const unit of params.units) {
    if (!unit.tenantId || unit.status === 'vacant') continue;
    const tenant = tenantById.get(unit.tenantId);
    if (!tenant) continue;
    const property = propertyById.get(unit.propertyId);
    const propLabel = property?.name ? ` (${property.name})` : '';

    // 1. Rent Due Day Reminder
    if (prefs.rentDueAlerts) {
      const thisMonthDueIso = resolveCycleDueDate(
        currentCycle,
        unit.dueDayOfMonth || 5
      );
      const isThisCycleUnpaid = unit.status !== 'paid';
      const targetDueIso =
        isThisCycleUnpaid && thisMonthDueIso >= todayIso
          ? thisMonthDueIso
          : resolveCycleDueDate(nextCycle, unit.dueDayOfMonth || 5);

      const triggerDate = buildTriggerTimestamp(targetDueIso, prefs.reminderHour);
      alerts.push({
        id: nextId++,
        category: 'rent_due',
        title: `Rent Due: ${unit.unitCode}${propLabel}`,
        body: `${tenant.name}'s monthly rent is due on ${formatIndianDate(targetDueIso)}.`,
        scheduledDateIso: targetDueIso,
        scheduledAtIso: triggerDate.toISOString(),
        unitCode: unit.unitCode,
        tenantName: tenant.name,
      });
    }

    // 2. Overdue Alert
    if (prefs.overdueAlerts && unit.status === 'overdue') {
      const openOb = params.obligations.find(
        (o) => o.unitId === unit.id && o.balance > 0
      );
      const hasValidObDue = Boolean(openOb?.dueDate && isValidCalendarIso(openOb.dueDate));
      const daysOverdue =
        unit.overdueDays ??
        (hasValidObDue ? Math.max(1, diffDaysDateOnly(todayIso, openOb!.dueDate)) : 1);

      const nextMorningIso = addDaysIso(todayIso, 1);
      const triggerDate = buildTriggerTimestamp(nextMorningIso, prefs.reminderHour);
      alerts.push({
        id: nextId++,
        category: 'overdue',
        title: `Overdue Rent: ${unit.unitCode}`,
        body: `${tenant.name} is ${daysOverdue} ${daysOverdue === 1 ? 'day' : 'days'} past the rent due date.`,
        scheduledDateIso: nextMorningIso,
        scheduledAtIso: triggerDate.toISOString(),
        unitCode: unit.unitCode,
        tenantName: tenant.name,
      });
    }

    // 3. Lease Expiry Reminders (30 days & 7 days before leaseEnd)
    if (prefs.leaseExpiryAlerts && tenant.leaseEnd && isValidCalendarIso(tenant.leaseEnd)) {
      for (const leadDays of [30, 7]) {
        const alertDateIso = addDaysIso(tenant.leaseEnd, -leadDays);
        if (alertDateIso >= todayIso && diffDaysDateOnly(alertDateIso, todayIso) <= 90) {
          const triggerDate = buildTriggerTimestamp(alertDateIso, prefs.reminderHour);
          alerts.push({
            id: nextId++,
            category: 'lease_expiry',
            title: `Lease Expiring in ${leadDays}d: ${unit.unitCode}`,
            body: `${tenant.name}'s lease ends on ${formatIndianDate(tenant.leaseEnd)}. Review renewal or escalation.`,
            scheduledDateIso: alertDateIso,
            scheduledAtIso: triggerDate.toISOString(),
            unitCode: unit.unitCode,
            tenantName: tenant.name,
          });
        }
      }
    }
  }

  return alerts
    .filter((a) => a.id <= ASSET_TRACK_NOTIF_ID_MAX)
    .sort((a, b) => a.scheduledDateIso.localeCompare(b.scheduledDateIso));
}

export async function syncOfflineNotifications(params: {
  units: Unit[];
  tenants: Tenant[];
  properties: Property[];
  obligations: RentObligation[];
  preferences?: LocalNotificationPreferences;
}): Promise<{
  permissionStatus: NotificationPermissionStatus;
  scheduledCount: number;
  previews: ScheduledOfflineAlertPreview[];
}> {
  const prefs = params.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES;
  const previews = buildOfflineAlertPlan({
    ...params,
    preferences: prefs,
  });
  const permissionStatus = await getNotificationPermissionStatus();

  if (Capacitor.isNativePlatform()) {
    try {
      const pending = await LocalNotifications.getPending();
      const assetIds = pending.notifications
        .filter(
          (n) =>
            n.id >= ASSET_TRACK_NOTIF_ID_MIN && n.id <= ASSET_TRACK_NOTIF_ID_MAX
        )
        .map((n) => ({ id: n.id }));

      if (assetIds.length > 0) {
        await LocalNotifications.cancel({ notifications: assetIds });
      }

      if (!prefs.enabled || permissionStatus !== 'granted' || previews.length === 0) {
        return { permissionStatus, scheduledCount: 0, previews };
      }

      if (Capacitor.getPlatform() === 'android') {
        await LocalNotifications.createChannel({
          id: ASSET_TRACK_NOTIF_CHANNEL_ID,
          name: 'Rent & Lease Alerts',
          description: 'Offline reminders for rent due dates, overdue units, and lease renewals',
          importance: 4,
          visibility: 0,
        }).catch(() => {});
      }

      const nowMs = Date.now();
      const notifications: LocalNotificationSchema[] = previews
        .map((item) => {
          const atDate = new Date(item.scheduledAtIso);
          const triggerAt =
            atDate.getTime() > nowMs + 5_000
              ? atDate
              : new Date(nowMs + 60_000);
          return {
            id: item.id,
            title: item.title,
            body: item.body,
            channelId: ASSET_TRACK_NOTIF_CHANNEL_ID,
            schedule: { at: triggerAt, allowWhileIdle: true },
          };
        });

      await LocalNotifications.schedule({ notifications });
      return {
        permissionStatus,
        scheduledCount: notifications.length,
        previews,
      };
    } catch {
      return { permissionStatus, scheduledCount: 0, previews };
    }
  }

  // Web / PWA fallback: show today's due or overdue digest at most once per day
  if (
    prefs.enabled &&
    permissionStatus === 'granted' &&
    typeof window !== 'undefined' &&
    'Notification' in window
  ) {
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    const dueToday = previews.filter((p) => p.scheduledDateIso === todayIso);
    if (dueToday.length > 0) {
      let lastAlertDay: string | null = null;
      try {
        lastAlertDay = window.localStorage.getItem(LAST_WEB_ALERT_DATE_KEY);
      } catch {
        // ignore storage restrictions
      }
      if (lastAlertDay !== todayIso) {
        try {
          window.localStorage.setItem(LAST_WEB_ALERT_DATE_KEY, todayIso);
          const first = dueToday[0];
          const extra =
            dueToday.length > 1 ? ` (+${dueToday.length - 1} more today)` : '';
          new Notification(`${first.title}${extra}`, {
            body: first.body,
          });
        } catch {
          // ignore web notification failures in restricted contexts
        }
      }
    }
  }

  return {
    permissionStatus,
    scheduledCount: permissionStatus === 'granted' && prefs.enabled ? previews.length : 0,
    previews,
  };
}

export async function sendTestOfflineNotification(): Promise<{
  ok: boolean;
  message: string;
}> {
  let perm = await getNotificationPermissionStatus();
  if (perm === 'prompt') {
    perm = await requestNotificationPermission();
  }
  if (perm === 'denied') {
    return {
      ok: false,
      message: 'Notifications are blocked in OS settings. Allow notifications and try again.',
    };
  }
  if (perm === 'unsupported') {
    return {
      ok: false,
      message: 'Notifications are not supported in this browser environment.',
    };
  }

  if (Capacitor.isNativePlatform()) {
    try {
      if (Capacitor.getPlatform() === 'android') {
        await LocalNotifications.createChannel({
          id: ASSET_TRACK_NOTIF_CHANNEL_ID,
          name: 'Rent & Lease Alerts',
          importance: 4,
          visibility: 0,
        }).catch(() => {});
      }
      await LocalNotifications.schedule({
        notifications: [
          {
            id: 1999,
            title: 'Asset Track Alerts Active',
            body: 'Offline rent due, overdue, and lease expiry alerts will notify you on this phone.',
            channelId: ASSET_TRACK_NOTIF_CHANNEL_ID,
            schedule: { at: new Date(Date.now() + 2000), allowWhileIdle: true },
          },
        ],
      });
      return { ok: true, message: 'Test notification scheduled in 2 seconds.' };
    } catch {
      return { ok: false, message: 'Unable to schedule native notification.' };
    }
  }

  try {
    new Notification('Asset Track Alerts Active', {
      body: 'Offline rent due, overdue, and lease expiry alerts are enabled on this device.',
    });
    return { ok: true, message: 'Test notification triggered on this device.' };
  } catch {
    return { ok: false, message: 'Browser blocked the test notification.' };
  }
}
