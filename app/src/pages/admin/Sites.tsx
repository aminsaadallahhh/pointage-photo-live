import { useState, type FormEvent } from "react";
import { db } from "../../lib/supabase";
import { locate } from "../../lib/geo";
import { GEOFENCE_MODE, SITE_KIND } from "../../lib/labels";
import type { Site } from "../../lib/types";
import { Async, Empty, Modal, useAction, useLoad, useToast } from "../../components/ui";

const EMPTY: Partial<Site> = { name: "", kind: "site", address: "", latitude: null, longitude: null, radius_m: 150, time_zone: "Europe/Paris",
  geofence_mode: "flag", require_photo: true, hourly_check_min: null, active: true };

export default function Sites() {
  const state = useLoad(async () => { const r = await db.from("sites").select("*").order("name"); if (r.error) throw r.error; return r.data as Site[]; }, []);
  const [edit, setEdit] = useState<Partial<Site> | null>(null);
  return <>
    <div className="pagehead"><h1>Sites et lieux de travail</h1><button onClick={() => setEdit({ ...EMPTY })}>Ajouter un site</button></div>
    <Async state={state}>{sites => <section className="card">{sites.length === 0 ? <Empty>Aucun site.</Empty> :
      <div className="table-wrap"><table className="table"><thead><tr><th>Nom</th><th>Type</th><th>Zone</th><th>Contrôle</th><th>Photo</th><th>État</th><th /></tr></thead>
        <tbody>{sites.map(s => <tr key={s.id}><td>{s.name}<small className="block muted">{s.address}</small></td><td>{SITE_KIND[s.kind]}</td>
          <td>{s.kind === "remote" ? "–" : s.latitude != null ? `${s.radius_m} m` : "Non définie"}</td><td>{s.kind === "remote" ? "–" : GEOFENCE_MODE[s.geofence_mode]}</td>
          <td>{s.require_photo ? (s.hourly_check_min ? `Entrée/sortie + toutes les ${s.hourly_check_min} min` : "Entrée/sortie") : "Non"}</td>
          <td>{s.active ? <span className="badge ok">Actif</span> : <span className="badge muted">Archivé</span>}</td>
          <td><button className="link" onClick={() => setEdit(s)}>Modifier</button></td></tr>)}</tbody></table></div>}</section>}</Async>
    <SiteForm site={edit} onClose={() => { setEdit(null); state.reload(); }} />
  </>;
}

function SiteForm({ site, onClose }: { site: Partial<Site> | null; onClose: () => void }) {
  const { busy, run } = useAction();
  const toast = useToast();
  const [f, setF] = useState<Partial<Site>>(site ?? EMPTY);
  const [key, setKey] = useState(site);
  if (site !== key) { setKey(site); setF(site ?? EMPTY); }
  const num = (v: string) => (v === "" ? null : Number(v));
  const submit = (e: FormEvent) => { e.preventDefault(); run(async () => {
    const row = { name: f.name, kind: f.kind, address: f.address || null, latitude: f.latitude, longitude: f.longitude, radius_m: f.radius_m,
      time_zone: f.time_zone, geofence_mode: f.kind === "remote" ? "off" : f.geofence_mode, require_photo: f.require_photo,
      hourly_check_min: f.hourly_check_min || null, active: f.active };
    const r = f.id ? await db.from("sites").update({ ...row, version: (f.version ?? 1) + 1, updated_at: new Date().toISOString() }).eq("id", f.id).eq("version", f.version!).select("id")
      : await db.from("sites").insert(row).select("id");
    if (r.error) throw r.error;
    if (!r.data?.length) throw new Error("Ce site a été modifié par quelqu'un d'autre. Fermez et rouvrez la fiche.");
    onClose();
  }, "Site enregistré."); };
  return <Modal title={f.id ? `Modifier ${f.name}` : "Nouveau site"} open={!!site} onClose={onClose}>
    <form onSubmit={submit}>
      <div className="row">
        <div><label htmlFor="sn">Nom</label><input id="sn" required value={f.name ?? ""} onChange={e => setF({ ...f, name: e.target.value })} /></div>
        <div><label htmlFor="sk">Type</label><select id="sk" value={f.kind} onChange={e => setF({ ...f, kind: e.target.value as Site["kind"] })}>{Object.entries(SITE_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      </div>
      <label htmlFor="sa">Adresse</label><input id="sa" value={f.address ?? ""} onChange={e => setF({ ...f, address: e.target.value })} />
      {f.kind !== "remote" && <>
        <div className="row">
          <div><label htmlFor="slat">Latitude</label><input id="slat" type="number" step="any" min={-90} max={90} value={f.latitude ?? ""} onChange={e => setF({ ...f, latitude: num(e.target.value) })} /></div>
          <div><label htmlFor="slng">Longitude</label><input id="slng" type="number" step="any" min={-180} max={180} value={f.longitude ?? ""} onChange={e => setF({ ...f, longitude: num(e.target.value) })} /></div>
          <div><label htmlFor="sr">Rayon (m)</label><input id="sr" type="number" min={10} max={50000} required value={f.radius_m ?? 150} onChange={e => setF({ ...f, radius_m: Number(e.target.value) })} /></div>
        </div>
        <button type="button" className="link" onClick={async () => { const p = await locate(); if (p) setF({ ...f, latitude: +p.latitude.toFixed(6), longitude: +p.longitude.toFixed(6) }); else toast("Position indisponible.", "bad"); }}>Utiliser ma position actuelle</button>
        <label htmlFor="sg">Contrôle de la zone</label>
        <select id="sg" value={f.geofence_mode} onChange={e => setF({ ...f, geofence_mode: e.target.value as Site["geofence_mode"] })}>{Object.entries(GEOFENCE_MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <p className="muted small">« Signaler » accepte le pointage et le marque pour vérification. « Refuser » bloque le pointage hors zone : à réserver aux sites où le GPS est fiable.</p>
      </>}
      <label className="check"><input type="checkbox" checked={!!f.require_photo} onChange={e => setF({ ...f, require_photo: e.target.checked })} /> Photo obligatoire à l'entrée et à la sortie</label>
      <label htmlFor="sh">Photo de contrôle pendant le travail</label>
      <select id="sh" value={f.hourly_check_min ?? ""} onChange={e => setF({ ...f, hourly_check_min: num(e.target.value) })}>
        <option value="">Aucune</option>{[30, 60, 90, 120, 180, 240].map(m => <option key={m} value={m}>Toutes les {m} min</option>)}</select>
      <label htmlFor="stz">Fuseau horaire</label><input id="stz" value={f.time_zone ?? "Europe/Paris"} onChange={e => setF({ ...f, time_zone: e.target.value })} />
      <label className="check"><input type="checkbox" checked={!!f.active} onChange={e => setF({ ...f, active: e.target.checked })} /> Site actif</label>
      <div className="actions"><button type="submit" disabled={busy}>Enregistrer</button></div>
    </form>
  </Modal>;
}
