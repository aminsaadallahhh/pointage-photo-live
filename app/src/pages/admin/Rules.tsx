import { useState, type FormEvent } from "react";
import { db } from "../../lib/supabase";
import { useAuth } from "../../lib/auth";
import { fmtDay, todayIn } from "../../lib/format";
import { Async, useAction, useLoad } from "../../components/ui";

// Every rule the calculation engine reads. Defaults are suggestions to be confirmed by HR.
const FIELDS: { key: string; label: string; type: "min" | "bool" | "time" | "select"; options?: [string, string][]; help?: string }[] = [
  { key: "late_tolerance_min", label: "Tolérance de retard (min)", type: "min", help: "Au-delà, tout le retard est compté." },
  { key: "early_leave_tolerance_min", label: "Tolérance de départ anticipé (min)", type: "min" },
  { key: "weekly_overtime_after_min", label: "Heures sup. au-delà de (min / semaine)", type: "min", help: "2100 min = 35 h." },
  { key: "daily_overtime_after_min", label: "Heures sup. au-delà de (min / jour)", type: "min", help: "Vide = pas de seuil journalier." },
  { key: "count_leave_toward_overtime", label: "Les absences payées comptent pour le seuil hebdomadaire", type: "bool" },
  { key: "break_paid", label: "Pauses payées", type: "bool" },
  { key: "min_break_after_work_min", label: "Pause exigée après (min de travail)", type: "min" },
  { key: "min_break_min", label: "Durée minimale de cette pause (min)", type: "min" },
  { key: "travel_counts_as_work", label: "Les déplacements entre sites comptent comme travail", type: "bool" },
  { key: "night_start", label: "Début de la plage de nuit", type: "time" },
  { key: "night_end", label: "Fin de la plage de nuit", type: "time" },
  { key: "missing_exit_after_min", label: "Alerte sortie non pointée après (min)", type: "min", help: "Le poste n'est jamais clôturé automatiquement." },
  { key: "max_location_accuracy_m", label: "Précision GPS maximale acceptée (m)", type: "min" },
  { key: "hourly_check_grace_min", label: "Délai de grâce de la photo de contrôle (min)", type: "min" },
  { key: "offline_max_age_min", label: "Âge maximal d'un pointage hors ligne (min)", type: "min" },
  { key: "unassigned_site_mode", label: "Pointage sur un site non affecté", type: "select", options: [["flag", "Accepter et signaler"], ["enforce", "Refuser"]] },
  { key: "managers_can_approve", label: "Chefs d'équipe et de chantier peuvent valider les corrections", type: "bool" },
];
type Settings = Record<string, unknown>;
type Policy = { id: string; name: string; is_default: boolean; policy_versions: { id: string; effective_from: string; settings: Settings; note: string | null }[] };

export default function Rules() {
  const { profile } = useAuth();
  const today = todayIn(profile!.time_zone);
  const state = useLoad(async () => {
    const [pol, def] = await Promise.all([db.from("policies").select("*, policy_versions(*)").order("name"), db.rpc("policy_defaults")]);
    if (pol.error) throw pol.error;
    if (def.error) throw def.error;
    return { pols: pol.data as Policy[], defaults: def.data as Settings };
  }, []);
  const [sel, setSel] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const { busy, run } = useAction();
  return <>
    <h1>Règles de calcul</h1>
    <p className="muted">Chaque modification crée une nouvelle version qui s'applique à partir d'une date. Les jours passés gardent les règles en vigueur à leur date.</p>
    <Async state={state}>{({ pols, defaults }) => {
      const p = pols.find(x => x.id === sel) ?? pols.find(x => x.is_default) ?? pols[0];
      const versions = [...p.policy_versions].sort((a, b) => b.effective_from.localeCompare(a.effective_from));
      // what the engine actually uses today: defaults overridden by the current version
      const current = { ...defaults, ...(versions.find(v => v.effective_from <= today)?.settings ?? {}) };
      return <>
        {pols.length > 1 && <select aria-label="Politique" value={p.id} onChange={e => setSel(e.target.value)}>{pols.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}
        <RulesForm key={p.id + versions.length} current={current} today={today} busy={busy} onSave={(settings, from, note) => run(async () => {
          const { error } = await db.from("policy_versions").upsert({ policy_id: p.id, effective_from: from, settings, note, created_by: profile!.id }, { onConflict: "policy_id,effective_from" });
          if (error) throw error; await state.reload();
        }, "Nouvelle version enregistrée.")} />
        <section className="card"><h2>Historique</h2><ul className="list">{versions.map(v => <li key={v.id}>À partir du {fmtDay(v.effective_from)}{v.note ? ` · ${v.note}` : ""} <small className="muted">{Object.keys(v.settings).length} règle(s) modifiée(s)</small></li>)}</ul></section>
        <form className="card row" onSubmit={e => { e.preventDefault(); const name = newName.trim(); if (name) run(async () => {
          const { data, error } = await db.from("policies").insert({ name }).select("id").single(); if (error) throw error;
          const e2 = await db.from("policy_versions").insert({ policy_id: data.id, effective_from: today, settings: current, note: "Copie de " + p.name }); if (e2.error) throw e2.error;
          setNewName(""); setSel(data.id); await state.reload(); }, "Politique créée."); }}>
          <div><label htmlFor="np">Créer une autre politique (ex. : chantiers BTP)</label><input id="np" value={newName} onChange={e => setNewName(e.target.value)} placeholder="Nom de la politique" /></div>
          <button className="secondary" disabled={busy || !newName.trim()}>Créer à partir de celle-ci</button>
        </form>
      </>;
    }}</Async>
  </>;
}

function RulesForm({ current, today, busy, onSave }: { current: Settings; today: string; busy: boolean; onSave: (s: Settings, from: string, note: string) => void }) {
  const [f, setF] = useState<Settings>(current);
  const [from, setFrom] = useState(today);
  const [note, setNote] = useState("");
  const submit = (e: FormEvent) => { e.preventDefault(); onSave(f, from, note); };
  return <form className="card" onSubmit={submit}>
    <p className="muted small">Valeurs actuellement appliquées. Les valeurs par défaut sont des suggestions à confirmer par les RH.</p>
    <div className="rules">{FIELDS.map(x => <div key={x.key} className="rule">
      {x.type === "bool" ? <label className="check"><input type="checkbox" checked={f[x.key] === true} onChange={e => setF({ ...f, [x.key]: e.target.checked })} /> {x.label}</label> : <>
        <label htmlFor={x.key}>{x.label}</label>
        {x.type === "select" ? <select id={x.key} value={String(f[x.key] ?? "")} onChange={e => setF({ ...f, [x.key]: e.target.value || undefined })}><option value="">Par défaut</option>{x.options!.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          : <input id={x.key} type={x.type === "time" ? "time" : "number"} min={0} value={f[x.key] == null ? "" : String(f[x.key])}
            onChange={e => setF({ ...f, [x.key]: e.target.value === "" ? undefined : x.type === "time" ? e.target.value : Number(e.target.value) })} />}
      </>}
      {x.help && <small className="muted">{x.help}</small>}
    </div>)}</div>
    <div className="row">
      <div><label htmlFor="vf">Applicable à partir du</label><input id="vf" type="date" min={today} required value={from} onChange={e => setFrom(e.target.value)} /></div>
      <div><label htmlFor="vn">Motif du changement</label><input id="vn" required value={note} onChange={e => setNote(e.target.value)} /></div>
    </div>
    <div className="actions"><button type="submit" disabled={busy}>Enregistrer une nouvelle version</button></div>
  </form>;
}
