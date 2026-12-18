// Pointage Photo Live - version corrigée (étape 0 du plan d'audit).
// Corrections par rapport à l'index.html d'origine (voir docs/AUDIT.md) :
//  H1  boutons verrouillés pendant un pointage (pas de double envoi)
//  H3  fenêtre de date calculée en heure locale, sûre pour les changements d'heure
//  H4  filtre par agent appliqué dans la requête, pagination, total affiché
//  H5  filtre temporisé et réponses obsolètes ignorées
//  H6  URL signées demandées par lot, photo manquante sans bloquer la liste
//  M1  précision GPS lue et exportée
//  M3  photo supprimée si l'enregistrement du pointage échoue (si la politique le permet)
//  M7  CSV conforme (guillemets doublés, protection contre les formules, heure locale)
//  M8  minuterie et caméra arrêtées à l'expiration de la session
//  L2  messages d'erreur en français
//  L4  caméra coupée après chaque pointage
(() => {
  "use strict";

  // ---------------------------------------------------------------- config
  const SUPABASE_URL = "https://gyblcdqpypftkufzhldq.supabase.co";
  const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_rK_ZQS3P7JLpVE7XUNgNEg_ZV2WOJrJ";
  const BUCKET = "attendance-photos";
  const HOURLY_INTERVAL_MIN = 60;     // doit rester égal au déclencheur SQL côté serveur
  const ADMIN_PAGE_SIZE = 100;
  const SIGNED_URL_TTL_S = 900;
  const FILTER_DEBOUNCE_MS = 350;

  const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  const $ = s => document.querySelector(s);

  let user = null, profile = null, stream = null, facing = "user";
  let shift = null, dueAt = null, tick = null, busy = false;
  let adminRows = [], adminPage = 0, adminTotal = 0, adminRequest = 0, filterTimer = null;
  let profileMap = {};
  // After the database migrations, punch time is "occurred_at" (corrections can
  // back-date it) and corrected punches are voided. Before them, only created_at
  // exists. Detected once at sign-in so this file works with both schemas.
  let T = "created_at", schemaV2 = false;
  async function detectSchema() {
    // select * avoids a 400 on the old schema; with no visible row either order is correct.
    const { data } = await db.from("attendance_events").select("*").limit(1);
    schemaV2 = !!data?.[0] && "occurred_at" in data[0]; T = schemaV2 ? "occurred_at" : "created_at";
  }
  const valid = q => (schemaV2 ? q.is("voided_at", null) : q);

  // ---------------------------------------------------------------- ui helpers
  let toastTimer = null;
  function toast(m) {
    const t = $("#toast");
    t.textContent = m; t.style.display = "block";
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.style.display = "none"), 4000);
  }
  function frenchError(e) {
    const msg = String(e?.message || e || "");
    if (/Invalid login credentials/i.test(msg)) return "E-mail ou mot de passe incorrect.";
    if (/Email not confirmed/i.test(msg)) return "Adresse e-mail non confirmée.";
    if (/Failed to fetch|NetworkError|network/i.test(msg)) return "Connexion Internet indisponible. Réessayez.";
    if (/JWT|session/i.test(msg)) return "Votre session a expiré. Reconnectez-vous.";
    if (/row-level security|permission denied/i.test(msg)) return "Action non autorisée pour votre compte.";
    if (/60 minutes|interval|intervalle/i.test(msg)) return "La photo horaire n'est pas encore due.";
    return msg || "Une erreur est survenue.";
  }
  function err(e) { console.error(e); toast(frenchError(e)); }
  function show(which) { ["#loginView", "#agentView", "#adminView"].forEach(s => $(s).classList.toggle("hidden", s !== which)); }
  const dateFmt = v => new Date(v).toLocaleString("fr-FR");

  // Bornes [début, fin) du jour local choisi, en ISO UTC. setDate(+1) gère les jours de 23 h ou 25 h.
  function localDayBounds(yyyyMmDd) {
    const [y, m, d] = yyyyMmDd.split("-").map(Number);
    const start = new Date(y, m - 1, d, 0, 0, 0, 0);
    const end = new Date(y, m - 1, d + 1, 0, 0, 0, 0);
    return [start.toISOString(), end.toISOString()];
  }

  // ---------------------------------------------------------------- auth
  async function getProfile(u) {
    const { data, error } = await db.from("profiles").select("id,full_name,email,role").eq("id", u.id).maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("Profil introuvable pour ce compte. Contactez l'administrateur.");
    return data;
  }
  async function boot() {
    const { data: { session } } = await db.auth.getSession();
    if (session) await signedIn(session.user); else show("#loginView");
  }
  async function signedIn(u) {
    user = u; profile = await getProfile(u); await detectSchema();
    $("#userLabel").textContent = profile.full_name || u.email;
    $("#logout").classList.remove("hidden");
    if (profile.role === "admin") { show("#adminView"); await loadAdmin(true); }
    else { show("#agentView"); $("#hello").textContent = "Bonjour " + (profile.full_name || u.email); await loadAgent(); }
  }
  function resetState() {
    stopCamera(); clearInterval(tick); tick = null;
    user = null; profile = null; shift = null; dueAt = null; adminRows = []; profileMap = {};
    $("#logout").classList.add("hidden"); $("#userLabel").textContent = "";
    $("#myEvents").textContent = ""; $("#adminEvents").textContent = ""; $("#adminCount").textContent = "";
    show("#loginView");
  }
  $("#loginBtn").onclick = async () => {
    const btn = $("#loginBtn"); if (btn.disabled) return;
    btn.disabled = true;
    try {
      const { data, error } = await db.auth.signInWithPassword({ email: $("#email").value.trim(), password: $("#password").value });
      if (error) throw error;
      $("#password").value = "";
      await signedIn(data.user);
    } catch (e) { err(e); } finally { btn.disabled = false; }
  };
  $("#password").addEventListener("keydown", e => { if (e.key === "Enter") $("#loginBtn").click(); });
  $("#logout").onclick = async () => { await db.auth.signOut(); resetState(); };
  db.auth.onAuthStateChange((event, session) => { if (!session && user) resetState(); });

  // ---------------------------------------------------------------- camera & location
  async function startCamera() {
    try {
      stopCamera();
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 } }, audio: false });
      const v = $("#camera"); v.srcObject = stream;
      await new Promise(r => { if (v.readyState >= 2) r(); else v.onloadeddata = () => r(); setTimeout(r, 2500); });
      $("#cameraBtn").textContent = "Couper la caméra";
    } catch (e) { stream = null; toast("Impossible d'activer la caméra : " + e.message); }
  }
  function stopCamera() {
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null; $("#camera").srcObject = null; $("#cameraBtn").textContent = "Activer la caméra";
  }
  $("#cameraBtn").onclick = () => (stream ? stopCamera() : startCamera());
  $("#flipBtn").onclick = () => { facing = facing === "user" ? "environment" : "user"; startCamera(); };

  async function takePhoto() {
    if (!stream) { await startCamera(); await new Promise(r => setTimeout(r, 400)); } // laisse l'exposition se régler
    if (!stream) throw new Error("Activez la caméra avant de prendre une photo.");
    const v = $("#camera"), c = $("#canvas");
    if (!v.videoWidth) await new Promise(r => setTimeout(r, 500));
    c.width = v.videoWidth || 960; c.height = v.videoHeight || 720;
    c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
    const blob = await new Promise(resolve => c.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob) throw new Error("La photo n'a pas pu être créée.");
    return blob;
  }
  async function uploadPhoto(blob) {
    const path = `${user.id}/${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomUUID()}.jpg`;
    const { error } = await db.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
    if (error) throw error;
    return path;
  }
  function locate() {
    return new Promise(resolve => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
        () => resolve(null), { enableHighAccuracy: true, timeout: 7000, maximumAge: 0 });
    });
  }

  // ---------------------------------------------------------------- agent
  async function addEvent(kind) {
    const blob = await takePhoto();
    const wantsLocation = kind === "ENTRY" || kind === "EXIT";
    const [path, location] = await Promise.all([uploadPhoto(blob), wantsLocation ? locate() : Promise.resolve(null)]);
    const { data, error } = await db.from("attendance_events").insert({
      user_id: user.id, event_type: kind, photo_path: path, workplace: $("#workplace").value,
      latitude: location?.lat ?? null, longitude: location?.lng ?? null, location_accuracy: location?.accuracy ?? null
    }).select().single();
    if (error) {
      // M3 : évite une photo orpheline. Échec silencieux si la politique de stockage interdit la suppression.
      db.storage.from(BUCKET).remove([path]).catch(() => {});
      throw error;
    }
    return data;
  }
  async function getShift() {
    const { data, error } = await valid(db.from("attendance_events").select(`id,event_type,${T},workplace`)
      .eq("user_id", user.id).in("event_type", ["ENTRY", "EXIT"])).order(T, { ascending: false }).limit(1);
    if (error) throw error;
    const row = data?.[0];
    return row?.event_type === "ENTRY" ? { ...row, created_at: row[T] } : null;
  }
  async function lastHourlyOrEntry() {
    const { data, error } = await valid(db.from("attendance_events").select(`${T},event_type`)
      .eq("user_id", user.id).in("event_type", ["ENTRY", "HOURLY"])).order(T, { ascending: false }).limit(1);
    if (error) throw error;
    return data?.[0] ? { ...data[0], created_at: data[0][T] } : null;
  }
  function setPunchButtons() {
    $("#entryBtn").disabled = busy || !!shift;
    $("#exitBtn").disabled = busy || !shift;
    $("#hourlyBtn").disabled = busy || !shift || !dueAt || Date.now() < dueAt.getTime();
  }
  async function loadAgent() {
    shift = await getShift();
    if (shift) {
      const hours = (Date.now() - new Date(shift.created_at).getTime()) / 3600000;
      $("#shiftStatus").textContent = "Pointage d'entrée actif depuis " + dateFmt(shift.created_at) + (shift.workplace ? " (" + shift.workplace + ")" : "");
      $("#shiftStatus").classList.toggle("warning", hours >= 14);
      if (hours >= 14) $("#shiftStatus").textContent += ". Sortie non pointée depuis plus de 14 h : pointez la sortie et signalez l'oubli à votre responsable.";
      if (shift.workplace) $("#workplace").value = shift.workplace;
    } else {
      $("#shiftStatus").textContent = "Aucun pointage d'entrée actif."; $("#shiftStatus").classList.remove("warning");
    }
    $("#hourlyBtn").classList.toggle("hidden", !shift);
    $("#hourlyAlert").classList.toggle("hidden", !shift);
    await refreshDue();
    setPunchButtons();
    await loadMyEvents();
    startMonitor();
  }
  async function refreshDue() {
    if (!user || profile?.role === "admin") return;
    if (!shift) { dueAt = null; $("#hourlyAlert").classList.add("hidden"); $("#countdown").textContent = ""; setPunchButtons(); return; }
    const last = await lastHourlyOrEntry();
    if (!last) return;
    dueAt = new Date(new Date(last.created_at).getTime() + HOURLY_INTERVAL_MIN * 60000);
    const due = Date.now() >= dueAt.getTime();
    $("#hourlyAlert").classList.toggle("hidden", !due);
    $("#hourlyAlert").textContent = due
      ? "PHOTO OBLIGATOIRE : votre contrôle horaire est arrivé. Prenez une photo maintenant."
      : "Prochaine photo obligatoire à " + dueAt.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) + ".";
    $("#countdown").textContent = due ? "Votre photo horaire est en attente." : "Temps restant : " + Math.max(0, Math.ceil((dueAt - Date.now()) / 60000)) + " min";
    setPunchButtons();
  }
  function startMonitor() { clearInterval(tick); tick = setInterval(() => refreshDue().catch(err), 30000); }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && user && profile?.role !== "admin") refreshDue().catch(err); });

  async function punch(kind, confirmText, okText) {
    if (busy) return;
    if (confirmText && !confirm(confirmText)) return;
    busy = true; setPunchButtons();
    try {
      if (kind === "HOURLY" && (!dueAt || Date.now() < dueAt.getTime())) { toast("La photo horaire n'est pas encore due."); return; }
      await addEvent(kind);
      toast(okText);
    } catch (e) { err(e); }
    finally {
      busy = false; stopCamera();
      try { await loadAgent(); } catch (e) { err(e); }
    }
  }
  $("#entryBtn").onclick = () => punch("ENTRY", "Confirmer le pointage d'entrée avec photo ?", "Entrée enregistrée.");
  $("#hourlyBtn").onclick = () => punch("HOURLY", null, "Photo horaire enregistrée.");
  $("#exitBtn").onclick = () => punch("EXIT", "Confirmer le pointage de sortie avec photo ?", "Sortie enregistrée.");

  // ---------------------------------------------------------------- photos (par lot)
  async function signedPhotos(paths) {
    const unique = [...new Set(paths.filter(Boolean))];
    if (!unique.length) return {};
    const { data, error } = await db.storage.from(BUCKET).createSignedUrls(unique, SIGNED_URL_TTL_S);
    if (error) { console.error(error); return {}; }
    return Object.fromEntries((data || []).filter(x => x.signedUrl && !x.error).map(x => [x.path, x.signedUrl]));
  }
  function photoEl(url, alt) {
    if (!url) { const s = document.createElement("div"); s.className = "muted"; s.textContent = "Photo indisponible"; return s; }
    const img = document.createElement("img"); img.src = url; img.alt = alt; img.loading = "lazy"; return img;
  }

  async function loadMyEvents() {
    const { data, error } = await valid(db.from("attendance_events").select(`id,event_type,${T},photo_path,workplace`)
      .eq("user_id", user.id)).order(T, { ascending: false }).limit(30);
    if (error) throw error;
    const urls = await signedPhotos((data || []).map(e => e.photo_path));
    const box = $("#myEvents"); box.innerHTML = "";
    for (const ev of data || []) {
      const d = document.createElement("div"); d.className = "listitem";
      d.textContent = `${ev.event_type} · ${dateFmt(ev[T])} · ${ev.workplace || ""}`;
      if (ev.photo_path) d.append(photoEl(urls[ev.photo_path], "Photo de pointage"));
      box.append(d);
    }
    if (!data?.length) box.textContent = "Aucun pointage pour le moment.";
  }

  // ---------------------------------------------------------------- admin
  async function loadProfiles() {
    const { data, error } = await db.from("profiles").select("id,full_name,email");
    if (error) throw error;
    profileMap = Object.fromEntries((data || []).map(p => [p.id, p]));
  }
  const labelOf = id => { const p = profileMap[id] || {}; return p.full_name || p.email || id; };

  async function loadAdmin(reset) {
    const req = ++adminRequest; // H5 : seule la dernière requête lancée peut afficher son résultat
    if (reset) { adminPage = 0; adminRows = []; }
    if (!Object.keys(profileMap).length || reset) await loadProfiles();
    if (req !== adminRequest) return;

    let q = valid(db.from("attendance_events")
      .select(`id,user_id,event_type,${T},photo_path,workplace,latitude,longitude,location_accuracy`, { count: "exact" }))
      .order(T, { ascending: false }).order("id", { ascending: false })
      .range(adminPage * ADMIN_PAGE_SIZE, adminPage * ADMIN_PAGE_SIZE + ADMIN_PAGE_SIZE - 1);
    const date = $("#filterDate").value;
    if (date) { const [from, to] = localDayBounds(date); q = q.gte(T, from).lt(T, to); }
    const needle = $("#filterAgent").value.trim().toLowerCase();
    if (needle) {
      const ids = Object.values(profileMap)
        .filter(p => (p.full_name || "").toLowerCase().includes(needle) || (p.email || "").toLowerCase().includes(needle))
        .map(p => p.id);
      if (!ids.length) { renderAdmin([], 0, true); return; }
      q = q.in("user_id", ids);
    }
    const { data, error, count } = await q;
    if (error) throw error;
    const urls = await signedPhotos((data || []).map(e => e.photo_path));
    if (req !== adminRequest) return;
    renderAdmin((data || []).map(ev => ({ ...ev, url: urls[ev.photo_path] })), count ?? 0, reset);
  }

  function renderAdmin(rows, total, reset) {
    const box = $("#adminEvents");
    if (reset) box.innerHTML = "";
    adminTotal = total;
    for (const ev of rows) {
      const label = labelOf(ev.user_id);
      const card = document.createElement("div"); card.className = "listitem";
      const title = document.createElement("strong"); title.textContent = `${label} — ${ev.event_type}`;
      const meta = document.createElement("div"); meta.className = "muted"; meta.textContent = `${dateFmt(ev[T])} · ${ev.workplace || ""}`;
      card.append(title, meta);
      if (ev.photo_path) card.append(photoEl(ev.url, "Photo de " + label));
      if (ev.latitude != null && ev.longitude != null) {
        const loc = document.createElement("div"); loc.className = "muted";
        const acc = ev.location_accuracy != null ? ` (±${Math.round(ev.location_accuracy)} m)` : " (précision inconnue)";
        loc.textContent = `Position : ${Number(ev.latitude).toFixed(5)}, ${Number(ev.longitude).toFixed(5)}${acc}`;
        card.append(loc);
      } else if (ev.event_type === "ENTRY" || ev.event_type === "EXIT") {
        const loc = document.createElement("div"); loc.className = "muted"; loc.textContent = "Position non fournie"; card.append(loc);
      }
      box.append(card);
      adminRows.push({ agent: label, type: ev.event_type, date: dateFmt(ev[T]), workplace: ev.workplace || "",
        latitude: ev.latitude ?? "", longitude: ev.longitude ?? "", precision_m: ev.location_accuracy != null ? Math.round(ev.location_accuracy) : "" });
    }
    if (!adminRows.length) box.textContent = "Aucun événement trouvé.";
    $("#adminCount").textContent = total ? `${adminRows.length} événement(s) affiché(s) sur ${total}.` : "";
    $("#moreBtn").classList.toggle("hidden", adminRows.length >= total);
  }

  function reloadAdmin() { loadAdmin(true).catch(err); }
  $("#refreshBtn").onclick = reloadAdmin;
  $("#filterDate").onchange = reloadAdmin;
  $("#filterAgent").oninput = () => { clearTimeout(filterTimer); filterTimer = setTimeout(reloadAdmin, FILTER_DEBOUNCE_MS); };
  $("#moreBtn").onclick = () => { adminPage++; loadAdmin(false).catch(err); };

  // M7 : CSV conforme RFC 4180, protégé contre l'injection de formules, séparateur ; pour Excel FR.
  function csvCell(v) {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  $("#csvBtn").onclick = () => {
    if (adminRows.length < adminTotal) toast(`Export de ${adminRows.length} événements sur ${adminTotal}. Cliquez sur « Charger plus » pour tout exporter.`);
    const cols = ["agent", "type", "date", "workplace", "latitude", "longitude", "precision_m"];
    const csv = [cols.join(";"), ...adminRows.map(r => cols.map(k => csvCell(r[k])).join(";"))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
    a.download = "pointages" + ($("#filterDate").value ? "-" + $("#filterDate").value : "") + ".csv";
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  boot().catch(err);
})();
