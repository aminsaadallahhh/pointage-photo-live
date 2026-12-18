export type Role = "super_admin" | "admin" | "hr_manager" | "site_manager" | "team_leader" | "employee";
export type EventType = "ENTRY" | "EXIT" | "HOURLY" | "BREAK_START" | "BREAK_END" | "TRAVEL_START" | "SITE_CHANGE";
export type ShiftState = "working" | "on_break" | "travelling" | "closed" | "abandoned";
export type DayStatus =
  | "worked" | "worked_holiday" | "worked_rest_day" | "in_progress" | "missing_punch" | "leave" | "holiday"
  | "absent_unjustified" | "absent_justified" | "not_expected" | "no_record" | "planned" | "rest_day";

export interface Profile {
  id: string; email: string | null; full_name: string | null; role: string; employee_number: string | null;
  department_id: string | null; team_id: string | null; time_zone: string; active: boolean; policy_id: string | null; version: number;
}
export interface UserRole { id: string; user_id: string; role: Role; site_id: string | null; team_id: string | null; department_id: string | null }
export interface Site {
  id: string; name: string; kind: "office" | "site" | "remote" | "other"; address: string | null;
  latitude: number | null; longitude: number | null; radius_m: number; time_zone: string;
  geofence_mode: "off" | "flag" | "enforce"; require_photo: boolean; hourly_check_min: number | null; active: boolean; version: number;
}
export interface Shift {
  id: string; user_id: string; work_date: string; started_at: string; ended_at: string | null; state: ShiftState;
  site_id: string | null; anomalies: string[];
}
export interface AttendanceEvent {
  id: string; user_id: string; event_type: EventType; occurred_at: string; created_at: string; photo_path: string | null;
  site_id: string | null; workplace: string | null; latitude: number | null; longitude: number | null; location_accuracy: number | null;
  source: string; geofence_status: string | null; distance_m: number | null; flags: string[]; voided_at: string | null;
  void_reason: string | null; note: string | null; shift_id: string | null;
}
export interface DayData {
  user_id: string; day: string; status: DayStatus;
  scheduled_min: number; worked_min: number; work_min: number; break_min: number; travel_min: number; night_min: number;
  unconfirmed_min: number; leave_min: number; leave_type: string | null; leave_half_day: string | null;
  holiday: boolean; holiday_name: string | null; late_min: number; early_leave_min: number; extra_min: number;
  daily_overtime_min: number; first_in: string | null; last_out: string | null; planned_start: string | null; planned_end: string | null;
  shift_count: number; open_shift: boolean; missed_checks: number; site_minutes: Record<string, number>; sites: string[];
  flags: string[]; decision: string | null; decision_version: number | null; locked: boolean;
}
export interface Summary {
  scheduled_min: number; worked_min: number; break_min: number; travel_min: number; night_min: number; leave_min: number;
  extra_min: number; daily_overtime_min: number; weekly_overtime_min: number; unconfirmed_min: number;
  late_count: number; late_min: number; early_leave_count: number; early_leave_min: number;
  days_worked: number; days_scheduled: number; days_no_record: number; days_absent_unjustified: number;
  days_absent_justified: number; days_leave: number; days_missing_punch: number; days_flagged: number; absence_rate: number | null;
}
export interface Directory {
  id: string; full_name: string | null; email: string | null; employee_number: string | null; active: boolean; time_zone: string;
  department_id: string | null; department_name: string | null; team_id: string | null; team_name: string | null;
  policy_id: string | null; roles: Role[];
}
export interface CorrectionRequest {
  id: string; user_id: string; kind: "add" | "void" | "retime"; target_event_id: string | null; event_type: EventType | null;
  proposed_time: string | null; site_id: string | null; reason: string; status: string; requested_by: string | null;
  decided_by: string | null; decided_at: string | null; decision_note: string | null; version: number; created_at: string;
}
export interface LeaveRequest {
  id: string; user_id: string; leave_type: string; start_date: string; end_date: string; half_day: "am" | "pm" | null;
  reason: string | null; status: string; decided_by: string | null; decided_at: string | null; decision_note: string | null;
  version: number; created_at: string;
}
export interface LeaveType { code: string; name: string; paid: boolean; counts_as_worked: boolean; active: boolean }
export interface Alert { id: string; user_id: string; kind: string; shift_id: string | null; message: string; created_at: string; resolved_at: string | null }
export interface Department { id: string; name: string; active: boolean }
export interface Team { id: string; name: string; department_id: string | null; active: boolean }
