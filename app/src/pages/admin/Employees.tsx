import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { db } from "../../lib/supabase";
import { useAuth } from "../../lib/auth";
import { directory } from "../../lib/api";
import { fmtDay, personName, todayIn } from "../../lib/format";
import { ROLE_LABEL } from "../../lib/labels";
import type { Department, Directory, Role, Site, Team, UserRole } from "../../lib/types";
import { Async, Empty, Modal, useAction, useLoad } from "../../components/ui";

interface Ref { departments: Department[]; teams: Team[]; sites: Site[]; templates: { id: string; name: string; pattern: unknown }[]; policies: { id: string; name: string }[] }

export default function Employees() {
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<Directory | null>(null);
  const [creating, setCreating] = useState(false);
  const state = useLoad(async () => {
    const [people, dep, teams, sites, tpl, pol] = await Promise.all([directory(), db.from("departments").select("*").order("name"),
      db.from("teams").select("*").order("name"), db.from("sites").select("*").order("name"), db.from("schedule_templates").select("*").order("name"),
      db.from("policies").select("id,name").order("name")]);
    return { people, ref: { departments: dep.data ?? [], teams: teams.data ?? [], sites: sites.data ?? [], templates: tpl.data ?? [], policies: pol.data ?? [] } as Ref };
  }, []);
  return <>
    <div className="pagehead"><h1>Employés</h1><button onClick={() => setCreating(true)}>Ajouter un employé</button></div>
    <input type="search" aria-label="Rechercher" placeholder="Rechercher par nom, e-mail ou matricule" value={search} onChange={e => setSearch(e.target.value)} />
    <Async state={state}>{d => {
      const list = d.people.filter(p => !search || [p.full_name, p.email, p.employee_number].some(v => v?.toLowerCase().includes(search.toLowerCase())));
      return <section className="card">{list.length === 0 ? <Empty>Aucun employé.</Empty> :
        <div className="table-wrap"><table className="table"><thead><tr><th>Nom</th><th>Matricule</th><th>Service / équipe</th><th>Rôles</th><th>État</th><th /></tr></thead>
          <tbody>{list.map(p => <tr key={p.id}>
            <td><Link to={`/employes/${p.id}`}>{personName(p)}</Link><small className="block muted">{p.email}</small></td>
            <td>{p.employee_number ?? "–"}</td><td>{[p.department_name, p.team_name].filter(Boolean).join(" / ") || "–"}</td>
            <td>{p.roles.filter(r => r !== "employee").map(r => ROLE_LABEL[r]).join(", ") || "Employé"}</td>
            <td>{p.active ? <span className="badge ok">Actif</span> : <span className="badge muted">Désactivé</span>}</td>
            <td><button className="link" onClick={() => setEdit(p)}>Modifier</button></td></tr>)}</tbody></table></div>}</section>;
    }}</Async>
    {state.data && <EditEmployee person={edit} refs={state.data.ref} onClose={() => { setEdit(null); state.reload(); }} />}
    <CreateEmployee open={creating} onClose={() => { setCreating(false); state.reload(); }} />
  </>;
}

function CreateEmployee({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { busy, run } = useAction();
  const [f, setF] = useState({ email: "", full_name: "" });
  const [created, setCreated] = useState<string | null>(null);
  const submit = (e: FormEvent) => { e.preventDefault(); run(async () => {
    const { data, error } = await db.functions.invoke("admin-users", { body: { action: "invite", email: f.email.trim(), full_name: f.full_name.trim() } });
    if (error) throw new Error((await (error as { context?: Response }).context?.json?.().catch(() => null))?.error ?? error.message);
    setCreated(data?.message ?? "Compte créé.");
  }, "Employé ajouté."); };
  return <Modal title="Ajouter un employé" open={open} onClose={() => { setCreated(null); setF({ email: "", full_name: "" }); onClose(); }}>
    {created ? <><p>{created}</p><p className="muted small">Complétez ensuite sa fiche : service, planning et lieux autorisés.</p></> :
      <form onSubmit={submit}>
        <label htmlFor="ne">E-mail</label><input id="ne" type="email" required value={f.email} onChange={e => setF({ ...f, email: e.target.value })} />
        <label htmlFor="nn">Nom complet</label><input id="nn" required value={f.full_name} onChange={e => setF({ ...f, full_name: e.target.value })} />
        <p className="muted small">L'employé reçoit un e-mail pour choisir son mot de passe. Il a le rôle « Employé » par défaut.</p>
        <div className="actions"><button type="submit" disabled={busy}>Créer le compte</button></div>
      </form>}
  </Modal>;
}

function EditEmployee({ person, refs, onClose }: { person: Directory | null; refs: Ref; onClose: () => void }) {
  const auth = useAuth();
  const { busy, run } = useAction();
  const today = todayIn(auth.profile!.time_zone);
  const details = useLoad(async () => {
    if (!person) return null;
    const [p, roles, assign, sched] = await Promise.all([
      db.from("profiles").select("*").eq("id", person.id).single(),
      db.from("user_roles").select("*").eq("user_id", person.id),
      db.from("site_assignments").select("*").eq("user_id", person.id).order("valid_from", { ascending: false }),
      db.from("schedule_versions").select("*").eq("user_id", person.id).order("effective_from", { ascending: false }),
    ]);
    if (p.error) throw p.error;
    return { p: p.data, roles: (roles.data ?? []) as UserRole[], assign: assign.data ?? [], sched: sched.data ?? [] };
  }, [person?.id]);
  const [newRole, setNewRole] = useState<{ role: Role; scope: string }>({ role: "team_leader", scope: "" });
  const [newSite, setNewSite] = useState({ site_id: "", valid_from: today });
  const [newSched, setNewSched] = useState({ template_id: "", effective_from: today });
  if (!person) return null;
  const self = person.id === auth.profile!.id;

  return <Modal title={personName(person)} open={!!person} onClose={onClose}>
    <Async state={details}>{d => d && <>
      <form className="subcard" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); run(async () => {
        const v = (k: string) => (fd.get(k) as string) || null;
        const { data, error } = await db.from("profiles").update({ full_name: v("full_name"), employee_number: v("employee_number"), department_id: v("department_id"),
          team_id: v("team_id"), time_zone: v("time_zone") ?? "Europe/Paris", policy_id: v("policy_id"), active: fd.get("active") === "on" })
          .eq("id", person.id).eq("version", d.p.version).select("id");
        if (error) throw error;
        if (!data?.length) { details.reload(); throw new Error("La fiche a été modifiée par quelqu'un d'autre entre-temps. Elle a été rechargée : vérifiez puis enregistrez à nouveau."); }
        details.reload();
      }, "Fiche enregistrée."); }}>
        <h3>Fiche</h3>
        <div className="row">
          <div><label htmlFor="fn">Nom</label><input id="fn" name="full_name" defaultValue={d.p.full_name ?? ""} /></div>
          <div><label htmlFor="en">Matricule</label><input id="en" name="employee_number" defaultValue={d.p.employee_number ?? ""} /></div>
        </div>
        <div className="row">
          <div><label htmlFor="dp">Service</label><select id="dp" name="department_id" defaultValue={d.p.department_id ?? ""}><option value="">—</option>{refs.departments.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
          <div><label htmlFor="tm">Équipe</label><select id="tm" name="team_id" defaultValue={d.p.team_id ?? ""}><option value="">—</option>{refs.teams.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        </div>
        <div className="row">
          <div><label htmlFor="pl">Règles de temps</label><select id="pl" name="policy_id" defaultValue={d.p.policy_id ?? ""}><option value="">Politique par défaut</option>{refs.policies.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
          <div><label htmlFor="tz">Fuseau horaire</label><input id="tz" name="time_zone" defaultValue={d.p.time_zone} /></div>
        </div>
        <label className="check"><input type="checkbox" name="active" defaultChecked={d.p.active} disabled={self} /> Compte actif (un compte désactivé ne peut plus pointer)</label>
        <div className="actions"><button type="submit" disabled={busy}>Enregistrer</button></div>
      </form>

      <div className="subcard"><h3>Rôles</h3>
        <ul className="list">{d.roles.map(r => <li key={r.id}>{ROLE_LABEL[r.role]}{r.site_id && ` · ${refs.sites.find(s => s.id === r.site_id)?.name}`}{r.team_id && ` · ${refs.teams.find(t => t.id === r.team_id)?.name}`}{r.department_id && ` · ${refs.departments.find(t => t.id === r.department_id)?.name}`}
          {r.role !== "employee" && !self && <button className="link" disabled={busy} onClick={() => run(async () => { const { error } = await db.from("user_roles").delete().eq("id", r.id); if (error) throw error; details.reload(); }, "Rôle retiré.")}>Retirer</button>}</li>)}</ul>
        {self ? <p className="muted small">Vous ne pouvez pas modifier vos propres rôles.</p> : <div className="row">
          <select aria-label="Rôle" value={newRole.role} onChange={e => setNewRole({ role: e.target.value as Role, scope: "" })}>
            {(["team_leader", "site_manager", "hr_manager", ...(auth.has("super_admin") ? ["admin", "super_admin"] : [])] as Role[]).map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
          {newRole.role === "site_manager" && <select aria-label="Site" value={newRole.scope} onChange={e => setNewRole({ ...newRole, scope: e.target.value })}><option value="">Site…</option>{refs.sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}
          {newRole.role === "team_leader" && <select aria-label="Équipe" value={newRole.scope} onChange={e => setNewRole({ ...newRole, scope: e.target.value })}><option value="">Équipe…</option>{refs.teams.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}
          {newRole.role === "hr_manager" && <select aria-label="Service" value={newRole.scope} onChange={e => setNewRole({ ...newRole, scope: e.target.value })}><option value="">Toute l'entreprise</option>{refs.departments.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>}
          <button className="secondary" disabled={busy || (["site_manager", "team_leader"].includes(newRole.role) && !newRole.scope)} onClick={() => run(async () => {
            const { error } = await db.from("user_roles").insert({ user_id: person.id, role: newRole.role,
              site_id: newRole.role === "site_manager" ? newRole.scope : null, team_id: newRole.role === "team_leader" ? newRole.scope : null,
              department_id: newRole.role === "hr_manager" ? newRole.scope || null : null, granted_by: auth.profile!.id });
            if (error) throw error; details.reload(); }, "Rôle ajouté.")}>Ajouter</button>
        </div>}
      </div>

      <div className="subcard"><h3>Lieux autorisés</h3>
        <ul className="list">{d.assign.map(a => <li key={a.id}>{refs.sites.find(s => s.id === a.site_id)?.name} · depuis le {fmtDay(a.valid_from)}{a.valid_to ? ` jusqu'au ${fmtDay(a.valid_to)}` : ""}
          {!a.valid_to && <button className="link" disabled={busy} onClick={() => run(async () => { const { error } = await db.from("site_assignments").update({ valid_to: today }).eq("id", a.id); if (error) throw error; details.reload(); }, "Affectation terminée.")}>Terminer aujourd'hui</button>}</li>)}</ul>
        <div className="row">
          <select aria-label="Site à affecter" value={newSite.site_id} onChange={e => setNewSite({ ...newSite, site_id: e.target.value })}><option value="">Site…</option>{refs.sites.filter(s => s.active).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          <input aria-label="À partir du" type="date" value={newSite.valid_from} onChange={e => setNewSite({ ...newSite, valid_from: e.target.value })} />
          <button className="secondary" disabled={busy || !newSite.site_id} onClick={() => run(async () => { const { error } = await db.from("site_assignments").insert({ user_id: person.id, ...newSite, created_by: auth.profile!.id }); if (error) throw error; details.reload(); }, "Lieu ajouté.")}>Affecter</button>
        </div></div>

      <div className="subcard"><h3>Planning</h3>
        <ul className="list">{d.sched.map(s => <li key={s.id}>À partir du {fmtDay(s.effective_from)} : {refs.templates.find(t => t.id === s.template_id)?.name ?? "planning personnalisé"}</li>)}</ul>
        <div className="row">
          <select aria-label="Modèle de planning" value={newSched.template_id} onChange={e => setNewSched({ ...newSched, template_id: e.target.value })}><option value="">Modèle…</option>{refs.templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          <input aria-label="À partir du" type="date" min={today} value={newSched.effective_from} onChange={e => setNewSched({ ...newSched, effective_from: e.target.value })} />
          <button className="secondary" disabled={busy || !newSched.template_id} onClick={() => run(async () => {
            const t = refs.templates.find(x => x.id === newSched.template_id)!;
            const { error } = await db.from("schedule_versions").insert({ user_id: person.id, effective_from: newSched.effective_from, pattern: t.pattern, template_id: t.id, created_by: auth.profile!.id });
            if (error) throw error; details.reload(); }, "Planning enregistré.")}>Appliquer</button>
        </div>
        <p className="muted small">Un nouveau planning s'applique à partir de la date choisie. Les jours passés gardent leur planning d'origine.</p></div>
    </>}</Async>
  </Modal>;
}
