import { useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { db } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { getSummary, getTimesheet } from "../lib/api";
import { fmtDay, monthRange, personName, todayIn } from "../lib/format";
import { ROLE_LABEL } from "../lib/labels";
import type { DayData, Directory } from "../lib/types";
import { Async, MonthNav, useLoad } from "../components/ui";
import { DayDetail, DayTable, SummaryStats } from "../components/Timesheet";
import { downloadCsv } from "../lib/csv";
import { decimalHours } from "../lib/format";
import { STATUS, flagLabel } from "../lib/labels";

export default function EmployeeDetail() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const { profile } = useAuth();
  const month = params.get("mois") ?? todayIn(profile!.time_zone).slice(0, 7);
  const { from, to } = monthRange(month);
  const [open, setOpen] = useState<DayData | null>(null);
  const state = useLoad(async () => {
    const [p, days, sum, sched, sites] = await Promise.all([
      db.from("employee_directory").select("*").eq("id", id!).maybeSingle(),
      getTimesheet(from, to, id), getSummary(from, to, id),
      db.from("schedule_versions").select("effective_from,note,template:schedule_templates(name)").eq("user_id", id!).order("effective_from", { ascending: false }),
      db.from("site_assignments").select("valid_from,valid_to,site:sites(name)").eq("user_id", id!).order("valid_from", { ascending: false }),
    ]);
    if (p.error) throw p.error;
    if (!p.data) throw new Error("Employé introuvable ou hors de votre périmètre.");
    return { p: p.data as Directory, days, sum: sum[0]?.data, sched: (sched.data ?? []) as unknown as { effective_from: string; template: { name: string } | null }[],
      sites: (sites.data ?? []) as unknown as { valid_from: string; valid_to: string | null; site: { name: string } }[] };
  }, [id, from, to]);
  const tz = state.data?.p.time_zone ?? profile!.time_zone;

  return <Async state={state}>{d => <>
    <div className="pagehead">
      <div><h1>{personName(d.p)}</h1><p className="muted">{[d.p.employee_number, d.p.department_name, d.p.team_name, d.p.roles.filter(r => r !== "employee").map(r => ROLE_LABEL[r]).join(", ")].filter(Boolean).join(" · ")}</p></div>
      <MonthNav month={month} onChange={m => setParams({ mois: m })} />
    </div>
    <SummaryStats s={d.sum} />
    <section className="card">
      <div className="actions"><button className="secondary" onClick={() => downloadCsv(`${personName(d.p)}-${month}.csv`,
        ["Date", "Statut", "Prévu (h)", "Travaillé (h)", "Pause (h)", "Retard (min)", "Départ anticipé (min)", "Signalements"],
        d.days.map(x => [x.day, STATUS[x.status]?.label, decimalHours(x.scheduled_min), decimalHours(x.worked_min), decimalHours(x.break_min), x.late_min, x.early_leave_min, x.flags.map(flagLabel).join(", ")]))}>Exporter (CSV)</button></div>
      <DayTable days={d.days} onOpen={setOpen} />
    </section>
    <div className="grid2">
      <section className="card"><h2>Plannings</h2>{d.sched.length ? <ul className="list">{d.sched.map(s => <li key={s.effective_from}>À partir du {fmtDay(s.effective_from)} : {s.template?.name ?? "planning personnalisé"}</li>)}</ul> : <p className="muted">Aucun planning : les jours ne sont pas « attendus ».</p>}</section>
      <section className="card"><h2>Lieux autorisés</h2>{d.sites.length ? <ul className="list">{d.sites.map((s, i) => <li key={i}>{s.site?.name} · depuis le {fmtDay(s.valid_from)}{s.valid_to ? ` jusqu'au ${fmtDay(s.valid_to)}` : ""}</li>)}</ul> : <p className="muted">Aucun lieu affecté.</p>}</section>
    </div>
    <DayDetail day={open} tz={tz} self={id === profile!.id} canDecide onClose={() => setOpen(null)} onChanged={() => { setOpen(null); state.reload(); }} />
  </>}</Async>;
}
