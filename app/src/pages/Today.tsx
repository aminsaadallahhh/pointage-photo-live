import { Link } from "react-router-dom";
import { db } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { directory, getTimesheet } from "../lib/api";
import { fmtMinutes, fmtTime, localToIso, addDays, personName, todayIn, fmtDateTime } from "../lib/format";
import { EVENT_LABEL } from "../lib/labels";
import type { Alert, AttendanceEvent } from "../lib/types";
import { Async, Empty, Flags, Stat, StatusBadge, useAction, useLoad } from "../components/ui";

export default function Today() {
  const { profile } = useAuth();
  const tz = profile!.time_zone;
  const day = todayIn(tz);
  const state = useLoad(async () => {
    const [days, people, alerts, flagged] = await Promise.all([
      getTimesheet(day, day),
      directory(),
      db.from("alerts").select("*").is("resolved_at", null).order("created_at", { ascending: false }).limit(50),
      db.from("attendance_events").select("*").gte("occurred_at", localToIso(day, "00:00", tz)).lt("occurred_at", localToIso(addDays(day, 1), "00:00", tz))
        .neq("flags", "{}").is("voided_at", null).order("occurred_at", { ascending: false }).limit(50),
    ]);
    if (alerts.error) throw alerts.error; if (flagged.error) throw flagged.error;
    const others = days.filter(d => d.user_id !== profile!.id);
    return { days: others, people: Object.fromEntries(people.map(p => [p.id, p])), alerts: alerts.data as Alert[], flagged: flagged.data as AttendanceEvent[] };
  }, [day]);
  const { busy, run } = useAction();
  const resolve = (a: Alert) => run(async () => { const { error } = await db.rpc("resolve_alert", { p_id: a.id }); if (error) throw error; await state.reload(); }, "Alerte traitée.");

  return <>
    <div className="pagehead"><h1>Aujourd'hui</h1><button className="secondary" onClick={state.reload}>Actualiser</button></div>
    <Async state={state}>{d => {
      const count = (f: (s: string) => boolean) => d.days.filter(x => f(x.status)).length;
      const expected = d.days.filter(x => x.scheduled_min > 0).length;
      const notArrived = d.days.filter(x => x.scheduled_min > 0 && !x.first_in && x.planned_start && new Date(x.planned_start).getTime() < Date.now() && !["leave", "holiday"].includes(x.status));
      return <>
        <div className="stats">
          <Stat label="Présents" value={count(s => s === "in_progress")} hint={`${expected} attendu(s)`} />
          <Stat label="Pas encore arrivés" value={notArrived.length} tone={notArrived.length ? "warn" : ""} hint="heure prévue dépassée" />
          <Stat label="En retard" value={d.days.filter(x => x.late_min > 0).length} />
          <Stat label="Absences autorisées" value={count(s => s === "leave")} />
          <Stat label="Alertes ouvertes" value={d.alerts.length} tone={d.alerts.length ? "bad" : ""} />
        </div>

        {d.alerts.length > 0 && <section className="card"><h2>Alertes</h2><ul className="list">{d.alerts.map(a =>
          <li key={a.id}><Link to={`/employes/${a.user_id}`}>{personName(d.people[a.user_id])}</Link> · {a.message} <small className="muted">{fmtDateTime(a.created_at, tz)}</small>
            <button className="link" disabled={busy} onClick={() => resolve(a)}>Marquer comme traitée</button></li>)}</ul></section>}

        <section className="card"><h2>Équipe</h2>
          {d.days.length === 0 ? <Empty>Personne dans votre périmètre.</Empty> :
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Employé</th><th>Statut</th><th>Prévu</th><th>Arrivée</th><th>Lieu</th><th className="num">Travaillé</th><th>Signalements</th></tr></thead>
              <tbody>{d.days.sort((a, b) => personName(d.people[a.user_id]).localeCompare(personName(d.people[b.user_id]))).map(x => <tr key={x.user_id}>
                <td><Link to={`/employes/${x.user_id}`}>{personName(d.people[x.user_id])}</Link></td>
                <td><StatusBadge status={x.status} /></td>
                <td>{x.planned_start ? `${fmtTime(x.planned_start, tz)}–${fmtTime(x.planned_end, tz)}` : "–"}</td>
                <td>{fmtTime(x.first_in, tz)}{x.late_min > 0 && <small className="block bad">+{x.late_min} min</small>}</td>
                <td>{x.sites.join(", ") || "–"}</td>
                <td className="num">{fmtMinutes(x.worked_min, { zero: "–" })}</td>
                <td><Flags flags={x.flags} /></td>
              </tr>)}</tbody></table></div>}
        </section>

        <section className="card"><h2>Pointages signalés aujourd'hui</h2>
          {d.flagged.length === 0 ? <Empty>Aucun pointage signalé.</Empty> :
            <ul className="list">{d.flagged.map(e => <li key={e.id}>
              <strong>{fmtTime(e.occurred_at, tz)}</strong> <Link to={`/employes/${e.user_id}`}>{personName(d.people[e.user_id])}</Link> · {EVENT_LABEL[e.event_type]} {e.workplace && `· ${e.workplace}`} <Flags flags={e.flags} />
              {e.distance_m != null && <small className="muted"> · {Math.round(e.distance_m)} m du site</small>}
            </li>)}</ul>}
          <p className="muted small">Un signalement n'est pas une preuve de fraude : la position GPS peut être imprécise. Vérifiez avant toute décision.</p>
        </section>
      </>;
    }}</Async>
  </>;
}
