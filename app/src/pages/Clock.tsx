import { useCallback, useEffect, useMemo, useState } from "react";
import { db } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { clockEvent, discardPhoto, getTimesheet, myClockState, uploadPhoto } from "../lib/api";
import { useCamera } from "../lib/camera";
import { distanceM, locate, type Position } from "../lib/geo";
import { enqueue, listQueue, removeQueued, syncQueue, type QueuedPunch } from "../lib/offline";
import { frenchError, isNetworkError } from "../lib/errors";
import { fmtMinutes, fmtTime, fmtDateTime, todayIn } from "../lib/format";
import { EVENT_LABEL, SITE_KIND } from "../lib/labels";
import type { EventType, Shift, Site, DayData } from "../lib/types";
import { Flags, useConfirm, useToast } from "../components/ui";

const STATE_TEXT: Record<string, string> = {
  working: "En service", on_break: "En pause", travelling: "En déplacement",
};
const NEEDS_PHOTO: EventType[] = ["ENTRY", "EXIT", "HOURLY"];
const NEEDS_POSITION: EventType[] = ["ENTRY", "EXIT", "SITE_CHANGE", "HOURLY"];

export default function Clock() {
  const { profile } = useAuth();
  const uid = profile!.id, tz = profile!.time_zone;
  const toast = useToast();
  const cam = useCamera();
  const confirm = useConfirm();
  const [shift, setShift] = useState<Shift | null>(null);
  const [lastCheck, setLastCheck] = useState<string | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState<string>(() => localStorage.getItem("pointage.site") ?? "");
  const [today, setToday] = useState<DayData | null>(null);
  const [queue, setQueue] = useState<QueuedPunch[]>([]);
  const [online, setOnline] = useState(navigator.onLine);
  const [busy, setBusy] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [position, setPosition] = useState<Position | null>(null);
  const [lastResult, setLastResult] = useState<{ type: EventType; flags: string[] } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [state, assigned, day] = await Promise.all([
        myClockState(),
        db.from("site_assignments").select("valid_from,valid_to,site:sites(*)").eq("user_id", uid),
        getTimesheet(todayIn(tz), todayIn(tz), uid),
      ]);
      if (assigned.error) throw assigned.error;
      const d = todayIn(tz);
      const active = (assigned.data as unknown as { valid_from: string; valid_to: string | null; site: Site }[])
        .filter(a => a.site?.active && a.valid_from <= d && (!a.valid_to || a.valid_to >= d)).map(a => a.site);
      setShift(state.shift); setLastCheck(state.last_check); setSites(active); setToday(day[0] ?? null); setLoadError(null);
      if (state.shift?.site_id) setSiteId(state.shift.site_id);
      else if (active.length === 1) setSiteId(active[0].id);
    } catch (e) {
      setLoadError(isNetworkError(e) ? "Hors ligne : vos pointages seront enregistrés sur l'appareil puis envoyés." : frenchError(e));
    }
    setQueue(await listQueue(uid));
  }, [uid, tz]);

  // ------------------------------------------------------------- offline sync
  const sendQueued = useCallback(async (p: QueuedPunch) => {
    const path = p.photo ? await uploadPhoto(uid, p.photo) : null;
    try {
      await clockEvent({ type: p.event_type, photoPath: path, siteId: p.site_id, latitude: p.latitude, longitude: p.longitude,
        accuracy: p.accuracy, deviceTime: p.device_time, offline: true, clientId: p.id });
    } catch (e) { if (path && !isNetworkError(e)) discardPhoto(path); throw e; }
  }, [uid]);
  const sync = useCallback(async () => {
    if (!navigator.onLine) return;
    const r = await syncQueue(uid, sendQueued, isNetworkError);
    if (r.sent) toast(`${r.sent} pointage(s) hors ligne envoyé(s).`);
    if (r.failed) toast("Un pointage hors ligne a été refusé. Voir ci-dessous.", "bad");
    await refresh();
  }, [uid, sendQueued, toast, refresh]);

  useEffect(() => { refresh().then(() => sync()); }, [refresh, sync]);
  useEffect(() => {
    const on = () => { setOnline(true); sync(); }, off = () => setOnline(false);
    const vis = () => { if (!document.hidden) refresh(); };
    window.addEventListener("online", on); window.addEventListener("offline", off); document.addEventListener("visibilitychange", vis);
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); document.removeEventListener("visibilitychange", vis); clearInterval(t); };
  }, [sync, refresh]);

  const site = sites.find(s => s.id === siteId) ?? null;
  const currentSite = sites.find(s => s.id === shift?.site_id) ?? site;
  const hourlyEvery = shift ? (currentSite ? currentSite.hourly_check_min : 60) : null;
  const dueAt = hourlyEvery && lastCheck ? new Date(lastCheck).getTime() + hourlyEvery * 60000 : null;
  const hourlyDue = !!dueAt && now >= dueAt && shift?.state === "working";
  useEffect(() => { localStorage.setItem("pointage.site", siteId); }, [siteId]);

  // ------------------------------------------------------------- punch
  async function punch(type: EventType, targetSite: Site | null = site) {
    if (busy) return;
    if ((type === "ENTRY" || type === "SITE_CHANGE") && sites.length > 0 && !targetSite) { toast("Choisissez le lieu de travail.", "bad"); return; }
    if ((type === "ENTRY" || type === "EXIT") && !(await confirm.ask(`${EVENT_LABEL[type]} ${targetSite ? "— " + targetSite.name : ""} : confirmer ?`))) return;
    setBusy(type); setLastResult(null);
    const usedSite = type === "ENTRY" || type === "SITE_CHANGE" ? targetSite : currentSite;
    const wantsPhoto = NEEDS_PHOTO.includes(type) && (usedSite ? usedSite.require_photo : true);
    const wantsPosition = NEEDS_POSITION.includes(type) && usedSite?.kind !== "remote";
    let photo: Blob | null = null, path: string | null = null, pos: Position | null = null;
    try {
      [photo, pos] = await Promise.all([wantsPhoto ? cam.capture() : Promise.resolve(null), wantsPosition ? locate() : Promise.resolve(null)]);
      setPosition(pos); cam.stop();
      const base = { type, siteId: type === "ENTRY" || type === "SITE_CHANGE" ? usedSite?.id ?? null : null,
        latitude: pos?.latitude ?? null, longitude: pos?.longitude ?? null, accuracy: pos?.accuracy ?? null };
      if (!navigator.onLine) throw new TypeError("Failed to fetch");
      if (photo) path = await uploadPhoto(uid, photo);
      const r = await clockEvent({ ...base, photoPath: path, clientId: crypto.randomUUID() });
      setLastResult({ type, flags: r.event.flags });
      toast(`${EVENT_LABEL[type]} enregistrée à ${fmtTime(r.event.occurred_at, tz)}.`);
    } catch (e) {
      if (isNetworkError(e)) {
        await enqueue({ id: crypto.randomUUID(), user_id: uid, event_type: type,
          site_id: type === "ENTRY" || type === "SITE_CHANGE" ? usedSite?.id ?? null : null,
          device_time: new Date().toISOString(), latitude: pos?.latitude ?? null, longitude: pos?.longitude ?? null,
          accuracy: pos?.accuracy ?? null, photo });
        toast("Pas de connexion : pointage gardé sur l'appareil, il sera envoyé automatiquement.");
      } else {
        if (path) discardPhoto(path);
        toast(frenchError(e), "bad");
      }
    } finally {
      cam.stop(); setBusy(null); await refresh();
    }
  }

  const otherSites = useMemo(() => sites.filter(s => s.id !== shift?.site_id), [sites, shift]);
  const [nextSite, setNextSite] = useState("");
  const dist = position && currentSite?.latitude != null ? Math.round(distanceM(position.latitude, position.longitude, currentSite.latitude, currentSite.longitude!)) : null;
  const state = shift?.state ?? "closed";

  return <>
    {confirm.node}
    {!online && <div className="notice warn">Hors ligne. Les pointages sont gardés sur l'appareil et envoyés au retour du réseau.</div>}
    {loadError && <div className="notice warn">{loadError}</div>}

    <section className="card clock">
      <div className="clock-state">
        <span className={`dot ${state}`} aria-hidden="true" />
        <div>
          <div className="clock-title">{STATE_TEXT[state] ?? "Pas en service"}</div>
          {shift ? <div className="muted">Depuis {fmtDateTime(shift.started_at, tz)}{currentSite ? ` · ${currentSite.name}` : ""}</div>
            : <div className="muted">Aucune entrée en cours.</div>}
        </div>
        {today && <div className="clock-today"><strong>{fmtMinutes(today.worked_min)}</strong><small>aujourd'hui{today.scheduled_min ? ` / ${fmtMinutes(today.scheduled_min)} prévues` : ""}</small></div>}
      </div>

      {!shift && sites.length > 0 && <>
        <label htmlFor="site">Lieu de travail</label>
        <select id="site" value={siteId} onChange={e => setSiteId(e.target.value)}>
          <option value="">Choisir…</option>
          {sites.map(s => <option key={s.id} value={s.id}>{s.name} ({SITE_KIND[s.kind]})</option>)}
        </select>
      </>}
      {!shift && sites.length === 0 && !loadError && <p className="muted">Aucun lieu de travail ne vous est affecté. Votre pointage sera signalé à votre responsable.</p>}

      {shift && hourlyEvery && dueAt && <div className={`notice ${hourlyDue ? "warn" : ""}`}>
        {hourlyDue ? "Photo de contrôle à prendre maintenant." : `Prochaine photo de contrôle à ${fmtTime(new Date(dueAt).toISOString(), tz)}.`}
      </div>}

      <div className={`camera ${cam.active ? "on" : ""}`}>
        <video ref={cam.videoRef} autoPlay playsInline muted aria-label="Aperçu de la caméra" />
        {!cam.active && <p className="muted">La caméra s'active au moment du pointage. Elle est coupée juste après.</p>}
      </div>
      {cam.error && <div className="notice bad">{cam.error}</div>}
      <div className="actions small">
        <button className="secondary" onClick={() => (cam.active ? cam.stop() : cam.start())}>{cam.active ? "Couper la caméra" : "Tester la caméra"}</button>
        <button className="secondary" onClick={cam.flip}>Changer de caméra</button>
      </div>

      <div className="punch-actions">
        {state === "closed" && <button className="big" disabled={!!busy} onClick={() => punch("ENTRY")}>{busy === "ENTRY" ? "Enregistrement…" : "Pointer l'entrée"}</button>}
        {state === "working" && <>
          {hourlyEvery && <button className="big" disabled={!!busy || !hourlyDue} onClick={() => punch("HOURLY")}>Photo de contrôle</button>}
          <button disabled={!!busy} onClick={() => punch("BREAK_START")}>Commencer une pause</button>
          <button className="secondary" disabled={!!busy} onClick={() => punch("TRAVEL_START")}>Partir en déplacement</button>
        </>}
        {state === "on_break" && <button className="big" disabled={!!busy} onClick={() => punch("BREAK_END")}>Reprendre le travail</button>}
        {(state === "travelling" || state === "working") && otherSites.length > 0 && <div className="inline">
          <select aria-label="Nouveau site" value={nextSite} onChange={e => setNextSite(e.target.value)}>
            <option value="">{state === "travelling" ? "Arrivé sur…" : "Changer de site…"}</option>
            {otherSites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button className="secondary" disabled={!!busy || !nextSite} onClick={() => punch("SITE_CHANGE", sites.find(s => s.id === nextSite) ?? null).then(() => setNextSite(""))}>Valider</button>
        </div>}
        {state !== "closed" && <button className="danger" disabled={!!busy} onClick={() => punch("EXIT")}>{busy === "EXIT" ? "Enregistrement…" : "Pointer la sortie"}</button>}
      </div>

      {lastResult && lastResult.flags.length > 0 && <div className="notice warn">Pointage enregistré avec un signalement : <Flags flags={lastResult.flags} /></div>}
      {dist != null && currentSite && currentSite.kind !== "remote" && <p className="muted small">Dernière position à environ {dist} m de {currentSite.name} (zone : {currentSite.radius_m} m, précision ±{Math.round(position!.accuracy)} m).</p>}
      <p className="muted small">Photo et position ne sont prises qu'au moment du pointage, jamais en continu.</p>
    </section>

    {queue.length > 0 && <section className="card">
      <h2>En attente d'envoi ({queue.length})</h2>
      <ul className="list">{queue.map(q => <li key={q.id}>
        <strong>{EVENT_LABEL[q.event_type]}</strong> · {fmtDateTime(q.device_time, tz)}
        {q.error && <div className="notice bad small">Refusé : {q.error} <button className="link" onClick={async () => { await removeQueued(q.id); setQueue(await listQueue(uid)); }}>Supprimer et demander une correction</button></div>}
      </li>)}</ul>
      <button className="secondary" onClick={sync} disabled={!online}>Envoyer maintenant</button>
    </section>}
  </>;
}
