import { useState } from "react";
import { db } from "../../lib/supabase";
import { useAuth } from "../../lib/auth";
import { fmtDay, todayIn } from "../../lib/format";
import type { LeaveType } from "../../lib/types";
import { Async, Empty, useAction, useLoad } from "../../components/ui";

export default function Calendar() {
  const { profile } = useAuth();
  const today = todayIn(profile!.time_zone);
  const state = useLoad(async () => {
    const [h, t] = await Promise.all([db.from("holidays").select("*").gte("day", `${today.slice(0, 4)}-01-01`).order("day"), db.from("leave_types").select("*").order("name")]);
    if (h.error) throw h.error; if (t.error) throw t.error;
    return { holidays: h.data as { id: string; day: string; name: string }[], types: t.data as LeaveType[] };
  }, [today]);
  const { busy, run } = useAction();
  const [h, setH] = useState({ day: "", name: "" });
  const [t, setT] = useState({ code: "", name: "", paid: true, counts_as_worked: false });
  return <>
    <h1>Calendrier et types d'absence</h1>
    <Async state={state}>{d => <div className="grid2">
      <section className="card"><h2>Jours fériés</h2>
        {d.holidays.length === 0 ? <Empty>Aucun jour férié saisi.</Empty> : <ul className="list">{d.holidays.map(x => <li key={x.id}>{fmtDay(x.day, "long")} · {x.name}
          {x.day >= today && <button className="link" disabled={busy} onClick={() => run(async () => { const { error } = await db.from("holidays").delete().eq("id", x.id); if (error) throw error; await state.reload(); }, "Supprimé.")}>Supprimer</button>}</li>)}</ul>}
        <form className="row" onSubmit={e => { e.preventDefault(); run(async () => { const { error } = await db.from("holidays").insert(h); if (error) throw error; setH({ day: "", name: "" }); await state.reload(); }, "Jour férié ajouté."); }}>
          <input aria-label="Date" type="date" required value={h.day} onChange={e => setH({ ...h, day: e.target.value })} />
          <input aria-label="Nom" placeholder="Nom (ex. : Lundi de Pâques)" required value={h.name} onChange={e => setH({ ...h, name: e.target.value })} />
          <button className="secondary" disabled={busy}>Ajouter</button>
        </form>
        <p className="muted small">Un jour férié n'est pas attendu. Le travail ce jour-là apparaît comme « Travaillé (férié) ».</p>
      </section>
      <section className="card"><h2>Types d'absence</h2>
        <ul className="list">{d.types.map(x => <li key={x.code}><strong>{x.name}</strong> ({x.code}) · {x.paid ? "payée" : "non payée"}{x.counts_as_worked ? " · comptée comme travail" : ""}
          <button className="link" disabled={busy} onClick={() => run(async () => { const { error } = await db.from("leave_types").update({ active: !x.active }).eq("code", x.code); if (error) throw error; await state.reload(); })}>{x.active ? "Désactiver" : "Réactiver"}</button></li>)}</ul>
        <form onSubmit={e => { e.preventDefault(); run(async () => { const { error } = await db.from("leave_types").insert({ ...t, code: t.code.toUpperCase() }); if (error) throw error; setT({ code: "", name: "", paid: true, counts_as_worked: false }); await state.reload(); }, "Type ajouté."); }}>
          <div className="row"><input aria-label="Code" placeholder="Code" required maxLength={8} value={t.code} onChange={e => setT({ ...t, code: e.target.value })} />
            <input aria-label="Nom" placeholder="Nom" required value={t.name} onChange={e => setT({ ...t, name: e.target.value })} /></div>
          <label className="check"><input type="checkbox" checked={t.paid} onChange={e => setT({ ...t, paid: e.target.checked })} /> Payée</label>
          <label className="check"><input type="checkbox" checked={t.counts_as_worked} onChange={e => setT({ ...t, counts_as_worked: e.target.checked })} /> Comptée comme temps de travail</label>
          <button className="secondary" disabled={busy}>Ajouter</button>
        </form>
      </section>
    </div>}</Async>
  </>;
}
