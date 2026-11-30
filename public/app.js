/* Host Desk — front end. Plain JS, hash routes. Everything the server sends is text, never markup. */
{
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => { n = Number(n) || 0; return (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pad = (n) => String(n).padStart(2, "0");
const dParts = (ts) => { const [d, t = "00:00"] = String(ts || "").split("T"); const [y, m, dd] = d.split("-").map(Number); const [h, mi] = t.split(":").map(Number); return { y, m, dd, h, mi }; };
const fDate = (ts) => { if (!ts) return "—"; const p = dParts(ts); return new Date(p.y, p.m - 1, p.dd).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); };
const fDT = (ts) => { if (!ts) return "—"; const p = dParts(ts); return fDate(ts) + ", " + (((p.h + 11) % 12) + 1) + ":" + pad(p.mi) + " " + (p.h < 12 ? "AM" : "PM"); };
const fMonth = (m) => { const [y, mo] = m.split("-").map(Number); return new Date(y, mo - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" }); };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const statusPill = (s) => { const c = s === "Completed" ? "green" : s === "Booked" ? "blue" : s === "In-progress" ? "teal" : /cancel/i.test(s) ? "" : "amber"; return `<span class="pill ${c}">${esc(s)}</span>`; };
const invPill = (s) => `<span class="pill ${({ paid: "green", open: "amber", declined: "red", canceled: "" })[s] || ""}">${esc(({ paid: "Paid", open: "Open", declined: "Declined", canceled: "Canceled" })[s] || s)}</span>`;
const FEES = [["tripPrice", "Trip price"], ["boost", "Boost price"], ["discounts", "Discounts"], ["delivery", "Delivery"], ["excess", "Excess distance"], ["extras", "Extras"], ["addl", "Additional usage"], ["late", "Late fee"], ["cancelFee", "Cancellation fee"], ["cleaning", "Cleaning"], ["smoking", "Smoking"], ["improper", "Improper return fee"], ["airportFee", "Airport operations fee"], ["airportCredit", "Airport parking credit"], ["fines", "Fines"], ["gasReimb", "Gas reimbursement"], ["gasFee", "Gas fee"], ["tolls", "Tolls & tickets"], ["evOn", "On-trip EV charging"], ["evPost", "Post-trip EV charging"], ["otherFees", "Other fees"], ["salesTax", "Sales tax"]];
const PASS = [["tolls", "Tolls & tickets"], ["evOn", "On-trip EV charging"], ["evPost", "Post-trip EV charging"], ["extras", "Extras"], ["addl", "Additional usage"], ["late", "Late fee"], ["excess", "Excess distance"], ["cleaning", "Cleaning"], ["smoking", "Smoking"]];
const EV_HINT = { evOn: "Supercharging the guest used during the trip, paid back to you", evPost: "Flat fee for returning the car low on charge" };

let TOKEN = ""; try { TOKEN = localStorage.getItem("hd_token") || ""; } catch (e) {}
let ME = null, CACHE = {};
const can = (p) => !!ME && (ME.user.admin || (ME.user.perms || []).includes(p));
// Which permission opens each page. Settings is always open (for your own password).
const NEED = { overview: ["overview"], trips: ["trips"], tolls: ["tolls"], invoices: ["invoices", "invoiceEdit"], earnings: ["money"], shared: ["shared"], messages: ["messages"], settings: [] };
const pageOK = (r) => !NEED[r] || !NEED[r].length || NEED[r].some(can);
const GETS = new Map();
async function api(path, opts = {}) {
  const m = opts.method || "GET";
  if (m !== "GET") GETS.clear();
  else if (opts.fresh !== true && GETS.has(path)) { const c = GETS.get(path); if (Date.now() - c.t < 15000) return c.v; }
  const v = await apiRaw(path, opts);
  if (m === "GET") GETS.set(path, { t: Date.now(), v });
  return v;
}
async function apiRaw(path, opts = {}) {
  const r = await fetch(path, { method: opts.method || "GET", headers: { "Content-Type": "application/json", Authorization: "Bearer " + TOKEN }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !/^\/api\/(login|setup)/.test(path)) { showLogin(); throw new Error(j.error || "Please sign in."); }
  if (!r.ok) throw new Error(j.error || "Something went wrong.");
  return j;
}
function toast(t) { const el = $("toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), 2600); }
async function copy(text) { try { await navigator.clipboard.writeText(text); toast("Copied"); } catch (e) { toast("Couldn't copy — select the text instead"); } }
function download(name, rows) {
  const csv = rows.map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const lock = () => document.body.classList.toggle("locked", !$("modal").hidden || !$("drawer").hidden || !$("moreSheet").hidden);
function openModal(title, html) { $("mTitle").textContent = title; $("mBody").innerHTML = html; $("modal").hidden = false; lock(); }
function closeModal() { $("modal").hidden = true; lock(); }
function openDrawer(title, html) { $("dTitle").textContent = title; $("dBody").innerHTML = html; if ($("drawer").hidden) $("drawer").querySelector(".drawer-card").scrollTop = 0; $("drawer").hidden = false; lock(); }
function closeDrawer() { $("drawer").hidden = true; lock(); }
$("moreBtn").addEventListener("click", () => { $("moreSheet").hidden = false; lock(); });
$("moreSheet").addEventListener("click", () => { $("moreSheet").hidden = true; lock(); });
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-close]") || e.target === $("modal")) closeModal();
  if (e.target.closest("#drawer [data-close]") || e.target === $("drawer")) closeDrawer();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { if (!$("modal").hidden) closeModal(); else closeDrawer(); } });

/* ---------- login ---------- */
let SETUP = false;
async function showLogin() {
  $("shell").hidden = true; $("login").hidden = false;
  try { SETUP = (await (await fetch("/api/setup")).json()).needed; } catch (e) { SETUP = false; }
  $("lNameL").hidden = !SETUP;
  $("login").querySelector("p.muted").textContent = SETUP ? "First time here: enter your email and choose a password (8+ characters)." : "Sign in to manage your Turo trips.";
  $("login").querySelector("button").textContent = SETUP ? "Create my account" : "Sign in";
  $("lPass").autocomplete = SETUP ? "new-password" : "current-password";
}
$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("lErr").textContent = "";
  try { const r = await api(SETUP ? "/api/setup" : "/api/login", { method: "POST", body: { name: $("lName").value, email: $("lEmail").value, password: $("lPass").value } }); TOKEN = r.token; try { localStorage.setItem("hd_token", TOKEN); } catch (x) {} boot(); }
  catch (err) { $("lErr").textContent = err.message; }
});
$("logout2").addEventListener("click", () => $("logout").click());
$("logout").addEventListener("click", async () => { try { await api("/api/logout", { method: "POST" }); } catch (e) {} TOKEN = ""; try { localStorage.removeItem("hd_token"); } catch (x) {} showLogin(); });

async function boot() {
  if (!TOKEN) return showLogin();
  try { ME = await api("/api/me"); } catch (e) { return; }
  $("login").hidden = true; $("shell").hidden = false; $("who").textContent = ME.user.name;
  CACHE = {};
  document.querySelectorAll("#nav a,.tabbar a,.sheet-card a").forEach((a) => { if (a.dataset.r) a.hidden = !pageOK(a.dataset.r); });
  $("importBtn").hidden = !can("import");
  route();
}
window.addEventListener("hashchange", route);
const ROUTES = { overview: ["Overview", vOverview], trips: ["Trips", vTrips], tolls: ["Tolls", vTolls], invoices: ["Invoices", vInvoices], earnings: ["Earnings", vEarnings], shared: ["Shared car", vShared], messages: ["Messages", vMessages], settings: ["Settings", vSettings] };
async function route() {
  if ($("shell").hidden) return;
  let r = (location.hash || "#overview").slice(1).split("-")[0];
  if (!ROUTES[r]) r = "overview";
  if (!pageOK(r)) r = Object.keys(ROUTES).find(pageOK);
  const [title, fn] = ROUTES[r];
  $("pageTitle").textContent = title; document.title = title + " · Host Desk";
  const cur = r, more = ["earnings", "shared", "messages", "settings"].includes(cur);
  document.querySelectorAll("#nav a,.tabbar a,.sheet-card a").forEach((a) => a.classList.toggle("on", a.dataset.r === cur));
  $("moreBtn").classList.toggle("on", more);
  const changed = route.last !== cur; route.last = cur;
  const v = $("view"); const t = setTimeout(() => v.classList.add("busy"), 150);
  try { await fn(); } catch (e) { v.innerHTML = `<div class="note">${esc(e.message)}</div>`; }
  clearTimeout(t); v.classList.remove("busy");
  if (changed) window.scrollTo(0, 0);
}
// Phone card view: each cell gets its column name as a label; the first cell is the card title.
function labelTables(root = document) {
  root.querySelectorAll("table.cards").forEach((tb) => {
    const H = [...tb.querySelectorAll("thead th")].map((th) => th.textContent.trim());
    tb.querySelectorAll("tbody tr").forEach((tr) => [...tr.children].forEach((td, i) => { if (!td.dataset.l) td.dataset.l = H[i] || ""; if (i === 0) td.classList.add("first"); }));
  });
}
let labelQueued = false;
new MutationObserver(() => { if (labelQueued) return; labelQueued = true; requestAnimationFrame(() => { labelQueued = false; labelTables(); }); }).observe($("view"), { childList: true, subtree: true });

/* ---------- import ---------- */
$("importBtn").addEventListener("click", openImport);
function openImport() {
  openModal("Import files", `
    <p class="muted" style="margin-top:0">Drop each file in its box. Importing the same file again only adds what's new or changed.</p>
    <div class="grid">
      <label class="drop" id="dTuro"><strong>Turo earnings export (.csv)</strong><span class="muted small">Turo → Business → Earnings → Export</span><input type="file" accept=".csv" hidden data-kind="turo"></label>
      <label class="drop" id="dNtta"><strong>NTTA TollTag history (.xlsx)</strong><span class="muted small">NTTA account → Transaction history → Download</span><input type="file" accept=".xlsx" hidden data-kind="ntta"></label>
    </div><p id="impMsg" class="muted" style="margin-bottom:0"></p>`);
  for (const box of [$("dTuro"), $("dNtta")]) {
    const inp = box.querySelector("input");
    inp.addEventListener("change", () => inp.files[0] && doImport(inp.dataset.kind, inp.files[0]));
    ["dragover", "dragenter"].forEach((ev) => box.addEventListener(ev, (e) => { e.preventDefault(); box.classList.add("on"); }));
    ["dragleave", "drop"].forEach((ev) => box.addEventListener(ev, (e) => { e.preventDefault(); box.classList.remove("on"); }));
    box.addEventListener("drop", (e) => { const f = e.dataTransfer.files[0]; if (f) doImport(inp.dataset.kind, f); });
  }
}
async function doImport(kind, file) {
  const msg = $("impMsg"); msg.textContent = "Importing " + file.name + "…";
  try {
    const data = await new Promise((ok, no) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(",")[1]); fr.onerror = no; fr.readAsDataURL(file); });
    const r = await api("/api/import/" + kind, { method: "POST", body: { filename: file.name, data } });
    msg.textContent = kind === "turo" ? `${r.rows} trips read · ${r.changed} new or changed.` : `${r.rows} tolls read · ${r.added} new.`;
    toast("Import done"); route();
  } catch (e) { msg.textContent = e.message; }
}

/* ---------- overview ---------- */
async function vOverview() {
  const o = await api("/api/overview");
  const need = o.upcoming.filter((t) => !t.welcome_sent_at && t.status === "Booked");
  const tot = o.perCar.reduce((a, c) => a + c.month, 0), M = can("money");
  $("view").innerHTML = `
    <div class="grid cols-4">
      ${M ? `<div class="card kpi accent"><div class="lbl">${esc(fMonth(o.month))} earnings</div><div class="val">${money(tot)}</div><div class="sub">${o.perCar.reduce((a, c) => a + c.monthTrips, 0)} finished trips, ${o.perCar.length > 1 ? "all cars" : "this car"}</div></div>` : ""}
      ${o.perCar.map((c) => `<div class="card kpi"><div class="lbl">${esc(c.plate)} · ${esc(c.name || "")}${c.shared ? ' <span class="pill teal">Shared</span>' : ""}</div><div class="val">${M ? money(c.month) : c.monthTrips + " trips"}</div><div class="sub">${M ? `${c.monthTrips} trips this month · ${money(c.ytd)} this year` : `this month · ${c.ytdTrips} this year`}</div></div>`).join("")}
    </div>
    <div class="grid cols-2 section">
      ${can("messages") ? `<div class="card"><h2>Welcome messages to send <span class="pill ${need.length ? "amber" : "green"}">${need.length}</span></h2>
        ${need.length ? `<table><tbody>${need.map((t) => `<tr class="click" data-trip="${esc(t.res)}"><td><b>${esc(t.guest)}</b><div class="muted small">${esc(t.plate)} · ${esc(fDT(t.start_at))}</div></td><td class="num"><span class="link">Write</span></td></tr>`).join("")}</tbody></table>` : '<p class="muted">Every booked guest has their welcome message.</p>'}</div>` : ""}
      ${o.tolls ? `<div class="card"><h2>Tolls to invoice <a href="#tolls" class="small">See all</a></h2>
        <div class="big-amt" style="font-size:34px">${money(o.tolls.owed)}</div>
        <p class="muted" style="margin:4px 0 0">${o.tolls.count} finished trip${o.tolls.count === 1 ? "" : "s"} with tolls not invoiced yet.${o.tolls.soonest ? ` Soonest deadline: <b>${esc(o.tolls.soonest.guest)}</b>, ${esc(fDate(o.tolls.soonest.deadline))} (${o.tolls.soonest.daysLeft} days).` : ""}</p>
      </div>` : ""}
    </div>
    <div class="card section"><h2>Upcoming and current trips</h2>
      ${o.upcoming.length ? `<div class="tbl" style="box-shadow:none"><table class="cards"><thead><tr><th>Guest</th><th>Car</th><th>Starts</th><th class="hide-sm">Ends</th><th>Status</th><th>Welcome</th></tr></thead><tbody>${o.upcoming.map((t) => `<tr class="click" data-trip="${esc(t.res)}"><td><b>${esc(t.guest)}</b></td><td>${esc(t.plate)}</td><td>${esc(fDT(t.start_at))}</td><td class="hide-sm">${esc(fDT(t.end_at))}</td><td>${statusPill(t.status)}</td><td>${t.welcome_sent_at ? '<span class="pill green">Sent</span>' : '<span class="pill amber">Not sent</span>'}</td></tr>`).join("")}</tbody></table></div>` : '<p class="muted">No upcoming trips. Import the latest Turo export to update.</p>'}
    </div>
    <p class="muted small section">Daily Turo sync: ${o.imports["turo-sync"] ? esc(new Date(o.imports["turo-sync"]).toLocaleString()) : "not yet"} · Daily NTTA sync: ${o.imports["ntta-sync"] ? esc(new Date(o.imports["ntta-sync"]).toLocaleString()) : "not yet"} · Last monthly CSV: ${o.imports.turo ? esc(new Date(o.imports.turo).toLocaleString()) : "never"}</p>`;
}
document.addEventListener("click", (e) => { const r = e.target.closest("[data-trip]"); if (r && can("trips")) openTrip(r.dataset.trip); });

/* ---------- trips ---------- */
async function vTrips() {
  const { trips } = await api("/api/trips"); CACHE.trips = trips;
  const plates = [...new Set(trips.map((t) => t.plate).filter(Boolean))].sort(), M = can("money");
  $("view").innerHTML = `
    <div class="bar-actions"><input id="tQ" placeholder="Search guest or reservation #" class="grow" style="max-width:340px">
      <select id="tCar"><option value="">All cars</option>${plates.map((p) => `<option>${esc(p)}</option>`).join("")}</select>
      <select id="tSt"><option value="">All statuses</option><option>Booked</option><option>In-progress</option><option>Completed</option><option value="cancel">Cancelled</option></select></div>
    ${M ? `<div class="legend"><span class="pill tag-evon">On-trip EV charging</span><span class="pill tag-evpost">Post-trip EV charging</span><span class="pill tag-toll">Tolls</span><span class="muted small">are shown apart from the trip price on every trip.</span></div>` : ""}
    <div class="tbl"><table class="cards"><thead><tr><th>Guest</th><th>Car</th><th>Trip</th><th>Status</th>${M ? `<th class="num">Trip earnings</th><th class="num">On-trip EV</th><th class="num">Post-trip EV</th><th class="num hide-sm">Tolls</th><th class="num">Total earnings</th>` : ""}</tr></thead><tbody id="tBody"></tbody></table></div>`;
  const draw = () => {
    const q = $("tQ").value.trim().toLowerCase(), car = $("tCar").value, st = $("tSt").value;
    const L = trips.filter((t) => (!q || (t.guest + " " + t.res).toLowerCase().includes(q)) && (!car || t.plate === car) && (!st || (st === "cancel" ? /cancel/i.test(t.status) : t.status === st)));
    $("tBody").innerHTML = L.length ? L.map((t) => { const f = t.fees || {}; const base = r2(t.total - (f.evOn || 0) - (f.evPost || 0) - (f.tolls || 0));
      return `<tr class="click" data-trip="${esc(t.res)}"><td><b>${esc(t.guest)}</b><div class="muted small">${esc(t.plate)} · #${esc(t.res)}</div></td><td class="hide-sm">${esc(t.plate)}</td><td class="small">${esc(fDate(t.start_at))} –<br>${esc(fDate(t.end_at))}</td><td>${statusPill(t.status)}</td>${M ? `
      <td class="num">${money(base)}</td><td class="num ${f.evOn ? "ev-on" : "muted"}">${money(f.evOn)}</td><td class="num ${f.evPost ? "ev-post" : "muted"}">${money(f.evPost)}</td><td class="num hide-sm ${f.tolls ? "toll-c" : "muted"}">${money(f.tolls)}</td><td class="num"><b>${money(t.total)}</b></td>` : ""}</tr>`; }).join("")
      : `<tr><td colspan="9" class="empty">${trips.length ? "No trips match." : "No trips yet."}</td></tr>`;
  };
  ["tQ", "tCar", "tSt"].forEach((id) => $(id).addEventListener("input", draw)); draw();
}

async function openTrip(res) {
  openDrawer("Trip", '<p class="muted">Loading…</p>');
  const d = await api("/api/trips/" + encodeURIComponent(res)); const t = d.trip, f = t.fees || {};
  const lines = FEES.filter(([k]) => k === "evOn" || k === "evPost" || Number(f[k])).map(([k, l]) =>
    `<div class="line ${k === "evOn" ? "ev" : k === "evPost" ? "evp" : ""}"><span>${k === "evOn" ? `<span class="ev-on">${l}</span>` : k === "evPost" ? `<span class="ev-post">${l}</span>` : k === "tolls" ? `<span class="toll-c">${l}</span>` : l}${EV_HINT[k] ? `<span class="hint">${EV_HINT[k]}</span>` : ""}</span><span class="n">${money(f[k])}</span></div>`).join("");
  const tv = d.tolls;
  openDrawer(t.guest, `
    <div class="dsec"><div class="row-flex">${statusPill(t.status)}<span class="pill">${esc(t.plate)}</span><span class="muted small">Reservation #${esc(t.res)}</span></div>
      <p style="margin:10px 0 0"><b>${esc(fDT(t.start_at))}</b> → <b>${esc(fDT(t.end_at))}</b><br><span class="muted">📍 ${esc(t.pickup)}${t.miles ? ` · ${t.miles.toLocaleString()} miles` : ""}</span></p></div>
    ${can("money") ? `<div class="dsec card"><h3>Earnings breakdown (from Turo)</h3><div class="lines">${lines}<div class="line total"><span>Total earnings</span><span class="n">${money(t.total)}</span></div></div></div>` : ""}
    ${tv ? `<div class="dsec card"><h3>Tolls during this trip</h3>
      <div class="row-flex"><span>Tolls: <b class="toll-c">${money(tv.amount)}</b></span><span>Invoiced: <b>${money(tv.billed)}</b></span><span>Still to invoice: <b>${money(tv.owed)}</b></span>${tv.deadline ? `<span class="muted small">Invoice by ${esc(fDate(tv.deadline))}</span>` : ""}</div>
      ${tv.tolls && tv.tolls.length ? `<details style="margin-top:8px"><summary>${tv.tolls.length} tolls</summary><table><tbody>${tv.tolls.map((x) => `<tr><td class="small">${esc(fDT(x.at))}</td><td class="small">${esc(x.location)}</td><td class="num">${money(x.amount)}</td></tr>`).join("")}</tbody></table></details>` : '<p class="muted small" style="margin:6px 0 0">No tolls matched to this trip.</p>'}</div>` : ""}
    ${d.invoices ? `<div class="dsec card"><h3 style="display:flex;justify-content:space-between">Invoices sent ${can("invoiceEdit") ? '<button class="btn sm" type="button" id="dAddInv">Record invoice</button>' : ""}</h3>${invoiceList(d.invoices, d.items)}</div>` : ""}
    ${d.welcome ? `<div class="dsec card"><h3>Welcome message</h3><pre class="msg" id="dWel">${esc(d.welcome.text)}</pre>
      <div class="row-flex" style="margin-top:10px"><button class="btn primary" type="button" id="dCopyWel">Copy message</button>
      <label class="row-flex" style="font-weight:500;color:var(--ink)"><input type="checkbox" id="dSent" style="width:18px;min-height:18px" ${t.welcome_sent_at ? "checked" : ""}> Sent on Turo</label></div>
      <p class="muted small" style="margin:6px 0 0">Check the location and add a hotel or place name before sending. Child seat? Add the "Child Safety Seat:" line.</p></div>
    <div class="dsec card"><h3>Draft a reply</h3>${ME.ai ? `<textarea id="dGuestMsg" placeholder="Paste the guest's message"></textarea><div class="row-flex" style="margin-top:8px"><button class="btn" type="button" id="dDraft">Draft reply</button></div><pre class="msg" id="dDraftOut" hidden></pre><div class="row-flex" id="dDraftAct" hidden style="margin-top:8px"><button class="btn sm" type="button" id="dCopyDraft">Copy reply</button></div>` : '<p class="muted small">AI replies are off until ANTHROPIC_API_KEY is set on the server.</p>'}</div>` : ""}`);
  if (d.welcome) {
    $("dCopyWel").onclick = () => copy($("dWel").textContent);
    $("dSent").onchange = async (e) => { await api(`/api/trips/${t.res}/welcome`, { method: "POST", body: { sent: e.target.checked } }); toast(e.target.checked ? "Marked as sent" : "Marked as not sent"); };
  }
  if ($("dAddInv")) $("dAddInv").onclick = () => invoiceForm(null, { res: t.res, items: { tolls: tv && tv.owed > 0 ? tv.owed : "" } }, () => openTrip(t.res));
  $("dBody").querySelectorAll("[data-inv]").forEach((b) => b.onclick = () => invoiceForm(d.invoices.find((x) => String(x.id) === b.dataset.inv), null, () => openTrip(t.res)));
  if (d.welcome && ME.ai) {
    $("dDraft").onclick = async () => { const b = $("dDraft"); b.disabled = true; b.textContent = "Drafting…";
      try { const r = await api("/api/ai/draft", { method: "POST", body: { res: t.res, message: $("dGuestMsg").value } }); $("dDraftOut").textContent = r.draft; $("dDraftOut").hidden = false; $("dDraftAct").hidden = false; }
      catch (e) { toast(e.message); } b.disabled = false; b.textContent = "Draft reply"; };
    $("dCopyDraft").onclick = () => copy($("dDraftOut").textContent);
  }
}
function invoiceList(list, items) {
  if (!list.length) return '<p class="muted small" style="margin:0">No invoices recorded for this trip.</p>';
  return `<table><thead><tr><th>Invoice</th><th>Items</th><th class="num">Total</th><th>Status</th><th></th></tr></thead><tbody>${list.map((i) => `<tr><td class="small">${esc(i.invoice_no ? "#" + i.invoice_no : "—")}<div class="muted">${esc(fDate(i.sent_on))}</div></td><td class="small">${itemsText(i.items, items)}</td><td class="num"><b>${money(i.total)}</b></td><td>${invPill(i.status)}</td><td>${can("invoiceEdit") ? `<button class="link" type="button" data-inv="${i.id}">Edit</button>` : ""}</td></tr>`).join("")}</tbody></table>`;
}
function itemsText(it, labels) { return Object.entries(it || {}).map(([k, v]) => `<span class="${k === "evOn" ? "ev-on" : k === "evPost" ? "ev-post" : k === "tolls" ? "toll-c" : ""}">${esc(labels[k] || k)} ${money(v)}</span>`).join("<br>"); }

/* ---------- invoice form ---------- */
const INV_ITEMS = [["tolls", "Tolls"], ["evOn", "On-trip EV charging"], ["evPost", "Post-trip EV charging"], ["airportFee", "Airport permit fee"], ["excess", "Additional distance"], ["cleaning", "Cleaning"], ["late", "Late return"], ["other", "Other"]];
async function invoiceForm(inv, preset, after) {
  if (!CACHE.trips) CACHE.trips = (await api("/api/trips")).trips;
  const v = inv || { res: preset?.res || "", invoice_no: "", sent_on: today(), status: "open", items: preset?.items || {}, note: "" };
  const trips = CACHE.trips.filter((t) => !/cancel/i.test(t.status) || t.res === v.res);
  openModal(inv ? "Edit invoice" : "Record an invoice", `
    <p class="muted" style="margin-top:0">Record what you invoiced the guest on Turo, line by line. On-trip and post-trip EV charging are kept separate.</p>
    <div class="form-grid"><label style="grid-column:1/-1">Trip<select id="iRes"><option value="">Choose a trip…</option>${trips.map((t) => `<option value="${esc(t.res)}" ${t.res === v.res ? "selected" : ""}>${esc(t.guest)} · ${esc(t.plate)} · ${esc(fDate(t.start_at))} (#${esc(t.res)})</option>`).join("")}</select></label>
      <label>Turo invoice #<input id="iNo" value="${esc(v.invoice_no || "")}" placeholder="118332555"></label>
      <label>Sent on<input type="date" id="iSent" value="${esc(v.sent_on || "")}"></label>
      <label>Status<select id="iSt">${["open", "paid", "declined", "canceled"].map((s) => `<option value="${s}" ${v.status === s ? "selected" : ""}>${s[0].toUpperCase() + s.slice(1)}</option>`).join("")}</select></label>
      <label id="iPaidL">Paid on<input type="date" id="iPaid" value="${esc(v.paid_on || "")}"></label></div>
    <div class="lines" style="margin-top:14px">${INV_ITEMS.map(([k, l]) => `<div class="line ${k === "evOn" ? "ev" : k === "evPost" ? "evp" : ""}"><span class="${k === "evOn" ? "ev-on" : k === "evPost" ? "ev-post" : k === "tolls" ? "toll-c" : ""}">${l}${EV_HINT[k] ? `<span class="hint">${EV_HINT[k]}</span>` : ""}</span><input data-it="${k}" inputmode="decimal" style="width:130px;text-align:right" value="${v.items[k] ?? ""}" placeholder="0.00"></div>`).join("")}
      <div class="line total"><span>Invoice total</span><span class="n" id="iTot">$0.00</span></div></div>
    <label style="margin-top:12px">Note<input id="iNote" value="${esc(v.note || "")}"></label>
    <div class="row-flex" style="margin-top:16px;justify-content:space-between"><span>${inv ? '<button class="btn danger" type="button" id="iDel">Delete</button>' : ""}</span><span class="row-flex"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="button" id="iSave">Save invoice</button></span></div>
    <p class="err" id="iErr"></p>`);
  const items = () => Object.fromEntries([...document.querySelectorAll("[data-it]")].map((x) => [x.dataset.it, r2(x.value)]));
  const tot = () => { $("iTot").textContent = money(Object.values(items()).reduce((a, b) => a + b, 0)); $("iPaidL").style.display = $("iSt").value === "paid" ? "" : "none"; };
  document.querySelectorAll("[data-it]").forEach((x) => x.addEventListener("input", tot)); $("iSt").addEventListener("change", tot); tot();
  $("iSave").onclick = async () => {
    const body = { res: $("iRes").value, invoice_no: $("iNo").value.trim(), sent_on: $("iSent").value || null, status: $("iSt").value, paid_on: $("iPaid").value || null, items: items(), note: $("iNote").value.trim() };
    try { await api(inv ? "/api/invoices/" + inv.id : "/api/invoices", { method: inv ? "PUT" : "POST", body }); closeModal(); toast("Invoice saved"); after ? after() : route(); }
    catch (e) { $("iErr").textContent = e.message; }
  };
  if (inv) $("iDel").onclick = async () => { if ($("iDel").dataset.sure !== "1") { $("iDel").dataset.sure = "1"; $("iDel").textContent = "Click again to delete"; return; } await api("/api/invoices/" + inv.id, { method: "DELETE" }); closeModal(); toast("Invoice deleted"); after ? after() : route(); };
}

/* ---------- tolls ---------- */
async function vTolls() {
  const d = await api("/api/tolls");
  const owed = d.trips.filter((t) => t.owed > 0.004 && !t.inProgress).sort((a, b) => a.daysLeft - b.daysLeft);
  const prog = d.trips.filter((t) => t.inProgress), done = d.trips.filter((t) => t.owed <= 0.004 && !t.inProgress);
  const outsideSum = r2(d.outside.reduce((a, x) => a + x.amount, 0));
  const row = (t) => `<tr><td><b class="click" data-trip="${esc(t.res)}" style="cursor:pointer">${esc(t.guest)}</b><div class="muted small">${esc(t.plate)} · ${esc(fDate(t.start_at))} – ${esc(fDate(t.end_at))}</div></td>
    <td class="num">${t.tolls.length}</td><td class="num toll-c">${money(t.amount)}</td><td class="num">${money(t.billed)}</td><td class="num"><b>${money(t.owed)}</b></td>
    <td>${t.inProgress ? '<span class="pill teal">Trip in progress</span>' : t.owed > 0.004 ? `<span class="pill ${t.daysLeft <= 14 ? "red" : t.daysLeft <= 30 ? "amber" : ""}">${esc(fDate(t.deadline))} · ${t.daysLeft}d</span>` : t.owed < -0.004 && t.amount > 0 ? `<span class="pill red">Billed ${money(-t.owed)} too much</span>` : t.amount === 0 ? '<span class="pill green">Invoiced · not on TollTag</span>' : '<span class="pill green">Invoiced</span>'}</td>
    <td class="full"><div class="row-flex">${t.owed > 0.004 && !t.inProgress && can("invoiceEdit") ? `<button class="btn sm primary" type="button" data-bill="${esc(t.res)}">Record invoice</button>` : ""}<button class="btn sm" type="button" data-copyb="${esc(t.res)}">Copy list</button><button class="btn sm" type="button" data-csv="${esc(t.res)}">CSV</button></div></td></tr>`;
  const table = (L, empty) => L.length ? `<div class="tbl"><table class="cards"><thead><tr><th>Guest</th><th class="num">Tolls</th><th class="num">Amount</th><th class="num">Invoiced</th><th class="num">To invoice</th><th>Invoice by</th><th></th></tr></thead><tbody>${L.map(row).join("")}</tbody></table></div>` : `<p class="muted">${empty}</p>`;
  $("view").innerHTML = `
    <div class="grid cols-4"><div class="card kpi accent"><div class="lbl">To invoice</div><div class="val">${money(owed.reduce((a, t) => a + t.owed, 0))}</div><div class="sub">${owed.length} finished trips</div></div>
      <div class="card kpi"><div class="lbl">Trips in progress</div><div class="val">${money(prog.reduce((a, t) => a + t.amount, 0))}</div><div class="sub">Bill after they end</div></div>
      <div class="card kpi"><div class="lbl">Not during a trip</div><div class="val">${money(outsideSum)}</div><div class="sub">${d.outside.length} tolls (your own driving, deliveries)</div></div>
      <div class="card kpi"><div class="lbl">Latest toll on file</div><div class="val" style="font-size:20px">${esc(fDT(d.lastToll))}</div><div class="sub">Import the newest NTTA file to update</div></div></div>
    ${d.trips.some((t) => t.owed < -0.004 && t.amount > 0) ? `<div class="note section">Some guests were billed more in tolls than the TollTag shows for their trip. See "Already invoiced" below.</div>` : ""}
    <p class="muted small section">"Invoiced" uses the larger of the invoices you record here and the tolls Turo's export shows the guest paid. Turo gives you 90 days after a trip ends to invoice tolls. Tolls are matched to a trip by plate and by the time the car went through the gantry.</p>
    <h2 class="section" style="font-size:17px;margin-bottom:10px">To invoice</h2>${table(owed, "Nothing to invoice. 🎉".replace(" 🎉", ""))}
    ${prog.length ? `<h2 class="section" style="font-size:17px;margin-bottom:10px">Trips in progress</h2>${table(prog, "")}` : ""}
    <details class="section"><summary>Already invoiced (${done.length})</summary>${table(done, "None yet.")}</details>
    <details class="section"><summary>Tolls not during any trip (${d.outside.length} · ${money(outsideSum)})</summary>${d.outside.length ? `<div class="tbl"><table class="cards"><thead><tr><th>When</th><th>Plate</th><th>Location</th><th class="num">Amount</th></tr></thead><tbody>${d.outside.slice().reverse().map((x) => `<tr><td class="small">${esc(fDT(x.at))}</td><td>${esc(x.plate)}</td><td class="small">${esc(x.location)}</td><td class="num">${money(x.amount)}</td></tr>`).join("")}</tbody></table></div>` : ""}</details>`;
  const byRes = (r) => d.trips.find((t) => t.res === r);
  $("view").querySelectorAll("[data-bill]").forEach((b) => b.onclick = () => { const t = byRes(b.dataset.bill); invoiceForm(null, { res: t.res, items: { tolls: t.owed } }); });
  $("view").querySelectorAll("[data-copyb]").forEach((b) => b.onclick = () => { const t = byRes(b.dataset.copyb); copy(`Toll breakdown — ${t.guest}, reservation #${t.res}\n` + t.tolls.map((x) => `${fDT(x.at)} · ${x.location} · ${money(x.amount)}`).join("\n") + `\nTotal: ${money(t.amount)}`); });
  $("view").querySelectorAll("[data-csv]").forEach((b) => b.onclick = () => { const t = byRes(b.dataset.csv); download(`tolls-${t.guest.replace(/\W+/g, "-")}-${t.res}.csv`, [["Date & time", "Location", "Plate", "Transaction ID", "Amount"], ...t.tolls.map((x) => [fDT(x.at), x.location, x.plate, x.tid, x.amount.toFixed(2)]), ["", "", "", "Total", t.amount.toFixed(2)]]); });
}

/* ---------- invoices ---------- */
async function vInvoices() {
  const { invoices, items } = await api("/api/invoices");
  const sum = (k, L) => r2(L.reduce((a, i) => a + (Number(i.items[k]) || 0), 0));
  $("view").innerHTML = `
    <div class="bar-actions"><select id="vSt"><option value="">All statuses</option><option value="open">Open</option><option value="paid">Paid</option><option value="declined">Declined</option><option value="canceled">Canceled</option></select><span class="grow"></span>${can("invoiceEdit") ? '<button class="btn primary" type="button" id="vNew">Record invoice</button>' : ""}</div>
    <div class="grid cols-4" id="vKpi"></div>
    <div class="tbl section"><table class="cards"><thead><tr><th>Guest</th><th>Sent</th><th>Invoice #</th><th class="num">Tolls</th><th class="num">On-trip EV</th><th class="num">Post-trip EV</th><th class="num">Other</th><th class="num">Total</th><th>Status</th></tr></thead><tbody id="vBody"></tbody><tfoot id="vFoot"></tfoot></table></div>`;
  const draw = () => {
    const st = $("vSt").value, L = invoices.filter((i) => !st || i.status === st);
    const other = (i) => r2(i.total - (Number(i.items.tolls) || 0) - (Number(i.items.evOn) || 0) - (Number(i.items.evPost) || 0));
    const live = L.filter((i) => !["declined", "canceled"].includes(i.status));
    $("vKpi").innerHTML = `<div class="card kpi accent"><div class="lbl">Invoiced</div><div class="val">${money(live.reduce((a, i) => a + i.total, 0))}</div><div class="sub">${live.length} invoices</div></div>
      <div class="card kpi"><div class="lbl ev-on">On-trip EV charging</div><div class="val">${money(sum("evOn", live))}</div></div>
      <div class="card kpi"><div class="lbl ev-post">Post-trip EV charging</div><div class="val">${money(sum("evPost", live))}</div></div>
      <div class="card kpi"><div class="lbl">Open, waiting on guest</div><div class="val">${money(L.filter((i) => i.status === "open").reduce((a, i) => a + i.total, 0))}</div></div>`;
    $("vBody").innerHTML = L.length ? L.map((i) => `<tr class="click" data-invrow="${i.id}"><td><b>${esc(i.guest || "Trip #" + i.res)}</b><div class="muted small">${esc(i.plate || "")} · #${esc(i.res)}</div></td><td class="small">${esc(fDate(i.sent_on))}</td><td class="small">${esc(i.invoice_no || "—")}</td>
      <td class="num toll-c">${money(i.items.tolls)}</td><td class="num ev-on">${money(i.items.evOn)}</td><td class="num ev-post">${money(i.items.evPost)}</td><td class="num">${money(other(i))}</td><td class="num"><b>${money(i.total)}</b></td><td>${invPill(i.status)}</td></tr>`).join("")
      : `<tr><td colspan="9" class="empty">No invoices recorded yet. When you send a guest an invoice on Turo, record it here.</td></tr>`;
    $("vFoot").innerHTML = L.length ? `<tr><td colspan="3">Total (excluding declined and canceled)</td><td class="num">${money(sum("tolls", live))}</td><td class="num">${money(sum("evOn", live))}</td><td class="num">${money(sum("evPost", live))}</td><td class="num">${money(live.reduce((a, i) => a + other(i), 0))}</td><td class="num">${money(live.reduce((a, i) => a + i.total, 0))}</td><td></td></tr>` : "";
    if (can("invoiceEdit")) $("vBody").querySelectorAll("[data-invrow]").forEach((r) => r.onclick = () => invoiceForm(invoices.find((i) => String(i.id) === r.dataset.invrow)));
  };
  $("vSt").addEventListener("change", draw); if ($("vNew")) $("vNew").onclick = () => invoiceForm(null, null); draw();
}

/* ---------- earnings ---------- */
async function vEarnings() {
  const { cars, months } = await api("/api/earnings");
  $("view").innerHTML = `<div class="bar-actions"><select id="eCar"><option value="">All cars</option>${cars.map((c) => `<option value="${esc(c.plate)}">${esc(c.plate)} · ${esc(c.name || "")}</option>`).join("")}</select><span class="muted small">Trips count in the month they end. Total earnings are what Turo pays you, including charging and tolls guests paid back.</span></div>
    <div class="card"><h2>Total earnings by month</h2><div id="eChart"></div></div>
    <div class="tbl section"><table class="cards"><thead><tr><th>Month</th><th class="num">Trips</th><th class="num">Trip earnings</th><th class="num">On-trip EV</th><th class="num">Post-trip EV</th><th class="num">Tolls</th><th class="num hide-sm">Delivery</th><th class="num">Total earnings</th></tr></thead><tbody id="eBody"></tbody><tfoot id="eFoot"></tfoot></table></div>`;
  const draw = () => {
    const car = $("eCar").value;
    const rows = months.map((m) => { const cs = Object.entries(m.cars).filter(([p]) => !car || p === car).map(([, v]) => v);
      const s = (k) => r2(cs.reduce((a, c) => a + (c[k] || 0), 0)); return { month: m.month, trips: s("trips"), total: s("total"), evOn: s("evOn"), evPost: s("evPost"), tolls: s("tolls"), delivery: s("delivery") }; }).filter((r) => r.trips);
    const max = Math.max(1, ...rows.map((r) => r.total));
    $("eChart").innerHTML = rows.length ? rows.slice(0, 12).reverse().map((r) => `<div style="display:grid;grid-template-columns:110px minmax(0,1fr) 100px;gap:10px;align-items:center;margin:6px 0"><span class="small">${esc(fMonth(r.month))}</span>
      <div class="stack-bar" style="margin:0;height:14px"><span style="width:${((r.total - r.evOn - r.evPost - r.tolls) / max * 100).toFixed(1)}%;background:var(--brand)"></span><span style="width:${(r.evOn / max * 100).toFixed(1)}%;background:var(--evon)"></span><span style="width:${(r.evPost / max * 100).toFixed(1)}%;background:var(--evpost)"></span><span style="width:${(r.tolls / max * 100).toFixed(1)}%;background:var(--toll)"></span></div><span class="num small"><b>${money(r.total)}</b></span></div>`).join("") +
      `<div class="legend" style="margin-top:12px"><span class="pill teal">Trip earnings</span><span class="pill tag-evon">On-trip EV</span><span class="pill tag-evpost">Post-trip EV</span><span class="pill tag-toll">Tolls</span></div>` : '<p class="muted">No finished trips yet.</p>';
    $("eBody").innerHTML = rows.map((r) => `<tr><td>${esc(fMonth(r.month))}</td><td class="num">${r.trips}</td><td class="num">${money(r.total - r.evOn - r.evPost - r.tolls)}</td><td class="num ev-on">${money(r.evOn)}</td><td class="num ev-post">${money(r.evPost)}</td><td class="num toll-c">${money(r.tolls)}</td><td class="num hide-sm">${money(r.delivery)}</td><td class="num"><b>${money(r.total)}</b></td></tr>`).join("") || `<tr><td colspan="8" class="empty">No finished trips yet.</td></tr>`;
    const s = (k) => r2(rows.reduce((a, r) => a + r[k], 0));
    $("eFoot").innerHTML = rows.length ? `<tr><td>All months</td><td class="num">${s("trips")}</td><td class="num">${money(s("total") - s("evOn") - s("evPost") - s("tolls"))}</td><td class="num">${money(s("evOn"))}</td><td class="num">${money(s("evPost"))}</td><td class="num">${money(s("tolls"))}</td><td class="num hide-sm">${money(s("delivery"))}</td><td class="num">${money(s("total"))}</td></tr>` : "";
  };
  $("eCar").addEventListener("change", draw); draw();
}

/* ---------- shared car ---------- */
async function vShared() {
  const { cars } = await api("/api/cars"); const shared = cars.filter((c) => c.shared);
  if (!shared.length) { $("view").innerHTML = '<p class="muted">No shared car set up. Mark a car as shared in Settings.</p>'; return; }
  CACHE.splitCar ||= shared[0].plate;
  const d = await api("/api/split/" + encodeURIComponent(CACHE.splitCar)); const P = d.car.settings.partner || "Partner";
  if (!d.months.length) { $("view").innerHTML = '<p class="muted">No finished trips for this car yet.</p>'; return; }
  if (!CACHE.splitMonth || !d.months.find((m) => m.month === CACHE.splitMonth)) CACHE.splitMonth = d.months[0].month;
  const m = d.months.find((x) => x.month === CACHE.splitMonth);
  const L = (label, n, cls = "", hint = "") => `<div class="line ${cls}"><span>${label}${hint ? `<span class="hint">${hint}</span>` : ""}</span><span class="n">${n}</span></div>`;
  const parts = [["var(--evon)", m.evOn], ["var(--evpost)", m.evPost], ["var(--toll)", m.tolls], ["#9aa3ab", m.otherPass], ["#e8a87c", m.delivery], ["#c3c9ce", Math.max(0, m.exp)], ["var(--ink)", Math.max(0, m.half)], ["var(--brand)", Math.max(0, m.half)]];
  const ps = parts.reduce((a, p) => a + p[1], 0) || 1;
  $("view").innerHTML = `
    ${shared.length > 1 ? `<div class="bar-actions"><select id="sCar">${shared.map((c) => `<option ${c.plate === CACHE.splitCar ? "selected" : ""}>${esc(c.plate)}</option>`).join("")}</select></div>` : ""}
    <div class="chips">${d.months.map((x) => `<button class="chip ${x.month === m.month ? "on" : ""}" type="button" data-m="${esc(x.month)}">${esc(fMonth(x.month))}${x.paid ? " ✓" : ""}</button>`).join("")}</div>
    <div class="grid cols-2">
      <div class="card"><div class="muted">You send ${esc(P)} for ${esc(fMonth(m.month))}</div><div class="big-amt">${money(m.toPartner)}</div>
        <p class="muted small" style="margin:6px 0 12px">Her half (${money(m.half)}) plus ${money(m.expPartner)} in expenses she paid.</p>
        <label class="row-flex" style="font-weight:500;color:var(--ink)"><input type="checkbox" id="sPaid" style="width:18px;min-height:18px" ${m.paid ? "checked" : ""}> Paid${m.paid && m.paid_on ? " on " + esc(fDate(m.paid_on)) : ""}</label>
        <div class="stack-bar" title="Where the month's earnings went">${parts.map(([c, v]) => v > 0 ? `<span style="width:${(v / ps * 100).toFixed(2)}%;background:${c}"></span>` : "").join("")}</div>
        <p class="muted small" style="margin:0">${m.rows.length} trips · ${esc(d.car.plate)} · ${esc(d.car.name || "")}</p></div>
      <div class="card"><h2>How it's worked out</h2><div class="lines">
        ${L("Turo total earnings", money(m.total))}
        ${L('<span class="ev-on">− On-trip EV charging</span>', "−" + money(m.evOn), "ev", "Supercharging guests paid back. Goes to whoever paid for the charging, not split.")}
        ${L('<span class="ev-post">− Post-trip EV charging</span>', "−" + money(m.evPost), "evp", "Recharge fees guests paid back. Not split.")}
        ${L('<span class="toll-c">− Tolls</span>', "−" + money(m.tolls), "", "Paid back for tolls on the TollTag. Not split.")}
        ${m.otherPass ? L("− Other pass-through", "−" + money(m.otherPass)) : ""}
        ${L(`− Delivery share (${esc(d.car.settings.deliveryPct)}%)`, "−" + money(m.delivery))}
        ${L("<b>Left to split</b>", "<b>" + money(m.toSplit) + "</b>")}
        ${L("− Monthly expenses", "−" + money(m.exp), "", m.expenses.map((e) => `${esc(e.name)} ${money(e.amount)} (${e.paidBy === "partner" ? esc(P) : "you"})`).join(" · "))}
        ${L("Each half", money(m.half), "total")}
      </div></div></div>
    <div class="card section"><h2>Trips</h2><div class="tbl" style="box-shadow:none"><table class="cards"><thead><tr><th>Guest</th><th>Ends</th><th class="num">Total earnings</th><th class="num">On-trip EV</th><th class="num">Post-trip EV</th><th class="num">Tolls</th><th class="num hide-sm">Other pass-through</th><th class="num hide-sm">Delivery share</th><th class="num">To split</th></tr></thead>
      <tbody>${m.rows.map((r) => `<tr class="click" data-trip="${esc(r.res)}"><td><b>${esc(r.guest)}</b>${r.status !== "Completed" ? ` <span class="pill">${esc(r.status)}</span>` : ""}</td><td class="small">${esc(fDate(r.end_at))}</td><td class="num">${money(r.total)}</td><td class="num ev-on">${money(r.evOn)}</td><td class="num ev-post">${money(r.evPost)}</td><td class="num toll-c">${money(r.tolls)}</td><td class="num hide-sm">${money(r.otherPass)}</td><td class="num hide-sm">${money(r.delivery)}</td><td class="num"><b>${money(r.toSplit)}</b></td></tr>`).join("")}</tbody>
      <tfoot><tr><td colspan="2">Total</td><td class="num">${money(m.total)}</td><td class="num">${money(m.evOn)}</td><td class="num">${money(m.evPost)}</td><td class="num">${money(m.tolls)}</td><td class="num hide-sm">${money(m.otherPass)}</td><td class="num hide-sm">${money(m.delivery)}</td><td class="num">${money(m.toSplit)}</td></tr></tfoot></table></div></div>
    <div class="card section"><h2>Expenses for ${esc(fMonth(m.month))} <span class="muted small" style="font-weight:500">${m.customExpenses ? "Set for this month" : "Using the defaults from Settings"}</span></h2>
      <div id="sExp"></div><div class="row-flex"><button class="btn sm" type="button" id="sAdd">Add expense</button><button class="btn sm primary" type="button" id="sSave">Save for this month</button></div></div>`;
  let ex = m.expenses.map((e) => ({ ...e }));
  const drawEx = () => { $("sExp").innerHTML = ex.map((e, i) => `<div class="form-grid" style="grid-template-columns:minmax(0,2fr) minmax(0,1fr) minmax(0,1.3fr) 40px;margin-bottom:8px"><input data-ei="${i}" data-f="name" value="${esc(e.name)}" aria-label="Expense"><input data-ei="${i}" data-f="amount" inputmode="decimal" value="${esc(e.amount)}" aria-label="Amount"><select data-ei="${i}" data-f="paidBy" aria-label="Paid by"><option value="me" ${e.paidBy !== "partner" ? "selected" : ""}>You paid</option><option value="partner" ${e.paidBy === "partner" ? "selected" : ""}>${esc(P)} paid</option></select><button class="btn sm" type="button" data-erm="${i}" aria-label="Remove">×</button></div>`).join("");
    $("sExp").querySelectorAll("[data-ei]").forEach((x) => x.oninput = () => { ex[+x.dataset.ei][x.dataset.f] = x.dataset.f === "amount" ? r2(x.value) : x.value; });
    $("sExp").querySelectorAll("[data-erm]").forEach((x) => x.onclick = () => { ex.splice(+x.dataset.erm, 1); drawEx(); }); };
  drawEx();
  $("sAdd").onclick = () => { ex.push({ name: "", amount: 0, paidBy: "me" }); drawEx(); };
  $("sSave").onclick = async () => { await api(`/api/split/${d.car.plate}/${m.month}`, { method: "PUT", body: { expenses: ex } }); toast("Saved"); vShared(); };
  $("sPaid").onchange = async (e) => { await api(`/api/split/${d.car.plate}/${m.month}`, { method: "PUT", body: { paid: e.target.checked } }); toast(e.target.checked ? "Marked as paid" : "Marked as not paid"); vShared(); };
  $("view").querySelectorAll("[data-m]").forEach((b) => b.onclick = () => { CACHE.splitMonth = b.dataset.m; vShared(); });
  if ($("sCar")) $("sCar").onchange = (e) => { CACHE.splitCar = e.target.value; CACHE.splitMonth = null; vShared(); };
}

/* ---------- messages ---------- */
async function vMessages() {
  const { templates } = await api("/api/templates");
  if (!CACHE.trips) CACHE.trips = (await api("/api/trips")).trips;
  $("view").innerHTML = `
    <div class="grid cols-2">
      <div class="card"><h2>Draft a guest reply</h2>${ME.ai ? `
        <label>Trip (optional)<select id="mTrip"><option value="">No trip</option>${CACHE.trips.filter((t) => !/cancel/i.test(t.status)).slice(0, 60).map((t) => `<option value="${esc(t.res)}">${esc(t.guest)} · ${esc(fDate(t.start_at))} · ${esc(t.status)}</option>`).join("")}</select></label>
        <label style="margin-top:10px">Guest's message<textarea id="mMsg" placeholder="Paste what the guest wrote"></textarea></label>
        <div class="row-flex" style="margin-top:10px"><button class="btn primary" type="button" id="mGo">Draft reply</button></div>
        <pre class="msg" id="mOut" hidden style="margin-top:12px"></pre><div class="row-flex" id="mAct" hidden style="margin-top:8px"><button class="btn sm" type="button" id="mCopy">Copy reply</button></div>
        <p class="muted small">Drafts only. Nothing is sent: copy it into Turo messages. Refunds, discounts and policy changes are never promised.</p>` : '<p class="muted">AI replies are off until ANTHROPIC_API_KEY is set on the server.</p>'}</div>
      <div class="card"><h2>Saved messages <button class="btn sm" type="button" id="mNew">New saved reply</button></h2>
        <p class="muted small" style="margin-top:-4px">Use {name}, {start}, {end} and {address} in welcome templates; they fill in from the trip.</p>
        <div class="tbl" style="box-shadow:none"><table><tbody>${templates.map((t) => `<tr class="click" data-tpl="${esc(t.key)}"><td><b>${esc(t.title)}</b><div class="muted small">${esc(t.body.slice(0, 90))}…</div></td><td>${t.kind === "welcome" ? '<span class="pill teal">Welcome</span>' : '<span class="pill">Reply</span>'}</td></tr>`).join("")}</tbody></table></div></div>
    </div>`;
  const edit = (t) => {
    openModal(t ? "Edit saved message" : "New saved reply", `<label>Name<input id="tT" value="${esc(t ? t.title : "")}"></label><label style="margin-top:10px">Message<textarea id="tB" style="min-height:300px">${esc(t ? t.body : "")}</textarea></label>
      <div class="row-flex" style="margin-top:14px;justify-content:space-between"><span>${t && t.kind !== "welcome" ? '<button class="btn danger" type="button" id="tDel">Delete</button>' : ""}</span><span class="row-flex"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="button" id="tSave">Save</button></span></div><p class="err" id="tErr"></p>`);
    $("tSave").onclick = async () => { const key = t ? t.key : "reply_" + Date.now().toString(36); try { await api("/api/templates/" + key, { method: "PUT", body: { title: $("tT").value, body: $("tB").value, kind: t ? t.kind : "reply" } }); closeModal(); toast("Saved"); vMessages(); } catch (e) { $("tErr").textContent = e.message; } };
    if ($("tDel")) $("tDel").onclick = async () => { await api("/api/templates/" + t.key, { method: "DELETE" }); closeModal(); vMessages(); };
  };
  $("view").querySelectorAll("[data-tpl]").forEach((r) => r.onclick = () => edit(templates.find((t) => t.key === r.dataset.tpl)));
  $("mNew").onclick = () => edit(null);
  if (ME.ai) {
    $("mGo").onclick = async () => { const b = $("mGo"); b.disabled = true; b.textContent = "Drafting…";
      try { const r = await api("/api/ai/draft", { method: "POST", body: { res: $("mTrip").value || null, message: $("mMsg").value } }); $("mOut").textContent = r.draft; $("mOut").hidden = false; $("mAct").hidden = false; } catch (e) { toast(e.message); }
      b.disabled = false; b.textContent = "Draft reply"; };
    $("mCopy").onclick = () => copy($("mOut").textContent);
  }
}

/* ---------- settings ---------- */
async function vSettings() {
  const A = ME.user.admin;
  const [{ cars }, U] = await Promise.all([can("cars") || A ? api("/api/cars") : Promise.resolve({ cars: [] }), A ? api("/api/users") : Promise.resolve(null)]);
  const accessText = (u) => u.admin ? "Admin · everything" : `${u.cars ? (u.cars.length ? u.cars.join(", ") : "No cars") : "All cars"} · ${u.perms.length ? u.perms.map((p) => U.permList[p]).join(", ") : "No access yet"}`;
  $("view").innerHTML = `
    ${A ? `<div class="card"><h2>People <button class="btn sm primary" type="button" id="uNew">Add person</button></h2>
      <div class="tbl" style="box-shadow:none"><table class="cards"><thead><tr><th>Name</th><th>Access</th><th></th></tr></thead><tbody>${U.users.map((u) => `<tr class="click" data-user="${u.id}"><td><b>${esc(u.name)}</b>${u.id === ME.user.id ? ' <span class="pill">You</span>' : ""}<div class="muted small">${esc(u.email)}</div></td><td class="small">${u.admin ? '<span class="pill teal">Admin</span> ' : ""}${esc(u.admin ? "Everything" : accessText(u))}</td><td class="num"><span class="link">Edit</span></td></tr>`).join("")}</tbody></table></div></div>` : ""}
    ${can("cars") ? `<div class="card section"><h2>Cars</h2>${cars.map((c) => { const s = c.settings || {}; return `
      <div class="card" style="box-shadow:none;margin-bottom:12px" data-car="${esc(c.plate)}"><div class="form-grid">
        <label>Plate<input value="${esc(c.plate)}" disabled></label><label>Name<input data-k="name" value="${esc(c.name || "")}"></label>
        <label>Shared with someone<select data-k="shared"><option value="0" ${c.shared ? "" : "selected"}>No</option><option value="1" ${c.shared ? "selected" : ""}>Yes, split earnings</option></select></label>
        <label>Listed<select data-k="active"><option value="1" ${c.active ? "selected" : ""}>Active</option><option value="0" ${c.active ? "" : "selected"}>Hidden</option></select></label></div>
        ${c.shared ? `<div class="form-grid" style="margin-top:12px"><label>Shared with<input data-k="partner" value="${esc(s.partner || "")}"></label><label>Delivery share kept out of the split (%)<input data-k="deliveryPct" inputmode="decimal" value="${esc(s.deliveryPct ?? 0)}"></label></div>
        <p class="muted small" style="margin:12px 0 4px">Paid back to whoever covered the cost, not split:</p><div class="row-flex">${PASS.map(([k, l]) => `<label class="row-flex" style="font-weight:500;color:var(--ink)"><input type="checkbox" data-pt="${k}" style="width:18px;min-height:18px" ${(s.passThrough || []).includes(k) ? "checked" : ""}> ${esc(l)}</label>`).join("")}</div>
        <p class="muted small" style="margin:12px 0 4px">Default monthly expenses (one per line: name, amount, who paid — "me" or "partner"):</p><textarea data-k="expenses" style="min-height:90px">${esc((s.expenses || []).map((e) => `${e.name}, ${e.amount}, ${e.paidBy}`).join("\n"))}</textarea>` : ""}
        <div class="row-flex" style="margin-top:12px"><button class="btn sm primary" type="button" data-savecar="${esc(c.plate)}">Save</button></div></div>`; }).join("")}</div>` : ""}
    <div class="card section" style="max-width:520px"><h2>Your password</h2><input id="pw" type="password" placeholder="New password (8+ characters)" autocomplete="new-password"><div class="row-flex" style="margin-top:8px"><button class="btn sm" type="button" id="pwSave">Change password</button></div><p class="err" id="pwErr"></p></div>`;
  $("view").querySelectorAll("[data-savecar]").forEach((b) => b.onclick = async () => {
    const box = b.closest("[data-car]"), g = (k) => box.querySelector(`[data-k="${k}"]`), c = cars.find((x) => x.plate === box.dataset.car);
    const body = { name: g("name").value, shared: g("shared").value === "1", active: g("active").value === "1" };
    if (g("partner")) body.settings = { ...c.settings, partner: g("partner").value.trim(), deliveryPct: Number(g("deliveryPct").value) || 0, passThrough: [...box.querySelectorAll("[data-pt]:checked")].map((x) => x.dataset.pt),
      expenses: g("expenses").value.split("\n").map((l) => l.split(",").map((x) => x.trim())).filter((p) => p[0]).map(([name, amount, by]) => ({ name, amount: r2(amount), paidBy: /partner|sister|her/i.test(by || "") ? "partner" : "me" })) };
    try { await api("/api/cars/" + c.plate, { method: "PUT", body }); toast("Saved"); vSettings(); } catch (e) { toast(e.message); }
  });
  $("pwSave").onclick = async () => { try { await api("/api/me/password", { method: "POST", body: { password: $("pw").value } }); toast("Password changed"); $("pw").value = ""; } catch (e) { $("pwErr").textContent = e.message; } };
  if (A) {
    $("uNew").onclick = () => userForm(null, U.permList, cars);
    $("view").querySelectorAll("[data-user]").forEach((r) => r.onclick = () => userForm(U.users.find((u) => String(u.id) === r.dataset.user), U.permList, cars));
  }
}
// Groups for the permission checkboxes, so it reads like a job description.
const PERM_GROUPS = [["Pages", ["overview", "trips", "tolls", "invoices", "shared", "messages"]], ["Money", ["money"]], ["Can change", ["invoiceEdit", "import", "cars"]]];
function userForm(u, permList, cars) {
  const me = u && u.id === ME.user.id;
  const v = u || { name: "", email: "", admin: false, perms: ["overview", "trips"], cars: null };
  const box = (attr, val, on, label, hint = "") => `<label class="row-flex chk"><input type="checkbox" ${attr}="${esc(val)}" ${on ? "checked" : ""}><span>${esc(label)}${hint ? `<span class="hint">${esc(hint)}</span>` : ""}</span></label>`;
  openModal(u ? "Edit " + u.name : "Add a person", `
    <div class="form-grid"><label>Name<input id="uN" value="${esc(v.name)}"></label><label>Email<input id="uE" type="email" value="${esc(v.email)}" autocomplete="off"></label>
      <label>Access<select id="uR"><option value="member" ${v.admin ? "" : "selected"}>Limited: pick below</option><option value="admin" ${v.admin ? "selected" : ""}>Admin: everything, can manage people</option></select></label>
      <label>${u ? "New password (leave blank to keep)" : "Password (8+ characters)"}<input id="uP" type="password" autocomplete="new-password"></label></div>
    <div id="uLim" class="section">
      <h3 style="margin:0 0 6px">Cars</h3>
      ${box("id", "uAllCars", !v.cars, "All cars, including ones added later")}
      <div id="uCarList" class="perm-grid">${cars.map((c) => box("data-ucar", c.plate, v.cars ? v.cars.includes(c.plate) : true, `${c.plate} · ${c.name || ""}`)).join("")}</div>
      ${PERM_GROUPS.map(([g, keys]) => `<h3 style="margin:14px 0 6px">${g}</h3><div class="perm-grid">${keys.map((k) => box("data-uperm", k, v.admin || v.perms.includes(k), permList[k], k === "money" ? "Earnings page and dollar amounts on trips. Off = trips show dates and guests only." : k === "shared" ? "Also needs the car itself above." : "")).join("")}</div>`).join("")}
    </div>
    <div class="row-flex" style="margin-top:18px;justify-content:space-between"><span>${u && !me ? '<button class="btn danger" type="button" id="uDel">Remove person</button>' : ""}</span><span class="row-flex"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="button" id="uSave">${u ? "Save" : "Add person"}</button></span></div>
    <p class="err" id="uErr"></p>`);
  const sync = () => { $("uLim").hidden = $("uR").value === "admin"; $("uCarList").style.opacity = $("uAllCars").checked ? .45 : 1; document.querySelectorAll("[data-ucar]").forEach((x) => x.disabled = $("uAllCars").checked); };
  $("uR").onchange = sync; $("uAllCars").onchange = sync; sync();
  $("uSave").onclick = async () => {
    const body = { name: $("uN").value.trim(), email: $("uE").value.trim(), role: $("uR").value, password: $("uP").value || undefined,
      perms: [...document.querySelectorAll("[data-uperm]:checked")].map((x) => x.dataset.uperm),
      cars: $("uAllCars").checked ? null : [...document.querySelectorAll("[data-ucar]:checked")].map((x) => x.dataset.ucar) };
    try { await api(u ? "/api/users/" + u.id : "/api/users", { method: u ? "PUT" : "POST", body }); closeModal(); toast(u ? "Saved" : "Added"); if (me) { ME = await api("/api/me", { fresh: true }); boot(); } else vSettings(); }
    catch (e) { $("uErr").textContent = e.message; }
  };
  if ($("uDel")) $("uDel").onclick = async () => {
    const b = $("uDel"); if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = `Click again to remove ${u.name}`; return; }
    try { await api("/api/users/" + u.id, { method: "DELETE" }); closeModal(); toast("Removed"); vSettings(); } catch (e) { $("uErr").textContent = e.message; }
  };
}

boot();
}
