// Thin typed wrappers around the database API. Every figure comes from
// get_timesheet / get_period_summary so all screens show identical numbers.
import { db, PHOTO_BUCKET } from "./supabase";
import type { AttendanceEvent, DayData, Directory, EventType, Shift, Summary } from "./types";

function check<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw r.error;
  return r.data;
}

export async function myClockState(): Promise<{ shift: Shift | null; last_check: string | null; server_time: string }> {
  return check(await db.rpc("my_clock_state"));
}

export interface ClockInput {
  type: EventType; photoPath?: string | null; siteId?: string | null;
  latitude?: number | null; longitude?: number | null; accuracy?: number | null;
  deviceTime?: string | null; offline?: boolean; clientId?: string | null; note?: string | null;
}
export async function clockEvent(i: ClockInput): Promise<{ event: AttendanceEvent; shift: Shift | null; duplicate: boolean }> {
  return check(await db.rpc("clock_event", {
    p_event_type: i.type, p_photo_path: i.photoPath ?? null, p_site_id: i.siteId ?? null,
    p_latitude: i.latitude ?? null, p_longitude: i.longitude ?? null, p_accuracy: i.accuracy ?? null,
    p_device_time: i.deviceTime ?? null, p_offline: i.offline ?? false, p_client_event_id: i.clientId ?? null, p_note: i.note ?? null,
  }));
}

export async function uploadPhoto(userId: string, blob: Blob): Promise<string> {
  const path = `${userId}/${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomUUID()}.jpg`;
  const { error } = await db.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (error) throw error;
  return path;
}
/** Best effort: the storage policy only allows removing a fresh, unused photo. */
export function discardPhoto(path: string): void {
  db.storage.from(PHOTO_BUCKET).remove([path]).catch(() => undefined);
}
export async function signedPhotos(paths: (string | null)[], ttl = 900): Promise<Record<string, string>> {
  const unique = [...new Set(paths.filter((p): p is string => !!p))];
  if (!unique.length) return {};
  const { data, error } = await db.storage.from(PHOTO_BUCKET).createSignedUrls(unique, ttl);
  if (error) return {};
  return Object.fromEntries((data ?? []).filter(x => x.signedUrl && !x.error).map(x => [x.path!, x.signedUrl as string]));
}

export async function getTimesheet(from: string, to: string, userId?: string | null): Promise<DayData[]> {
  const rows = check(await db.rpc("get_timesheet", { p_from: from, p_to: to, p_user: userId ?? null })) as { data: DayData }[];
  return rows.map(r => r.data);
}
export async function getSummary(from: string, to: string, userId?: string | null): Promise<{ user_id: string; data: Summary }[]> {
  return check(await db.rpc("get_period_summary", { p_from: from, p_to: to, p_user: userId ?? null }));
}
export async function getEvents(userId: string, fromIso: string, toIso: string): Promise<AttendanceEvent[]> {
  return check(await db.from("attendance_events").select("*").eq("user_id", userId)
    .gte("occurred_at", fromIso).lt("occurred_at", toIso).order("occurred_at")) as AttendanceEvent[];
}
export async function directory(): Promise<Directory[]> {
  return check(await db.from("employee_directory").select("*").order("full_name")) as Directory[];
}

/** Punches of one work day: those of shifts that started that day (night shifts included),
 *  plus voided or unattached punches of that calendar day. */
export async function getDayEvents(userId: string, day: string, dayStartIso: string, dayEndIso: string): Promise<AttendanceEvent[]> {
  const shifts = check(await db.from("shifts").select("id").eq("user_id", userId).eq("work_date", day)) as { id: string }[];
  const [a, b] = await Promise.all([
    shifts.length ? db.from("attendance_events").select("*").in("shift_id", shifts.map(s => s.id)) : Promise.resolve({ data: [], error: null }),
    db.from("attendance_events").select("*").eq("user_id", userId).is("shift_id", null).gte("occurred_at", dayStartIso).lt("occurred_at", dayEndIso),
  ]);
  const all = [...(check(a) as AttendanceEvent[]), ...(check(b) as AttendanceEvent[])];
  return all.sort((x, y) => x.occurred_at.localeCompare(y.occurred_at));
}
