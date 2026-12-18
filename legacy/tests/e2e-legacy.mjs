// End-to-end check of the step-0 fixes in a real Chrome against the local devstack.
import { chromium } from "playwright";
const BASE = "http://localhost:5500";
const results = []; const check = (name, ok, extra = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true,
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const ctx = await browser.newContext({ permissions: ["camera", "geolocation"], geolocation: { latitude: 45.7607, longitude: 4.8598, accuracy: 18 }, locale: "fr-FR", timezoneId: "Europe/Paris" });
const page = await ctx.newPage();
const errors = []; page.on("pageerror", e => errors.push(e.message)); page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
page.on("dialog", d => d.accept());
const notFound = []; page.on("response", r => { if (r.status() === 404) notFound.push(r.url()); });
const toastText = async () => (await page.locator("#toast").textContent()) || "";

// --- agent
await page.goto(BASE);
await page.fill("#email", "ouvrier@demo.local"); await page.fill("#password", "test1234"); await page.click("#loginBtn");
await page.waitForSelector("#agentView:not(.hidden)");
await page.waitForFunction(() => !document.querySelector("#myEvents").textContent.includes("Chargement"));
check("agent screen loads with history and photos placeholders", (await page.locator("#myEvents .listitem").count()) > 0);
check("entry enabled, exit disabled when no shift is open", !(await page.isDisabled("#entryBtn")) && await page.isDisabled("#exitBtn"));
// double tap on entry
await page.evaluate(() => { const b = document.querySelector("#entryBtn"); b.click(); b.click(); });
await page.waitForFunction(() => document.querySelector("#toast").textContent.length > 0, null, { timeout: 15000 });
await page.waitForFunction(() => document.querySelector("#shiftStatus").textContent.includes("actif depuis"), null, { timeout: 15000 });
check("entry recorded", (await toastText()).includes("Entrée enregistrée"), await toastText());
check("entry disabled and exit enabled after entry", await page.isDisabled("#entryBtn") && !(await page.isDisabled("#exitBtn")));
check("camera switched off after the punch", await page.evaluate(() => document.querySelector("#camera").srcObject === null));
check("hourly photo not yet due", await page.isDisabled("#hourlyBtn"));

// --- admin in a second context
const ctx2 = await browser.newContext({ locale: "fr-FR", timezoneId: "Europe/Paris", acceptDownloads: true });
const admin = await ctx2.newPage(); admin.on("pageerror", e => errors.push(e.message));
await admin.goto(BASE);
await admin.fill("#email", "admin@demo.local"); await admin.fill("#password", "test1234"); await admin.click("#loginBtn");
await admin.waitForSelector("#adminView:not(.hidden)");
await admin.waitForFunction(() => document.querySelector("#adminCount").textContent.length > 0, null, { timeout: 15000 });
const firstCard = await admin.locator("#adminEvents .listitem").first().textContent();
check("admin shows the new entry with real GPS accuracy (not ±0 m)", /Karim Ouvrier — ENTRY/.test(firstCard) && /±18 m/.test(firstCard), firstCard.replace(/\s+/g, " ").slice(0, 120));
const countText = await admin.locator("#adminCount").textContent();
check("admin shows how many events exist and pages them", /affiché\(s\) sur \d+/.test(countText), countText);
// fast typing: one result set, no duplicates
await admin.fill("#filterAgent", ""); await admin.type("#filterAgent", "karim", { delay: 30 });
await admin.waitForTimeout(1500);
const ids = await admin.locator("#adminEvents .listitem strong").allTextContents();
check("name filter: only Karim, no duplicated cards", ids.length > 0 && ids.every(t => t.startsWith("Karim")), `${ids.length} cards`);
// date filter: an early-morning local event must appear under its local date
await admin.fill("#filterAgent", "");
await admin.fill("#filterDate", "2026-12-02"); await admin.dispatchEvent("#filterDate", "change");
await admin.waitForFunction(() => { const m = [...document.querySelectorAll("#adminEvents .listitem .muted")].map(e => e.textContent).filter(t => t.includes("/"));
  return m.length > 0 && m.every(t => t.startsWith("02/12/2026")); }, null, { timeout: 15000 });
const dec2 = await admin.locator("#adminEvents .listitem .muted").allTextContents();
check("date filter returns that local day only", dec2.length > 0 && dec2.filter(t => t.includes("/")).every(t => t.startsWith("02/12/2026")), `${dec2.length} lines`);
const [dl] = await Promise.all([admin.waitForEvent("download"), admin.click("#csvBtn")]);
const csv = await (await import("node:fs")).promises.readFile(await dl.path(), "utf8");
check("CSV has accuracy column, local times and standard quoting", csv.split("\r\n")[0].endsWith(";precision_m") && csv.includes(process.env.LEGACY === "1" ? '"02/12/2026 08:00:00"' : '"02/12/2026 07:42:00"') && !csv.includes('\\"'), csv.split("\r\n").filter(l => l.includes("ENTRY")).join(" / "));

// --- agent exits
await page.click("#exitBtn");
await page.waitForFunction(() => document.querySelector("#shiftStatus").textContent.includes("Aucun pointage"), null, { timeout: 15000 });
check("exit recorded and shift closed", (await toastText()).includes("Sortie enregistrée"));

const realErrors = errors.filter(e => !(/404/.test(e) && notFound.every(u => u.endsWith("/favicon.ico"))));
check("no JavaScript errors in the console", realErrors.length === 0, realErrors.join(" | ") + " " + notFound.join(","));
await browser.close();
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`); process.exit(failed ? 1 : 0);
