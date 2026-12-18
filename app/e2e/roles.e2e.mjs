// End-to-end tests of the new front end in a real Chrome, against the local devstack
// (real migrations, RLS and calculation engine). Run: node e2e/roles.e2e.mjs
// Needs: devstack running (devstack/start.sh) and `vite preview --port 4173`.
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.env.BASE || "http://localhost:4173";
const SHOTS = process.env.SHOTS || "e2e/screenshots";
fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (name, ok, extra = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + String(extra).slice(0, 160) : ""}`); };
const CHANTIER = { latitude: 45.7607, longitude: 4.8598, accuracy: 15 };
const SIEGE = { latitude: 45.7579, longitude: 4.8321, accuracy: 12 };
const FAR = { latitude: 45.80, longitude: 4.90, accuracy: 10 };

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true,
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const consoleErrors = [];
async function session(email, opts = {}) {
  const ctx = await browser.newContext({ permissions: ["camera", "geolocation"], geolocation: opts.geo ?? CHANTIER, locale: "fr-FR",
    timezoneId: "Europe/Paris", acceptDownloads: true, viewport: opts.mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", e => consoleErrors.push(`${email}: ${e.message}`));
  page.on("console", m => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) consoleErrors.push(`${email}: ${m.text()}`); });
  await page.goto(BASE);
  await page.getByLabel("Adresse e-mail").fill(email);
  await page.getByLabel("Mot de passe").fill("test1234");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await page.getByRole("button", { name: "Déconnexion" }).waitFor();
  return { ctx, page };
}
const toast = page => page.locator(".toast").last();
async function waitToast(page, re, timeout = 15000) {
  await page.locator(".toast", { hasText: re }).first().waitFor({ timeout });
  return page.locator(".toast", { hasText: re }).first().textContent();
}
async function confirmModal(page) { await page.getByRole("button", { name: "Confirmer" }).click(); }

try {
  // ------------------------------------------------------------------ site worker, mobile
  {
    const { ctx, page } = await session("ouvrier@demo.local", { mobile: true });
    await page.getByRole("link", { name: "Pointer" }).click();
    await page.getByText("Pas en service").waitFor();
    await page.screenshot({ path: `${SHOTS}/01-clock-mobile.png`, fullPage: true });
    await page.getByLabel("Lieu de travail").selectOption({ label: "Chantier Lyon Part-Dieu (Chantier)" });
    await page.getByRole("button", { name: "Pointer l'entrée" }).click();
    await confirmModal(page);
    check("worker: entry on site recorded", await waitToast(page, /Entrée enregistrée/));
    await page.getByText("En service", { exact: true }).waitFor();
    check("worker: no hourly check on this site, no photo button", (await page.getByRole("button", { name: "Photo de contrôle" }).count()) === 0);
    check("worker: camera off after punch", await page.evaluate(() => !document.querySelector("video").srcObject));
    await page.getByRole("button", { name: "Commencer une pause" }).click();
    await page.getByText("En pause", { exact: true }).waitFor();
    check("worker: break started", true);
    check("worker: exit still possible during break, entry hidden", (await page.getByRole("button", { name: "Pointer la sortie" }).count()) === 1 && (await page.getByRole("button", { name: "Pointer l'entrée" }).count()) === 0);
    await page.getByRole("button", { name: "Reprendre le travail" }).click();
    await page.getByText("En service", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Partir en déplacement" }).click();
    await page.getByText("En déplacement", { exact: true }).waitFor();
    await ctx.setGeolocation(SIEGE);
    await page.getByLabel("Nouveau site").selectOption({ label: "Siège Lyon" });
    await page.getByRole("button", { name: "Valider" }).click();
    await waitToast(page, /Arrivée sur un site enregistrée/);
    await page.getByText("Siège Lyon").first().waitFor();
    check("worker: moved to a second site inside its zone, same shift", (await page.locator(".clock .muted").first().textContent()).includes("Siège Lyon"));
    await page.getByRole("button", { name: "Pointer la sortie" }).click();
    await confirmModal(page);
    check("worker: exit recorded", await waitToast(page, /Sortie enregistrée/));
    await page.getByText("Pas en service").waitFor();

    // My hours: the day just worked, then a correction request for the forgotten exit of Dec 15
    await page.getByRole("link", { name: "Mes heures" }).click();
    await page.locator("table.table").waitFor();
    await page.screenshot({ path: `${SHOTS}/02-my-hours-mobile.png`, fullPage: true });
    const rows = await page.locator("table.table tbody tr").allTextContents();
    check("worker: month table lists every day", rows.length >= 28, `${rows.length} rows`);
    const dec15 = page.locator("table.table tbody tr", { hasText: "15/12" });
    check("worker: day with forgotten exit shows 'Pointage manquant'", (await dec15.textContent()).includes("Pointage manquant"));
    check("worker: day without any punch shows 'Aucun pointage', not absence", (await page.locator("table.table tbody tr", { hasText: "09/12" }).textContent()).includes("Aucun pointage"));
    await dec15.click();
    await page.getByRole("button", { name: "Ajouter un pointage oublié" }).click();
    await page.getByLabel("Type").selectOption("EXIT");
    await page.getByLabel("Heure réelle").fill("16:30");
    await page.getByLabel("Motif (obligatoire)").fill("Oubli de badge en partant");
    await page.getByRole("button", { name: "Envoyer la demande" }).click();
    check("worker: correction request sent", await waitToast(page, /Demande de correction envoyée/));
    await page.goto(`${BASE}/admin/sites`);
    await page.waitForURL(/\/pointage$/);
    check("worker: admin page not reachable (redirected)", true);
    await ctx.close();
  }

  // ------------------------------------------------------------------ geofence enforced
  {
    const { ctx, page } = await session("bureau@demo.local", { geo: FAR });
    await page.getByRole("link", { name: "Pointer" }).click();
    await page.getByRole("button", { name: "Pointer l'entrée" }).click();
    await confirmModal(page);
    const t = await waitToast(page, /hors de la zone/);
    check("office: entry outside an enforced zone is refused with distance", /\d+ m/.test(t), t);
    check("office: still not in service", await page.getByText("Pas en service").isVisible());
    await ctx.close();
  }

  // ------------------------------------------------------------------ remote worker offline
  {
    const { ctx, page } = await session("teletravail@demo.local");
    await page.getByRole("link", { name: "Pointer" }).click();
    await page.getByLabel("Lieu de travail").selectOption({ label: "Télétravail (Télétravail)" });
    await ctx.setOffline(true);
    await page.getByRole("button", { name: "Pointer l'entrée" }).click();
    await confirmModal(page);
    check("remote: entry while offline is kept on the device", await waitToast(page, /gardé sur l'appareil/));
    await page.getByText("En attente d'envoi (1)").waitFor();
    await ctx.setOffline(false);
    check("remote: queued entry sent when the network is back", await waitToast(page, /hors ligne envoyé/, 20000));
    await page.getByText("En service", { exact: true }).waitFor();
    check("remote: now in service, queue empty", (await page.getByText("En attente d'envoi").count()) === 0);
    await ctx.close();
  }

  // ------------------------------------------------------------------ team leader: sees team, cannot approve
  {
    const { ctx, page } = await session("chef.equipe@demo.local");
    await page.getByRole("heading", { name: "Aujourd'hui" }).waitFor();
    await page.locator("table.table").waitFor();
    const team = await page.locator("table.table").textContent();
    check("team leader: dashboard shows own team member", team.includes("Karim Ouvrier"));
    check("team leader: dashboard does not show other departments", !team.includes("Julie Bureau"));
    await page.getByRole("link", { name: "Validations" }).click();
    await page.getByText("Oubli de badge en partant").waitFor();
    await page.getByRole("button", { name: "Valider" }).first().click();
    const t = await waitToast(page, /ne pouvez pas|non autoris/i);
    check("team leader: cannot approve while the policy does not allow it", t, t);
    await ctx.close();
  }

  // ------------------------------------------------------------------ HR + admin: approvals and concurrent decision
  {
    const hr = await session("rh@demo.local");
    const ad = await session("admin@demo.local");
    for (const s of [hr, ad]) { await s.page.getByRole("link", { name: "Validations" }).click(); await s.page.getByText("Oubli de badge en partant").waitFor(); }
    await hr.page.getByRole("button", { name: "Valider" }).first().click();
    check("HR: correction approved", await waitToast(hr.page, /Demande validée/));
    await ad.page.getByRole("button", { name: "Refuser" }).first().click();
    const t = await waitToast(ad.page, /modifiée par quelqu'un d'autre|déjà été traitée/);
    check("admin: second decision on the same request is refused (no silent overwrite)", t, t);
    check("admin: list reloads and the request is gone", await ad.page.getByText("Oubli de badge en partant").count() === 0);

    // Employee detail now shows Dec 15 complete
    await hr.page.goto(`${BASE}/employes/00000000-0000-0000-0000-0000000000e1?mois=2026-12`);
    await hr.page.locator("table.table").waitFor();
    const d15 = await hr.page.locator("table.table tbody tr", { hasText: "15/12" }).textContent();
    check("HR: corrected day is now 'Travaillé'", d15.includes("Travaillé"), d15);
    await hr.page.locator("table.table tbody tr", { hasText: "09/12" }).click();
    await hr.page.getByRole("button", { name: "Absence injustifiée" }).click();
    await waitToast(hr.page, /Journée mise à jour/);
    await hr.page.locator("table.table tbody tr", { hasText: "09/12" }).getByText("Absence injustifiée").waitFor();
    check("HR: day without punch qualified as unjustified absence", true);
    await hr.page.screenshot({ path: `${SHOTS}/03-employee-month.png`, fullPage: true });

    // Reports: same numbers as the employee page
    const empWorked = await hr.page.locator(".stat", { hasText: "Heures travaillées" }).locator(".stat-value").textContent();
    await hr.page.getByRole("link", { name: "Rapports" }).click();
    await hr.page.locator("table.table").waitFor();
    await hr.page.getByRole("button", { name: "Mois précédent" }).click(); await hr.page.getByRole("button", { name: "Mois suivant" }).click();
    await hr.page.locator("table.table tbody tr", { hasText: "Karim Ouvrier" }).waitFor();
    const repRow = await hr.page.locator("table.table tbody tr", { hasText: "Karim Ouvrier" }).textContent();
    check("reports: worked hours identical to the employee page", repRow.includes(empWorked), `${empWorked} in ${repRow}`);
    await hr.page.screenshot({ path: `${SHOTS}/04-reports.png`, fullPage: true });
    const [dl] = await Promise.all([hr.page.waitForEvent("download"), hr.page.getByRole("button", { name: "Exporter le récapitulatif (CSV)" }).click()]);
    const csv = fs.readFileSync(await dl.path(), "utf8");
    check("reports: CSV export with decimal hours", csv.startsWith("\ufeff\"Employé\"") && /"Karim Ouvrier";"E001"/.test(csv), csv.split("\r\n")[1]);
    await hr.page.getByRole("tab", { name: "Par site" }).click();
    await hr.page.locator("table.table", { hasText: "Chantier Lyon Part-Dieu" }).waitFor();
    check("reports: hours by site", true);

    // Admin: create a site, an employee, give a role, change a rule, lock a period, read the audit log
    const a = ad.page;
    await a.getByRole("link", { name: "Sites" }).click();
    await a.getByRole("button", { name: "Ajouter un site" }).click();
    await a.getByLabel("Nom").fill("Chantier Villeurbanne");
    await a.getByLabel("Latitude").fill("45.7719"); await a.getByLabel("Longitude").fill("4.8902");
    await a.getByLabel("Contrôle de la zone").selectOption("enforce");
    await a.getByRole("button", { name: "Enregistrer" }).click();
    await waitToast(a, /Site enregistré/);
    check("admin: site created", await a.getByRole("cell", { name: /Chantier Villeurbanne/ }).isVisible());
    await a.getByRole("link", { name: "Employés" }).click();
    await a.getByRole("button", { name: "Ajouter un employé" }).click();
    await a.getByLabel("E-mail").fill("nouveau@demo.local"); await a.getByLabel("Nom complet").fill("Nina Nouvelle");
    await a.getByRole("button", { name: "Créer le compte" }).click();
    check("admin: employee account created through the server function", await waitToast(a, /Employé ajouté/));
    await a.getByRole("button", { name: "Fermer" }).click();
    await a.locator("tr", { hasText: "Nina Nouvelle" }).getByRole("button", { name: "Modifier" }).click();
    await a.getByLabel("Site à affecter").selectOption({ label: "Chantier Villeurbanne" });
    await a.getByRole("button", { name: "Affecter" }).click();
    await waitToast(a, /Lieu ajouté/);
    await a.getByLabel("Rôle").selectOption("site_manager");
    await a.getByLabel("Site", { exact: true }).selectOption({ label: "Chantier Villeurbanne" });
    await a.getByRole("button", { name: "Ajouter", exact: true }).click();
    check("admin: site manager role granted", await waitToast(a, /Rôle ajouté/));
    await a.getByRole("button", { name: "Fermer" }).click();
    await a.getByRole("link", { name: "Règles" }).click();
    await a.getByLabel("Tolérance de retard (min)").fill("10");
    await a.getByLabel("Motif du changement").fill("Accord d'entreprise 2027");
    await a.getByLabel("Applicable à partir du").fill("2027-01-01");
    await a.getByRole("button", { name: "Enregistrer une nouvelle version" }).click();
    check("admin: new rule version saved for a future date", await waitToast(a, /Nouvelle version enregistrée/));
    await a.getByRole("link", { name: "Clôtures" }).click();
    await a.getByLabel("Du", { exact: true }).fill("2026-11-01"); await a.getByLabel("Au", { exact: true }).fill("2026-11-30");
    await a.getByRole("button", { name: "Clôturer" }).click(); await confirmModal(a);
    check("admin: November locked", await waitToast(a, /Période clôturée/));
    await a.getByRole("link", { name: "Journal" }).click();
    await a.locator("table.table").waitFor();
    const log = await a.locator("table.table").textContent();
    check("audit log: decisions and changes are traced with their author", log.includes("Claire RH") && log.includes("Corrections"), log.slice(0, 120));
    await hr.ctx.close(); await ad.ctx.close();
  }
} catch (e) {
  check("unexpected failure", false, e.message.split("\n")[0] + " " + (e.stack || "").split("\n").find(l => l.includes("roles.e2e")));
  for (const [i, c] of browser.contexts().entries()) for (const pg of c.pages()) {
    await pg.screenshot({ path: `${SHOTS}/fail-${i}.png`, fullPage: true }).catch(() => {});
    console.log(`--- context ${i} ${pg.url()}\n` + (await pg.locator("body").innerText().catch(() => "")).slice(0, 800));
  }
}
check("no JavaScript errors in any session", consoleErrors.length === 0, consoleErrors.join(" | "));
await browser.close();
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
