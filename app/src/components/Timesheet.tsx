import { useEffect, useState } from "react";
import type { AttendanceEvent, DayData, EventType, Summary } from "../lib/types";
import { fmtDay, fmtMinutes, fmtTime, localToIso, addDays } from "../lib/format";
import { EVENT_LABEL, STATUS, flagLabel } from "../lib/labels";
import { getDayEvents, signedPhotos } from "../lib/api";
import { db } from "../lib/supabase";
import { Flags, Modal, StatusBadge, Stat, useAction, Loading } from "./ui";

/** The same table everywhere a month of days is shown (employee, manager, HR). */
export function DayTable({ days, onOpen }: { days: DayData[]; onOpen?: (d: DayData) => void }) {
  return <div className="table-wrap"><table className="table">
    <thead><tr><th>Jour</th><th>Statut</th><th>Prévu</th><th>Arrivée</th><th>Départ</th><th className="num">Travaillé</th><th className="num">Pause</th><th className="num">Écart</th><th>Signalements</th></tr></thead>
    <tbody>{days.map(d => {
      const diff = d.worked_min - d.scheduled_min + (d.leave_min || 0);
      return <tr key={d.day} className={onOpen ? "clickable" : ""} onClick={() => onOpen?.(d)} tabIndex={onOpen ? 0 : undefined}
        onKeyDown={e => { if (e.key === "Enter") onOpen?.(d); }}>
        <td>{fmtDay(d.day)}</td>
        <td><StatusBadge status={d.status} />{d.holiday_name && <small className="block muted">{d.holiday_name}</small>}</td>
        <td>{d.planned_start ? `${fmtTime(d.planned_start)}–${fmtTime(d.planned_end)}` : "–"}</td>
        <td>{fmtTime(d.first_in)}{d.late_min > 0 && <small className="block bad">+{d.late_min} min</small>}</td>
        <td>{fmtTime(d.last_out)}{d.early_leave_min > 0 && <small className="block bad">-{d.early_leave_min} min</small>}</td>
        <td className="num">{fmtMinutes(d.worked_min, { zero: "–" })}{d.unconfirmed_min > 0 && <small className="block warn">{fmtMinutes(d.unconfirmed_min)} non confirmées</small>}</td>
        <td className="num">{fmtMinutes(d.break_min, { zero: "–" })}</td>
        <td className="num">{(d.scheduled_min || d.worked_min) && d.status !== "planned" && d.status !== "in_progress" ? fmtMinutes(diff, { sign: true, zero: "0" }) : "–"}</td>
        <td><Flags flags={d.flags} />{d.locked && <span className="badge muted small">Clôturé</span>}</td>
      </tr>;
    })}</tbody>
  </table></div>;
}

export function SummaryStats({ s }: { s: Summary | undefined }) {
  if (!s) return null;
  return <div className="stats">
    <Stat label="Heures travaillées" value={fmtMinutes(s.worked_min)} hint={`sur ${fmtMinutes(s.scheduled_min)} prévues`} />
    <Stat label="Heures supplémentaires" value={fmtMinutes(s.weekly_overtime_min)} hint="semaines complètes" />
    <Stat label="Retards" value={s.late_count} hint={fmtMinutes(s.late_min)} tone={s.late_count ? "warn" : ""} />
    <Stat label="Départs anticipés" value={s.early_leave_count} hint={fmtMinutes(s.early_leave_min)} />
    <Stat label="Pointages manquants" value={s.days_missing_punch} tone={s.days_missing_punch ? "warn" : ""} />
    <Stat label="Jours sans pointage" value={s.days_no_record} tone={s.days_no_record ? "warn" : ""} hint={s.days_absent_unjustified ? `${s.days_absent_unjustified} injustifié(s)` : undefined} />
    <Stat label="Absences autorisées" value={s.days_leave} />
    <Stat label="Heures de nuit" value={fmtMinutes(s.night_min)} />
  </div>;
}

/** Day detail: punches with photos, totals, and the actions allowed to the viewer. */
export function DayDetail({ day, tz, self, canDecide, onClose, onChanged }: {
  day: DayData | null; tz: string; self: boolean; canDecide: boolean; onClose: () => void; onChanged: () => void;
}) {
  const [events, setEvents] = useState<AttendanceEvent[] | null>(null);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [form, setForm] = useState<null | { kind: "add" | "retime" | "void"; target?: AttendanceEvent }>(null);
  useEffect(() => {
    if (!day) return;
    setEvents(null); setForm(null);
    getDayEvents(day.user_id, day.day, localToIso(day.day, "00:00", tz), localToIso(addDays(day.day, 1), "00:00", tz))
      .then(async evs => { setEvents(evs); setPhotos(await signedPhotos(evs.map(e => e.photo_path))); })
      .catch(() => setEvents([]));
  }, [day, tz]);
  if (!day) return null;
  return <Modal title={fmtDay(day.day, "long")} open={!!day} onClose={onClose}>
    <p><StatusBadge status={day.status} /> <Flags flags={day.flags} /></p>
    <div className="stats compact">
      <Stat label="Travaillé" value={fmtMinutes(day.worked_min)} />
      <Stat label="Prévu" value={fmtMinutes(day.scheduled_min)} />
      <Stat label="Pause" value={fmtMinutes(day.break_min)} />
      {day.travel_min > 0 && <Stat label="Déplacement" value={fmtMinutes(day.travel_min)} />}
      {day.night_min > 0 && <Stat label="Nuit" value={fmtMinutes(day.night_min)} />}
    </div>
    <h3>Pointages</h3>
    {!events ? <Loading /> : events.length === 0 ? <p className="muted">Aucun pointage ce jour.</p> :
      <ul className="events">{events.map(e => <li key={e.id} className={e.voided_at ? "voided" : ""}>
        <div><strong>{fmtTime(e.occurred_at, tz)}</strong> {EVENT_LABEL[e.event_type]} {e.workplace && <span className="muted">· {e.workplace}</span>}
          {e.source !== "app" && <span className="badge muted small">{e.source === "correction" ? "Correction" : e.source === "offline" ? "Hors ligne" : e.source === "legacy" ? "Ancienne version" : e.source}</span>}
          {e.voided_at && <span className="badge bad small">Annulé</span>}</div>
        {e.flags.length > 0 && <div>{e.flags.map(f => <span key={f} className="badge warn small">{flagLabel(f)}</span>)}</div>}
        {e.latitude != null && <div className="muted small">Position ±{Math.round(e.location_accuracy ?? 0)} m{e.distance_m != null ? ` · ${Math.round(e.distance_m)} m du site` : ""}</div>}
        {e.note && <div className="muted small">{e.note}</div>}
        {e.photo_path && (photos[e.photo_path] ? <img src={photos[e.photo_path]} alt={`Photo ${EVENT_LABEL[e.event_type]}`} loading="lazy" /> : <span className="muted small">Photo indisponible</span>)}
        {!e.voided_at && !day.locked && (self || canDecide) && e.event_type !== "HOURLY" && <div className="actions small">
          <button className="link" onClick={() => setForm({ kind: "retime", target: e })}>Corriger l'heure</button>
          <button className="link" onClick={() => setForm({ kind: "void", target: e })}>Annuler ce pointage</button>
        </div>}
      </li>)}</ul>}
    {!day.locked && (self || canDecide) && !form && <div className="actions"><button className="secondary" onClick={() => setForm({ kind: "add" })}>Ajouter un pointage oublié</button></div>}
    {form && <CorrectionForm day={day} tz={tz} kind={form.kind} target={form.target} onDone={() => { setForm(null); onChanged(); }} onCancel={() => setForm(null)} />}
    {canDecide && !self && !day.locked && ["no_record", "absent_unjustified", "absent_justified", "not_expected"].includes(day.status) &&
      <ClassifyDay day={day} onDone={onChanged} />}
    {day.locked && <p className="notice">Période clôturée : les chiffres sont figés.</p>}
  </Modal>;
}

function CorrectionForm({ day, tz, kind, target, onDone, onCancel }: {
  day: DayData; tz: string; kind: "add" | "retime" | "void"; target?: AttendanceEvent; onDone: () => void; onCancel: () => void;
}) {
  const { busy, run } = useAction();
  const [type, setType] = useState<EventType>("EXIT");
  const [time, setTime] = useState(target ? fmtTime(target.occurred_at, tz) : "");
  const [nextDay, setNextDay] = useState(false);
  const [reason, setReason] = useState("");
  const submit = () => run(async () => {
    const d = nextDay ? addDays(day.day, 1) : day.day;
    const { error } = await db.from("correction_requests").insert({
      user_id: day.user_id, kind, reason,
      target_event_id: target?.id ?? null,
      event_type: kind === "add" ? type : null,
      proposed_time: kind === "void" ? null : localToIso(d, time, tz),
    });
    if (error) throw error;
    onDone();
  }, "Demande de correction envoyée.");
  return <form className="subcard" onSubmit={e => { e.preventDefault(); submit(); }}>
    <h3>{kind === "add" ? "Ajouter un pointage" : kind === "retime" ? `Corriger : ${EVENT_LABEL[target!.event_type]}` : `Annuler : ${EVENT_LABEL[target!.event_type]} de ${fmtTime(target!.occurred_at, tz)}`}</h3>
    {kind === "add" && <><label htmlFor="ctype">Type</label>
      <select id="ctype" value={type} onChange={e => setType(e.target.value as EventType)}>
        {(["ENTRY", "EXIT", "BREAK_START", "BREAK_END"] as EventType[]).map(t => <option key={t} value={t}>{EVENT_LABEL[t]}</option>)}
      </select></>}
    {kind !== "void" && <div className="row">
      <div><label htmlFor="ctime">Heure réelle</label><input id="ctime" type="time" required value={time} onChange={e => setTime(e.target.value)} /></div>
      <label className="check"><input type="checkbox" checked={nextDay} onChange={e => setNextDay(e.target.checked)} /> le lendemain (poste de nuit)</label>
    </div>}
    <label htmlFor="creason">Motif (obligatoire)</label>
    <textarea id="creason" required minLength={3} value={reason} onChange={e => setReason(e.target.value)} />
    <p className="muted small">La demande est validée par un responsable. Le pointage d'origine reste conservé dans l'historique.</p>
    <div className="actions"><button type="submit" disabled={busy}>Envoyer la demande</button><button type="button" className="secondary" onClick={onCancel}>Annuler</button></div>
  </form>;
}

function ClassifyDay({ day, onDone }: { day: DayData; onDone: () => void }) {
  const { busy, run } = useAction();
  const set = (status: string | null) => run(async () => {
    const { error } = await db.rpc("classify_day", { p_user: day.user_id, p_day: day.day, p_status: status, p_note: null, p_expected_version: day.decision_version });
    if (error) throw error; onDone();
  }, "Journée mise à jour.");
  return <div className="subcard"><h3>Qualifier cette journée</h3>
    <p className="muted small">Un jour prévu sans pointage reste « {STATUS.no_record.label} » tant que personne ne l'a qualifié.</p>
    <div className="actions">
      <button disabled={busy} className="danger" onClick={() => set("absent_unjustified")}>Absence injustifiée</button>
      <button disabled={busy} className="secondary" onClick={() => set("absent_justified")}>Absence justifiée</button>
      <button disabled={busy} className="secondary" onClick={() => set("not_expected")}>Non attendu ce jour</button>
      {day.decision && <button disabled={busy} className="link" onClick={() => set(null)}>Retirer la qualification</button>}
    </div></div>;
}
