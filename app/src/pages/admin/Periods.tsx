import { useState } from "react";
import { db } from "../../lib/supabase";
import { useAuth } from "../../lib/auth";
import { addDays, fmtDateTime, fmtDay, monthRange, shiftMonth, todayIn } from "../../lib/format";
import { Async, Empty, useAction, useConfirm, useLoad } from "../../components/ui";

export default function Periods() {
  const auth = useAuth();
  const today = todayIn(auth.profile!.time_zone);
  const last = monthRange(shiftMonth(today.slice(0, 7), -1));
  const [f, setF] = useState(last);
  const state = useLoad(async () => { const r = await db.from("period_locks").select("*").order("period_start", { ascending: false }); if (r.error) throw r.error; return r.data; }, []);
  const { busy, run } = useAction();
  const confirm = useConfirm();
  return <>
    {confirm.node}
    <h1>Clôture des périodes</h1>
    <p className="muted">Une période clôturée est figée : les rapports gardent les chiffres du jour de la clôture et plus aucune correction n'est acceptée. À faire après la validation de la paie.</p>
    <section className="card"><h2>Clôturer une période</h2>
      <div className="row">
        <div><label htmlFor="pf">Du</label><input id="pf" type="date" value={f.from} onChange={e => setF({ ...f, from: e.target.value })} /></div>
        <div><label htmlFor="pt">Au</label><input id="pt" type="date" max={addDays(today, -1)} value={f.to} onChange={e => setF({ ...f, to: e.target.value })} /></div>
      </div>
      <div className="actions"><button disabled={busy} onClick={async () => { if (await confirm.ask(`Clôturer du ${fmtDay(f.from)} au ${fmtDay(f.to)} ? Les corrections seront ensuite refusées.`)) run(async () => {
        const { error } = await db.rpc("lock_period", { p_start: f.from, p_end: f.to }); if (error) throw error; await state.reload(); }, "Période clôturée."); }}>Clôturer</button></div>
    </section>
    <Async state={state}>{locks => <section className="card"><h2>Historique</h2>{locks.length === 0 ? <Empty>Aucune clôture.</Empty> :
      <ul className="list">{locks.map(l => <li key={l.id}>Du {fmtDay(l.period_start)} au {fmtDay(l.period_end)} · clôturée le {fmtDateTime(l.locked_at)}
        {l.unlocked_at ? <span className="badge muted">Rouverte le {fmtDateTime(l.unlocked_at)}</span> : auth.has("super_admin") &&
          <button className="link" disabled={busy} onClick={async () => { if (await confirm.ask("Rouvrir cette période ? Les chiffres pourront de nouveau changer.")) run(async () => {
            const { error } = await db.rpc("unlock_period", { p_lock: l.id }); if (error) throw error; await state.reload(); }, "Période rouverte."); }}>Rouvrir</button>}</li>)}</ul>}</section>}</Async>
  </>;
}
