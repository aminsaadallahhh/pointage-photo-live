import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { db } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { directory, getSummary, getTimesheet } from "../lib/api";
import { decimalHours, fmtMinutes, monthRange, personName, todayIn, fmtDay } from "../lib/format";
import { STATUS, flagLabel } from "../lib/labels";
import { downloadCsv } from "../lib/csv";
import type { DayData, Directory, Site, Summary } from "../lib/types";
import { Async, Empty, MonthNav, useLoad } from "../components/ui";

type Group = "employee" | "department" | "site";
const SUM_KEYS: (keyof Summary)[] = ["scheduled_min", "worked_min", "weekly_overtime_min", "late_count", "late_min", "early_leave_count",
  "days_missing_punch", "days_no_record", "days_absent_unjustified", "days_leave", "night_min", "travel_min"];

export default function Reports() {
  const { profile } = useAuth();
  const [month, setMonth] = useState(todayIn(profile!.time_zone).slice(0, 7));
  const [group, setGroup] = useState<Group>("employee");
  const [search, setSearch] = useState("");
  const { from, to } = monthRange(month);
  const state = useLoad(async () => {
    const [sum, people, days, sites] = await Promise.all([getSummary(from, to), directory(), getTimesheet(from, to),
      db.from("sites").select("*")]);
    return { sum, people: Object.fromEntries(people.map(p => [p.id, p])) as Record<string, Directory>, days, sites: (sites.data ?? []) as Site[] };
  }, [from, to]);

  return <>
    <div className="pagehead"><h1>Rapports</h1><MonthNav month={month} onChange={setMonth} /></div>
    <div className="toolbar">
      <div className="segmented" role="tablist" aria-label="Regrouper par">
        {(["employee", "department", "site"] as Group[]).map(g => <button key={g} role="tab" aria-selected={group === g} className={group === g ? "on" : ""} onClick={() => setGroup(g)}>
          {g === "employee" ? "Par employé" : g === "department" ? "Par service" : "Par site"}</button>)}
      </div>
      {group === "employee" && <input type="search" aria-label="Rechercher un employé" placeholder="Rechercher un employé" value={search} onChange={e => setSearch(e.target.value)} />}
    </div>
    <Async state={state}>{d => <ReportBody d={d} group={group} search={search} from={from} to={to} />}</Async>
    <p className="muted small">Tous les chiffres viennent du même calcul que les fiches individuelles. Heures supplémentaires : semaines complètes (lundi-dimanche) se terminant dans le mois.</p>
  </>;
}

function ReportBody({ d, group, search, from, to }: { d: { sum: { user_id: string; data: Summary }[]; people: Record<string, Directory>; days: DayData[]; sites: Site[] }; group: Group; search: string; from: string; to: string }) {
  const rows = useMemo(() => d.sum.filter(r => !search || personName(d.people[r.user_id]).toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => personName(d.people[a.user_id]).localeCompare(personName(d.people[b.user_id]))), [d, search]);
  const total = (list: Summary[]) => Object.fromEntries(SUM_KEYS.map(k => [k, list.reduce((s, x) => s + Number(x[k] ?? 0), 0)])) as unknown as Summary;

  function exportSummary() {
    downloadCsv(`rapport-${from}-${to}.csv`,
      ["Employé", "Matricule", "Service", "Heures prévues", "Heures travaillées", "Heures sup. (semaines)", "Retards (nb)", "Retards (h)", "Départs anticipés (nb)",
        "Pointages manquants (j)", "Sans pointage (j)", "Absences injustifiées (j)", "Absences autorisées (j)", "Heures de nuit", "Déplacements (h)"],
      rows.map(r => { const p = d.people[r.user_id]; const s = r.data; return [personName(p), p?.employee_number ?? "", p?.department_name ?? "",
        decimalHours(s.scheduled_min), decimalHours(s.worked_min), decimalHours(s.weekly_overtime_min), s.late_count, decimalHours(s.late_min),
        s.early_leave_count, s.days_missing_punch, s.days_no_record, s.days_absent_unjustified, s.days_leave, decimalHours(s.night_min), decimalHours(s.travel_min)]; }));
  }
  function exportDays() {
    downloadCsv(`detail-${from}-${to}.csv`,
      ["Employé", "Matricule", "Date", "Statut", "Prévu (h)", "Travaillé (h)", "Pause (h)", "Déplacement (h)", "Nuit (h)", "Retard (min)", "Départ anticipé (min)", "Absence", "Sites", "Signalements"],
      d.days.filter(x => rows.some(r => r.user_id === x.user_id)).map(x => { const p = d.people[x.user_id]; return [personName(p), p?.employee_number ?? "", x.day,
        STATUS[x.status]?.label ?? x.status, decimalHours(x.scheduled_min), decimalHours(x.worked_min), decimalHours(x.break_min), decimalHours(x.travel_min),
        decimalHours(x.night_min), x.late_min, x.early_leave_min, x.leave_type ?? "", x.sites.join(", "), x.flags.map(flagLabel).join(", ")]; }));
  }

  if (!rows.length) return <Empty>Aucune donnée sur cette période.</Empty>;
  if (group === "employee") {
    const t = total(rows.map(r => r.data));
    return <section className="card">
      <div className="actions"><button className="secondary" onClick={exportSummary}>Exporter le récapitulatif (CSV)</button><button className="secondary" onClick={exportDays}>Exporter le détail par jour (CSV)</button></div>
      <div className="table-wrap"><table className="table">
        <thead><tr><th>Employé</th><th>Service</th><th className="num">Prévu</th><th className="num">Travaillé</th><th className="num">H. sup.</th><th className="num">Retards</th><th className="num">Pointages manquants</th><th className="num">Sans pointage</th><th className="num">Absences autorisées</th></tr></thead>
        <tbody>{rows.map(r => { const s = r.data; const p = d.people[r.user_id]; return <tr key={r.user_id}>
          <td><Link to={`/employes/${r.user_id}?mois=${from.slice(0, 7)}`}>{personName(p)}</Link></td><td>{p?.department_name ?? "–"}</td>
          <td className="num">{fmtMinutes(s.scheduled_min)}</td><td className="num">{fmtMinutes(s.worked_min)}</td><td className="num">{fmtMinutes(s.weekly_overtime_min, { zero: "–" })}</td>
          <td className="num">{s.late_count || "–"}</td><td className={`num ${s.days_missing_punch ? "warn" : ""}`}>{s.days_missing_punch || "–"}</td>
          <td className={`num ${s.days_no_record ? "warn" : ""}`}>{s.days_no_record || "–"}</td><td className="num">{s.days_leave || "–"}</td></tr>; })}</tbody>
        <tfoot><tr><th>Total ({rows.length})</th><th /><th className="num">{fmtMinutes(t.scheduled_min)}</th><th className="num">{fmtMinutes(t.worked_min)}</th><th className="num">{fmtMinutes(t.weekly_overtime_min)}</th>
          <th className="num">{t.late_count}</th><th className="num">{t.days_missing_punch}</th><th className="num">{t.days_no_record}</th><th className="num">{t.days_leave}</th></tr></tfoot>
      </table></div></section>;
  }
  if (group === "department") {
    const byDept = new Map<string, Summary[]>();
    rows.forEach(r => { const k = d.people[r.user_id]?.department_name ?? "Sans service"; byDept.set(k, [...(byDept.get(k) ?? []), r.data]); });
    return <section className="card"><div className="table-wrap"><table className="table">
      <thead><tr><th>Service</th><th className="num">Employés</th><th className="num">Prévu</th><th className="num">Travaillé</th><th className="num">H. sup.</th><th className="num">Retards</th><th className="num">Taux d'absence</th></tr></thead>
      <tbody>{[...byDept.entries()].sort().map(([k, list]) => { const t = total(list);
        const sched = list.reduce((s, x) => s + x.days_scheduled + x.days_leave, 0), abs = list.reduce((s, x) => s + x.days_absent_unjustified + x.days_absent_justified + x.days_no_record, 0);
        return <tr key={k}><td>{k}</td><td className="num">{list.length}</td><td className="num">{fmtMinutes(t.scheduled_min)}</td><td className="num">{fmtMinutes(t.worked_min)}</td>
          <td className="num">{fmtMinutes(t.weekly_overtime_min, { zero: "–" })}</td><td className="num">{t.late_count}</td><td className="num">{sched ? `${(100 * abs / sched).toFixed(1)} %` : "–"}</td></tr>; })}</tbody>
    </table></div><p className="muted small">Taux d'absence = jours d'absence ou sans pointage / jours attendus (absences autorisées comprises).</p></section>;
  }
  const bySite = new Map<string, { min: number; people: Set<string> }>();
  d.days.filter(x => rows.some(r => r.user_id === x.user_id)).forEach(x => Object.entries(x.site_minutes ?? {}).forEach(([k, v]) => {
    const e = bySite.get(k) ?? { min: 0, people: new Set() }; e.min += Number(v); e.people.add(x.user_id); bySite.set(k, e); }));
  const siteName = (id: string) => id === "none" ? "Site non indiqué" : d.sites.find(s => s.id === id)?.name ?? "Site non visible";
  return <section className="card"><div className="table-wrap"><table className="table">
    <thead><tr><th>Site</th><th className="num">Personnes</th><th className="num">Heures de travail sur site</th></tr></thead>
    <tbody>{[...bySite.entries()].sort((a, b) => b[1].min - a[1].min).map(([k, v]) => <tr key={k}><td>{siteName(k)}</td><td className="num">{v.people.size}</td><td className="num">{fmtMinutes(v.min)}</td></tr>)}</tbody>
  </table></div><p className="muted small">Temps de travail effectif par site (hors pauses et déplacements), du {fmtDay(from)} au {fmtDay(to)}.</p></section>;
}
