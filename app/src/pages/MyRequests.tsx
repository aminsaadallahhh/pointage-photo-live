import { useState, type FormEvent } from "react";
import { db } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { fmtDateTime, fmtDay, todayIn } from "../lib/format";
import { CORRECTION_KIND, EVENT_LABEL, REQUEST_STATUS } from "../lib/labels";
import type { CorrectionRequest, LeaveRequest, LeaveType } from "../lib/types";
import { Async, Empty, useAction, useLoad } from "../components/ui";

export default function MyRequests() {
  const { profile } = useAuth();
  const uid = profile!.id, tz = profile!.time_zone;
  const state = useLoad(async () => {
    const [l, c, t] = await Promise.all([
      db.from("leave_requests").select("*").eq("user_id", uid).order("start_date", { ascending: false }).limit(50),
      db.from("correction_requests").select("*").eq("user_id", uid).order("created_at", { ascending: false }).limit(50),
      db.from("leave_types").select("*").eq("active", true).order("name"),
    ]);
    for (const r of [l, c, t]) if (r.error) throw r.error;
    return { leaves: l.data as LeaveRequest[], corrections: c.data as CorrectionRequest[], types: t.data as LeaveType[] };
  }, [uid]);
  const { busy, run } = useAction();
  const cancel = (r: LeaveRequest) => run(async () => {
    const { error } = await db.rpc("cancel_leave", { p_id: r.id, p_expected_version: r.version }); if (error) throw error; await state.reload();
  }, "Demande annulée.");

  return <>
    <h1>Mes demandes</h1>
    <Async state={state}>{d => <>
      <LeaveForm types={d.types} uid={uid} tz={tz} onDone={state.reload} />
      <section className="card"><h2>Absences</h2>
        {d.leaves.length === 0 ? <Empty>Aucune demande d'absence.</Empty> :
          <ul className="list">{d.leaves.map(r => <li key={r.id}>
            <strong>{d.types.find(t => t.code === r.leave_type)?.name ?? r.leave_type}</strong> · du {fmtDay(r.start_date)} au {fmtDay(r.end_date)}{r.half_day ? ` (${r.half_day === "am" ? "matin" : "après-midi"})` : ""}
            <span className={`badge ${r.status === "approved" ? "ok" : r.status === "rejected" ? "bad" : "muted"}`}>{REQUEST_STATUS[r.status]}</span>
            {r.decision_note && <div className="muted small">Réponse : {r.decision_note}</div>}
            {r.status === "pending" && <button className="link" disabled={busy} onClick={() => cancel(r)}>Annuler</button>}
          </li>)}</ul>}
      </section>
      <section className="card"><h2>Corrections de pointage</h2>
        <p className="muted small">Pour demander une correction, ouvrez le jour concerné dans « Mes heures ».</p>
        {d.corrections.length === 0 ? <Empty>Aucune demande de correction.</Empty> :
          <ul className="list">{d.corrections.map(r => <li key={r.id}>
            <strong>{CORRECTION_KIND[r.kind]}</strong>{r.event_type && ` · ${EVENT_LABEL[r.event_type]}`}{r.proposed_time && ` · ${fmtDateTime(r.proposed_time, tz)}`}
            <span className={`badge ${r.status === "approved" ? "ok" : r.status === "rejected" ? "bad" : "muted"}`}>{REQUEST_STATUS[r.status]}</span>
            <div className="muted small">{r.reason}{r.decision_note ? ` · Réponse : ${r.decision_note}` : ""}</div>
          </li>)}</ul>}
      </section>
    </>}</Async>
  </>;
}

function LeaveForm({ types, uid, tz, onDone }: { types: LeaveType[]; uid: string; tz: string; onDone: () => void }) {
  const { busy, run } = useAction();
  const today = todayIn(tz);
  const [f, setF] = useState({ leave_type: types[0]?.code ?? "", start_date: today, end_date: today, half_day: "", reason: "" });
  const submit = (e: FormEvent) => { e.preventDefault(); run(async () => {
    if (f.end_date < f.start_date) throw new Error("La date de fin est avant la date de début.");
    const { error } = await db.from("leave_requests").insert({ user_id: uid, leave_type: f.leave_type, start_date: f.start_date,
      end_date: f.end_date, half_day: f.half_day || null, reason: f.reason || null });
    if (error) throw error; onDone();
  }, "Demande d'absence envoyée."); };
  return <form className="card" onSubmit={submit}><h2>Demander une absence</h2>
    <div className="row">
      <div><label htmlFor="lt">Type</label><select id="lt" value={f.leave_type} onChange={e => setF({ ...f, leave_type: e.target.value })}>
        {types.map(t => <option key={t.code} value={t.code}>{t.name}</option>)}</select></div>
      <div><label htmlFor="ls">Du</label><input id="ls" type="date" required value={f.start_date} onChange={e => setF({ ...f, start_date: e.target.value, end_date: e.target.value > f.end_date ? e.target.value : f.end_date })} /></div>
      <div><label htmlFor="le">Au</label><input id="le" type="date" required min={f.start_date} value={f.end_date} onChange={e => setF({ ...f, end_date: e.target.value })} /></div>
      {f.start_date === f.end_date && <div><label htmlFor="lh">Durée</label><select id="lh" value={f.half_day} onChange={e => setF({ ...f, half_day: e.target.value })}>
        <option value="">Journée entière</option><option value="am">Matin</option><option value="pm">Après-midi</option></select></div>}
    </div>
    <label htmlFor="lr">Commentaire</label><input id="lr" value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} />
    <div className="actions"><button type="submit" disabled={busy}>Envoyer</button></div>
  </form>;
}
