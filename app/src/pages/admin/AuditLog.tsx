import { useState } from "react";
import { db } from "../../lib/supabase";
import { directory } from "../../lib/api";
import { fmtDateTime, personName } from "../../lib/format";
import { Async, Empty, useLoad } from "../../components/ui";

const TABLES: Record<string, string> = {
  attendance_events: "Pointages", correction_requests: "Corrections", leave_requests: "Absences", day_decisions: "Qualification des jours",
  profiles: "Fiches", user_roles: "Rôles", sites: "Sites", site_assignments: "Affectations", schedule_versions: "Plannings",
  policy_versions: "Règles", holidays: "Jours fériés", period_locks: "Clôtures",
};
const ACTION: Record<string, string> = { INSERT: "Création", UPDATE: "Modification", DELETE: "Suppression" };
const PAGE = 50;
type Row = { id: number; at: string; actor: string | null; table_name: string; row_id: string | null; action: string; old_data: Record<string, unknown> | null; new_data: Record<string, unknown> | null };

function changes(r: Row): string {
  if (r.action !== "UPDATE" || !r.old_data || !r.new_data) return "";
  return Object.keys(r.new_data).filter(k => !["updated_at", "version"].includes(k) && JSON.stringify(r.new_data![k]) !== JSON.stringify(r.old_data![k]))
    .map(k => `${k} : ${JSON.stringify(r.old_data![k])} → ${JSON.stringify(r.new_data![k])}`).join(" · ");
}

export default function AuditLog() {
  const [table, setTable] = useState("");
  const [page, setPage] = useState(0);
  const state = useLoad(async () => {
    let q = db.from("audit_log").select("*", { count: "exact" }).order("id", { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
    if (table) q = q.eq("table_name", table);
    const [r, people] = await Promise.all([q, directory()]);
    if (r.error) throw r.error;
    return { rows: r.data as Row[], count: r.count ?? 0, people: Object.fromEntries(people.map(p => [p.id, p])) };
  }, [table, page]);
  return <>
    <h1>Journal des modifications</h1>
    <select aria-label="Filtrer" value={table} onChange={e => { setTable(e.target.value); setPage(0); }}><option value="">Tout</option>{Object.entries(TABLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
    <Async state={state}>{d => <section className="card">{d.rows.length === 0 ? <Empty>Aucune entrée.</Empty> : <>
      <div className="table-wrap"><table className="table"><thead><tr><th>Date</th><th>Par</th><th>Élément</th><th>Action</th><th>Détail</th></tr></thead>
        <tbody>{d.rows.map(r => <tr key={r.id}><td>{fmtDateTime(r.at)}</td><td>{r.actor ? personName(d.people[r.actor]) : "Système"}</td>
          <td>{TABLES[r.table_name] ?? r.table_name}</td><td>{ACTION[r.action]}</td><td className="small">{changes(r) || (r.new_data?.reason as string) || (r.new_data?.note as string) || ""}</td></tr>)}</tbody></table></div>
      <div className="actions"><button className="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Précédent</button>
        <span className="muted">{page * PAGE + 1}–{Math.min(d.count, (page + 1) * PAGE)} sur {d.count}</span>
        <button className="secondary" disabled={(page + 1) * PAGE >= d.count} onClick={() => setPage(page + 1)}>Suivant</button></div>
    </>}</section>}</Async>
  </>;
}
