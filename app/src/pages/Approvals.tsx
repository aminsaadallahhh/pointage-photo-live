import { useState } from "react";
import { Link } from "react-router-dom";
import { db } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { directory } from "../lib/api";
import { fmtDateTime, fmtDay, personName } from "../lib/format";
import { CORRECTION_KIND, EVENT_LABEL } from "../lib/labels";
import type { AttendanceEvent, CorrectionRequest, LeaveRequest, LeaveType } from "../lib/types";
import { Async, Empty, useAction, useLoad } from "../components/ui";

export default function Approvals() {
  const { profile } = useAuth();
  const tz = profile!.time_zone;
  const state = useLoad(async () => {
    const [c, l, t, people] = await Promise.all([
      db.from("correction_requests").select("*").eq("status", "pending").neq("user_id", profile!.id).order("created_at"),
      db.from("leave_requests").select("*").eq("status", "pending").neq("user_id", profile!.id).order("start_date"),
      db.from("leave_types").select("*"),
      directory(),
    ]);
    for (const r of [c, l, t]) if (r.error) throw r.error;
    const targets = (c.data as CorrectionRequest[]).map(x => x.target_event_id).filter(Boolean) as string[];
    const ev = targets.length ? await db.from("attendance_events").select("*").in("id", targets) : { data: [] };
    return { corrections: c.data as CorrectionRequest[], leaves: l.data as LeaveRequest[], types: t.data as LeaveType[],
      people: Object.fromEntries(people.map(p => [p.id, p])), events: Object.fromEntries(((ev.data ?? []) as AttendanceEvent[]).map(e => [e.id, e])) };
  }, []);
  const { busy, run } = useAction();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const decide = (fn: "decide_correction" | "decide_leave", r: { id: string; version: number }, approve: boolean) => run(async () => {
    try {
      const { error } = await db.rpc(fn, { p_id: r.id, p_approve: approve, p_expected_version: r.version, p_note: notes[r.id] || null });
      if (error) throw error;
    } finally { await state.reload(); }
  }, approve ? "Demande validée." : "Demande refusée.");

  return <>
    <h1>Validations</h1>
    <Async state={state}>{d => <>
      <section className="card"><h2>Corrections de pointage ({d.corrections.length})</h2>
        {d.corrections.length === 0 ? <Empty>Rien à valider.</Empty> : <ul className="list">{d.corrections.map(r => {
          const t = r.target_event_id ? d.events[r.target_event_id] : null;
          return <li key={r.id}>
            <div><Link to={`/employes/${r.user_id}`}><strong>{personName(d.people[r.user_id])}</strong></Link> · {CORRECTION_KIND[r.kind]}
              {r.kind === "add" && <> : {EVENT_LABEL[r.event_type!]} à {fmtDateTime(r.proposed_time, tz)}</>}
              {r.kind === "retime" && t && <> : {EVENT_LABEL[t.event_type]} {fmtDateTime(t.occurred_at, tz)} → {fmtDateTime(r.proposed_time, tz)}</>}
              {r.kind === "void" && t && <> : {EVENT_LABEL[t.event_type]} du {fmtDateTime(t.occurred_at, tz)}</>}</div>
            <div className="muted small">Motif : {r.reason} · demandé le {fmtDateTime(r.created_at, tz)}{r.requested_by !== r.user_id ? ` par ${personName(d.people[r.requested_by!])}` : ""}</div>
            <div className="row decide"><input aria-label="Commentaire" placeholder="Commentaire (facultatif)" value={notes[r.id] ?? ""} onChange={e => setNotes({ ...notes, [r.id]: e.target.value })} />
              <button disabled={busy} onClick={() => decide("decide_correction", r, true)}>Valider</button>
              <button disabled={busy} className="secondary" onClick={() => decide("decide_correction", r, false)}>Refuser</button></div>
          </li>;
        })}</ul>}
      </section>
      <section className="card"><h2>Absences ({d.leaves.length})</h2>
        {d.leaves.length === 0 ? <Empty>Rien à valider.</Empty> : <ul className="list">{d.leaves.map(r => <li key={r.id}>
          <div><Link to={`/employes/${r.user_id}`}><strong>{personName(d.people[r.user_id])}</strong></Link> · {d.types.find(t => t.code === r.leave_type)?.name} · du {fmtDay(r.start_date)} au {fmtDay(r.end_date)}{r.half_day ? (r.half_day === "am" ? " (matin)" : " (après-midi)") : ""}</div>
          {r.reason && <div className="muted small">{r.reason}</div>}
          <div className="row decide"><input aria-label="Commentaire" placeholder="Commentaire (facultatif)" value={notes[r.id] ?? ""} onChange={e => setNotes({ ...notes, [r.id]: e.target.value })} />
            <button disabled={busy} onClick={() => decide("decide_leave", r, true)}>Valider</button>
            <button disabled={busy} className="secondary" onClick={() => decide("decide_leave", r, false)}>Refuser</button></div>
        </li>)}</ul>}
      </section>
      <p className="muted small">Vous ne voyez que les demandes de votre périmètre. Si une demande a été traitée entre-temps par quelqu'un d'autre, votre décision est refusée et la liste est rechargée.</p>
    </>}</Async>
  </>;
}
