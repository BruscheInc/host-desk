/**
 * Host Desk — Jose's Turo hosting desk.
 * Trips and earnings per car (from Turo's earnings export), tolls matched to trips (from the NTTA TollTag export),
 * welcome messages in Jose's format, the shared-car split with his sister, and Claude-drafted guest replies.
 * `node server.js` migrates the database and serves the app. Times are Central (America/Chicago), stored without a zone.
 */
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const { Pool, types } = require("pg");
// Keep TIMESTAMP (no zone) values as the local Central clock text Turo and NTTA gave us.
types.setTypeParser(1114, (v) => v.replace(" ", "T").slice(0, 19));
types.setTypeParser(1082, (v) => v);
const { parseTuroEarnings, parseNttaXlsx } = require("./lib/parse");
const W = require("./lib/welcome");

const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: /railway\.internal|localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) || process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: false } }) : null;
const db = (q, p) => { if (!pool) throw new Error("DATABASE_URL is not set."); return pool.query(q, p); };
const r2 = (n) => { if (typeof n === "string") { const neg = /^\s*\(|^\s*-/.test(n); n = (neg ? -1 : 1) * Number(n.replace(/[^0-9.]/g, "")); } return Math.round((Number(n) || 0) * 100) / 100; };
const TOLL_DEADLINE_DAYS = 90;

async function migrate() {
  await db(`CREATE TABLE IF NOT EXISTS hk_users (id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'admin', created_at TIMESTAMPTZ DEFAULT now())`);
  await db(`CREATE TABLE IF NOT EXISTS hk_sessions (token TEXT PRIMARY KEY, user_id INT NOT NULL, expires_at TIMESTAMPTZ NOT NULL)`);
  await db(`CREATE TABLE IF NOT EXISTS hk_cars (plate TEXT PRIMARY KEY, name TEXT, shared BOOLEAN NOT NULL DEFAULT false, settings JSONB NOT NULL DEFAULT '{}', active BOOLEAN NOT NULL DEFAULT true)`);
  await db(`CREATE TABLE IF NOT EXISTS hk_trips (res TEXT PRIMARY KEY, guest TEXT, plate TEXT, vehicle TEXT, start_at TIMESTAMP, end_at TIMESTAMP, pickup TEXT, ret TEXT, status TEXT, days INT, miles INT, total NUMERIC(10,2), fees JSONB NOT NULL DEFAULT '{}',
    welcome_sent_at TIMESTAMPTZ, welcome_note TEXT, updated_at TIMESTAMPTZ DEFAULT now())`);
  await db(`CREATE TABLE IF NOT EXISTS hk_tolls (tid TEXT PRIMARY KEY, plate TEXT, at TIMESTAMP, location TEXT, amount NUMERIC(8,2), posted TIMESTAMP, imported_at TIMESTAMPTZ DEFAULT now())`);
  await db(`CREATE INDEX IF NOT EXISTS hk_tolls_plate_at ON hk_tolls (plate, at)`);
  // Invoices sent to guests through Turo, with their line items, so every charge is on record.
  await db(`CREATE TABLE IF NOT EXISTS hk_invoices (id SERIAL PRIMARY KEY, res TEXT NOT NULL, invoice_no TEXT, sent_on DATE, status TEXT NOT NULL DEFAULT 'open',
    items JSONB NOT NULL DEFAULT '{}', total NUMERIC(10,2) NOT NULL DEFAULT 0, paid_on DATE, note TEXT, created_by TEXT, created_at TIMESTAMPTZ DEFAULT now())`);
  await db(`CREATE INDEX IF NOT EXISTS hk_invoices_res ON hk_invoices (res)`);
  await db(`CREATE UNIQUE INDEX IF NOT EXISTS hk_invoices_no ON hk_invoices (invoice_no) WHERE invoice_no IS NOT NULL`);
  await db(`ALTER TABLE hk_invoices ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual'`);
  await db(`ALTER TABLE hk_trips ADD COLUMN IF NOT EXISTS synced_at TIMESTAMPTZ`);
  // Permissions: admins see everything and manage people. Everyone else gets the features in perms, on the cars in cars (null = all cars).
  await db(`ALTER TABLE hk_users ADD COLUMN IF NOT EXISTS perms JSONB NOT NULL DEFAULT '[]'`);
  await db(`ALTER TABLE hk_users ADD COLUMN IF NOT EXISTS cars JSONB`);
  // Repair: an early sync read some finished trips' dates a year ahead (Turo hides the year). A finished trip can't be in the future.
  await db(`UPDATE hk_trips SET start_at=start_at - interval '1 year', end_at=end_at - interval '1 year'
    WHERE (status = 'Completed' AND start_at > now() + interval '2 days') OR (status ILIKE '%cancel%' AND start_at > now() + interval '150 days')`);
  await db(`CREATE TABLE IF NOT EXISTS hk_templates (key TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'reply', updated_at TIMESTAMPTZ DEFAULT now())`);
  await db(`CREATE TABLE IF NOT EXISTS hk_split_months (plate TEXT NOT NULL, month TEXT NOT NULL, expenses JSONB, paid BOOLEAN NOT NULL DEFAULT false, paid_on DATE, note TEXT, PRIMARY KEY (plate, month))`);
  await db(`CREATE TABLE IF NOT EXISTS hk_imports (id SERIAL PRIMARY KEY, kind TEXT, filename TEXT, rows INT, changed INT, by_user TEXT, at TIMESTAMPTZ DEFAULT now())`);
  const titles = { welcome_home: "Welcome — pickup at home", welcome_delivery: "Welcome — delivery to an address", welcome_dfw: "Welcome — DFW airport" };
  for (const [k, body] of Object.entries(W.DEFAULTS))
    await db(`INSERT INTO hk_templates (key,title,body,kind) VALUES ($1,$2,$3,'welcome') ON CONFLICT (key) DO NOTHING`, [k, titles[k], body]);
  // The shared car, set up the way Jose's spreadsheet splits it.
  await db(`INSERT INTO hk_cars (plate,name,shared,settings) VALUES ('YKL6952','2021 Model Y',true,$1) ON CONFLICT (plate) DO NOTHING`, [JSON.stringify({
    partner: "Sister", deliveryPct: 25, passThrough: ["tolls", "evOn", "evPost", "extras", "addl", "late"],
    expenses: [{ name: "Car payment", amount: 538, paidBy: "partner" }, { name: "Insurance", amount: 107, paidBy: "me" }, { name: "Car wash", amount: 29, paidBy: "me" }],
  })]);
  await db(`INSERT INTO hk_cars (plate,name) VALUES ('VTF9175','2022 Model Y'),('VTG3424','2022 Model Y') ON CONFLICT (plate) DO NOTHING`);
  // First login: ADMIN_EMAIL / ADMIN_PASSWORD create the first user when there are none.
  const n = (await db(`SELECT count(*)::int AS n FROM hk_users`)).rows[0].n;
  if (!n && process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) await createUser(process.env.ADMIN_NAME || "Jose", process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);
}

/* ---------- auth ---------- */
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 64).toString("hex");
async function createUser(name, email, pw, role = "admin") {
  if (String(pw || "").length < 8) throw new Error("Password must be at least 8 characters.");
  const salt = crypto.randomBytes(16).toString("hex");
  return (await db(`INSERT INTO hk_users (name,email,salt,hash,role) VALUES ($1,lower($2),$3,$4,$5) RETURNING id,name,email,role`, [name, email, salt, hashPw(pw, salt), role])).rows[0];
}
const tokenOf = (req) => String(req.headers.authorization || "").replace(/^Bearer /i, "");
async function userOf(req) {
  const t = tokenOf(req); if (!t) return null;
  const u = (await db(`SELECT u.id,u.name,u.email,u.role,u.perms,u.cars FROM hk_sessions s JOIN hk_users u ON u.id=s.user_id WHERE s.token=$1 AND s.expires_at>now()`, [t])).rows[0];
  return u ? withAccess(u) : null;
}
// What each permission opens. Admin = all of these plus managing people.
const PERMS = { overview: "Overview", trips: "Trips", money: "See earnings and money amounts", tolls: "Tolls", invoices: "See invoices", invoiceEdit: "Record and edit invoices",
  shared: "Shared car split", messages: "Messages and welcome texts", import: "Import files", cars: "Edit car settings" };
function withAccess(u) {
  const admin = u.role === "admin";
  const perms = admin ? Object.keys(PERMS) : (Array.isArray(u.perms) ? u.perms.filter((p) => PERMS[p]) : []);
  const cars = admin || !Array.isArray(u.cars) ? null : u.cars.map(String);
  return { id: u.id, name: u.name, email: u.email, role: admin ? "admin" : "member", admin, perms, cars };
}
const can = (u, p) => !!u && (u.admin || u.perms.includes(p));
const carOK = (u, plate) => !u || !u.cars || u.cars.includes(String(plate || ""));
const deny = (msg = "You don't have access to this.") => Object.assign(new Error(msg), { status: 403 });
const need = (u, ...ps) => { if (!ps.some((p) => can(u, p))) throw deny(); };
// Trips without money for people who can't see earnings.
const tripOut = (u, t) => can(u, "money") ? t : { ...t, total: null, fees: {} };
const wrap = (fn) => async (req, res) => {
  try {
    req.user = await userOf(req);
    if (!req.user) return res.status(401).json({ error: "Please sign in." });
    await fn(req, res);
  } catch (e) { console.error(e); res.status(e.status || 400).json({ error: e.message || "Something went wrong." }); }
};

// The daily sync run authenticates with SYNC_KEY (only the /api/sync routes accept it).
const syncWrap = (fn) => async (req, res) => {
  const k = String(req.headers["x-sync-key"] || "");
  if (process.env.SYNC_KEY && k && k.length === process.env.SYNC_KEY.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(process.env.SYNC_KEY))) {
    req.user = { name: "Daily sync" };
    try { return await fn(req, res); } catch (e) { console.error(e); return res.status(400).json({ error: e.message }); }
  }
  return wrap(async (req2, res2) => { need(req2.user, "import"); return fn(req2, res2); })(req, res);
};

/* ---------- money logic ---------- */
const counted = (t) => t.status === "Completed" || (/cancel/i.test(t.status) && Number(t.total) !== 0);
const monthOf = (ts) => String(ts instanceof Date ? isoLocal(ts) : ts).slice(0, 7);
function isoLocal(d) { return d instanceof Date ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19) : d; }
const INVOICE_ITEMS = { tolls: "Tolls", evOn: "On-trip EV charging", evPost: "Post-trip EV charging", airportFee: "Airport permit fee", excess: "Additional distance", cleaning: "Cleaning", late: "Late return", other: "Other" };
const LIVE = "status NOT IN ('declined','canceled')";
const tripRow = (t) => ({ ...t, start_at: isoLocal(t.start_at), end_at: isoLocal(t.end_at), total: Number(t.total) });

function splitMonth(car, trips, monthRow) {
  const s = car.settings || {};
  const pass = s.passThrough || [];
  const passOf = (t) => r2(pass.reduce((a, k) => a + (Number(t.fees[k]) || 0), 0));
  const delOf = (t) => r2((Number(t.fees.delivery) || 0) * (Number(s.deliveryPct) || 0) / 100);
  const rows = trips.map((t) => ({ res: t.res, guest: t.guest, end_at: t.end_at, status: t.status, total: t.total, evOn: Number(t.fees.evOn) || 0, evPost: Number(t.fees.evPost) || 0, tolls: Number(t.fees.tolls) || 0,
    otherPass: r2(passOf(t) - (pass.includes("evOn") ? Number(t.fees.evOn) || 0 : 0) - (pass.includes("evPost") ? Number(t.fees.evPost) || 0 : 0) - (pass.includes("tolls") ? Number(t.fees.tolls) || 0 : 0)),
    pass: passOf(t), delivery: delOf(t), toSplit: r2(t.total - passOf(t) - delOf(t)) }));
  const E = (monthRow && Array.isArray(monthRow.expenses)) ? monthRow.expenses : (s.expenses || []);
  const sum = (a, f) => r2(a.reduce((x, y) => x + f(y), 0));
  const total = sum(rows, (r) => r.total), passT = sum(rows, (r) => r.pass), delT = sum(rows, (r) => r.delivery), toSplit = sum(rows, (r) => r.toSplit);
  const exp = sum(E, (e) => Number(e.amount) || 0), expPartner = sum(E.filter((e) => e.paidBy === "partner"), (e) => Number(e.amount) || 0);
  const half = r2((toSplit - exp) / 2);
  const evOnT = sum(rows, (r) => pass.includes("evOn") ? r.evOn : 0), evPostT = sum(rows, (r) => pass.includes("evPost") ? r.evPost : 0), tollsT = sum(rows, (r) => pass.includes("tolls") ? r.tolls : 0);
  return { rows, expenses: E, evOn: evOnT, evPost: evPostT, tolls: tollsT, otherPass: r2(passT - evOnT - evPostT - tollsT), customExpenses: !!(monthRow && Array.isArray(monthRow.expenses)), total, pass: passT, delivery: delT, toSplit, exp, half,
    toPartner: r2(half + expPartner), expPartner, expMine: r2(exp - expPartner), paid: !!(monthRow && monthRow.paid), paid_on: monthRow && monthRow.paid_on, partner: s.partner || "Partner" };
}

async function tollView(U) {
  const trips = (await db(`SELECT res,guest,plate,start_at,end_at,status,fees FROM hk_trips WHERE plate<>'' AND status IN ('Completed','In-progress') ORDER BY end_at DESC`)).rows.map(tripRow).filter((t) => carOK(U, t.plate));
  const tolls = (await db(`SELECT tid,plate,at,location,amount FROM hk_tolls ORDER BY at`)).rows.map((t) => ({ ...t, at: isoLocal(t.at), amount: Number(t.amount) })).filter((t) => carOK(U, t.plate));
  const bills = (await db(`SELECT res, sum(COALESCE((items->>'tolls')::numeric,0))::float AS billed,
      json_agg(json_build_object('id',id,'invoice_no',invoice_no,'status',status,'tolls',items->>'tolls','sent_on',sent_on) ORDER BY id) AS list
    FROM hk_invoices WHERE ${LIVE} AND COALESCE((items->>'tolls')::numeric,0)>0 GROUP BY res`)).rows;
  const billBy = Object.fromEntries(bills.map((b) => [b.res, b]));
  const used = new Set(); const today = new Date();
  const out = trips.map((t) => {
    const mine = tolls.filter((x) => x.plate === t.plate && x.at >= t.start_at && x.at <= t.end_at);
    mine.forEach((x) => used.add(x.tid));
    // Billed = the larger of the tolls recorded on invoices here and the tolls Turo shows the guest paid (Turo's export).
    const recorded = r2(billBy[t.res]?.billed || 0), paidPerTuro = r2(t.fees && t.fees.tolls);
    const amount = r2(mine.reduce((a, x) => a + x.amount, 0)), billed = Math.max(recorded, paidPerTuro);
    const deadline = new Date(t.end_at.slice(0, 10) + "T12:00:00"); deadline.setDate(deadline.getDate() + TOLL_DEADLINE_DAYS);
    const { fees, ...rest } = t;
    return { ...rest, tolls: mine, amount, billed, recorded, paidPerTuro, owed: r2(amount - billed), bills: billBy[t.res]?.list || [], deadline: deadline.toISOString().slice(0, 10),
      daysLeft: Math.ceil((deadline - today) / 864e5), inProgress: t.status === "In-progress" };
  }).filter((t) => t.amount > 0 || t.billed > 0);
  const outside = tolls.filter((x) => !used.has(x.tid));
  return { trips: out, outside, lastToll: tolls.length ? tolls[tolls.length - 1].at : null };
}

/* ---------- app ---------- */
const app = express();
app.set("trust proxy", true);
// The daily reader runs on turo.com / ntta.org in Jose's browser and posts straight here with the sync key.
const SYNC_ORIGINS = /^https:\/\/([a-z0-9-]+\.)*(turo\.com|ntta\.org)$/;
app.use(["/api/sync", "/healthz", "/sync"], (req, res, next) => {
  const o = req.headers.origin || "";
  if (SYNC_ORIGINS.test(o)) { res.set("Access-Control-Allow-Origin", o); res.set("Access-Control-Allow-Headers", "Content-Type, X-Sync-Key"); res.set("Access-Control-Allow-Methods", "POST, GET, OPTIONS"); res.set("Vary", "Origin"); }
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});
app.use(express.json({ limit: "4mb" }));
app.get("/healthz", (req, res) => res.json({ ok: true }));
app.get("/sync/turo-collect.js", (req, res) => res.type("text/plain").set("Cache-Control", "no-store").sendFile(path.join(__dirname, "sync", "turo-collect.js")));

app.post("/api/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const u = (await db(`SELECT * FROM hk_users WHERE email=lower($1)`, [String(email || "")])).rows[0];
    if (!u || hashPw(password || "", u.salt) !== u.hash) return res.status(401).json({ error: "Wrong email or password." });
    const token = crypto.randomBytes(24).toString("hex");
    await db(`INSERT INTO hk_sessions (token,user_id,expires_at) VALUES ($1,$2,now()+interval '60 days')`, [token, u.id]);
    res.json({ token, user: withAccess(u) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// First sign-in: while there are no users, the owner (ADMIN_EMAIL) sets a password in the app.
app.get("/api/setup", async (req, res) => { try { const n = (await db(`SELECT count(*)::int AS n FROM hk_users`)).rows[0].n; res.json({ needed: n === 0 && !!process.env.ADMIN_EMAIL }); } catch (e) { res.json({ needed: false }); } });
app.post("/api/setup", async (req, res) => {
  try {
    const n = (await db(`SELECT count(*)::int AS n FROM hk_users`)).rows[0].n;
    const { name, email, password } = req.body || {};
    if (n > 0) return res.status(400).json({ error: "Setup is already done. Sign in instead." });
    if (!process.env.ADMIN_EMAIL || String(email || "").trim().toLowerCase() !== process.env.ADMIN_EMAIL.toLowerCase()) return res.status(403).json({ error: "Use the owner's email address." });
    const u = await createUser(String(name || "Jose").trim() || "Jose", email, password);
    const token = crypto.randomBytes(24).toString("hex");
    await db(`INSERT INTO hk_sessions (token,user_id,expires_at) VALUES ($1,$2,now()+interval '60 days')`, [token, u.id]);
    res.json({ token, user: withAccess(u) });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post("/api/logout", wrap(async (req, res) => { await db(`DELETE FROM hk_sessions WHERE token=$1`, [tokenOf(req)]); res.json({ ok: true }); }));
app.get("/api/me", wrap(async (req, res) => res.json({ user: req.user, permList: PERMS, ai: !!process.env.ANTHROPIC_API_KEY })));

// Overview: this month per car, tolls owed, upcoming trips needing a welcome message.
app.get("/api/overview", wrap(async (req, res) => {
  const U = req.user; need(U, "overview");
  const cars = (await db(`SELECT * FROM hk_cars WHERE active ORDER BY plate`)).rows.filter((c) => carOK(U, c.plate));
  const trips = (await db(`SELECT * FROM hk_trips ORDER BY start_at`)).rows.map(tripRow).filter((t) => carOK(U, t.plate));
  const now = isoLocal(new Date()), month = now.slice(0, 7);
  const perCar = cars.map((c) => {
    const mine = trips.filter((t) => t.plate === c.plate && counted(t));
    const m = mine.filter((t) => monthOf(t.end_at) === month), y = mine.filter((t) => t.end_at.slice(0, 4) === month.slice(0, 4));
    return { plate: c.plate, name: c.name, shared: c.shared, month: r2(m.reduce((a, t) => a + t.total, 0)), monthTrips: m.length, ytd: r2(y.reduce((a, t) => a + t.total, 0)), ytdTrips: y.length };
  });
  const upcoming = trips.filter((t) => ["Booked", "In-progress"].includes(t.status) && t.end_at >= now).map((t) => ({ res: t.res, guest: t.guest, plate: t.plate, start_at: t.start_at, end_at: t.end_at, pickup: t.pickup, status: t.status, welcome_sent_at: t.welcome_sent_at }));
  const tv = await tollView(U);
  const owed = tv.trips.filter((t) => t.owed > 0.004 && !t.inProgress);
  const last = (await db(`SELECT kind, max(at) AS at FROM hk_imports GROUP BY kind`)).rows;
  const money = can(U, "money");
  res.json({ month, perCar: perCar.map((c) => money ? c : { ...c, month: null, ytd: null }), upcoming,
    tolls: can(U, "tolls") ? { owed: r2(owed.reduce((a, t) => a + t.owed, 0)), count: owed.length, soonest: owed.sort((a, b) => a.daysLeft - b.daysLeft)[0] || null } : null, imports: Object.fromEntries(last.map((l) => [l.kind, l.at])) });
}));

app.get("/api/trips", wrap(async (req, res) => {
  need(req.user, "trips", "invoiceEdit", "messages");
  const rows = (await db(`SELECT * FROM hk_trips ORDER BY start_at DESC`)).rows.map(tripRow).filter((t) => carOK(req.user, t.plate)).map((t) => tripOut(req.user, t));
  res.json({ trips: rows });
}));
app.get("/api/trips/:res", wrap(async (req, res) => {
  const t = (await db(`SELECT * FROM hk_trips WHERE res=$1`, [req.params.res])).rows[0];
  const U = req.user; need(U, "trips");
  if (!t || !carOK(U, t.plate)) return res.status(404).json({ error: "Trip not found." });
  const trip = tripRow(t);
  const tv = can(U, "tolls") ? ((await tollView(U)).trips.find((x) => x.res === trip.res) || { tolls: [], amount: 0, billed: 0, owed: 0, bills: [] }) : null;
  const kind = W.kindFor(trip.pickup);
  const tpl = (await db(`SELECT body FROM hk_templates WHERE key=$1`, [kind])).rows[0];
  const invoices = can(U, "invoices") || can(U, "invoiceEdit") ? (await db(`SELECT * FROM hk_invoices WHERE res=$1 ORDER BY id`, [trip.res])).rows.map((r) => ({ ...r, total: Number(r.total) })) : null;
  res.json({ trip: tripOut(U, trip), tolls: tv, invoices, items: INVOICE_ITEMS, welcome: can(U, "messages") ? { kind, text: W.render(tpl ? tpl.body : W.DEFAULTS[kind], trip) } : null });
}));
app.post("/api/trips/:res/welcome", wrap(async (req, res) => {
  need(req.user, "messages"); await tripCheck(req.user, req.params.res);
  const sent = !!(req.body && req.body.sent);
  await db(`UPDATE hk_trips SET welcome_sent_at=${sent ? "now()" : "NULL"} WHERE res=$1`, [req.params.res]);
  res.json({ ok: true });
}));

// Imports. Files come up as base64 so the app needs no upload middleware.
app.post("/api/import/turo", wrap(async (req, res) => {
  need(req.user, "import");
  const text = Buffer.from(String(req.body.data || ""), "base64").toString("utf8");
  const trips = parseTuroEarnings(text);
  let changed = 0;
  for (const t of trips) {
    const r = await db(`INSERT INTO hk_trips (res,guest,plate,vehicle,start_at,end_at,pickup,ret,status,days,miles,total,fees,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now())
      ON CONFLICT (res) DO UPDATE SET guest=EXCLUDED.guest,plate=EXCLUDED.plate,vehicle=EXCLUDED.vehicle,start_at=EXCLUDED.start_at,end_at=EXCLUDED.end_at,pickup=EXCLUDED.pickup,ret=EXCLUDED.ret,
        status=EXCLUDED.status,days=EXCLUDED.days,miles=EXCLUDED.miles,total=EXCLUDED.total,fees=EXCLUDED.fees,updated_at=now()
      WHERE (hk_trips.status,hk_trips.total,hk_trips.fees,hk_trips.start_at,hk_trips.end_at) IS DISTINCT FROM (EXCLUDED.status,EXCLUDED.total,EXCLUDED.fees,EXCLUDED.start_at,EXCLUDED.end_at)
      RETURNING res`, [t.res, t.guest, t.plate, t.vehicle, t.start, t.end, t.pickup, t.ret, t.status, t.days, t.miles, t.total, JSON.stringify(t.fees)]);
    changed += r.rowCount;
    if (t.plate) await db(`INSERT INTO hk_cars (plate,name) VALUES ($1,$2) ON CONFLICT (plate) DO NOTHING`, [t.plate, t.vehicle.replace(PLATE_TAIL, "").trim()]);
  }
  await db(`INSERT INTO hk_imports (kind,filename,rows,changed,by_user) VALUES ('turo',$1,$2,$3,$4)`, [req.body.filename || "", trips.length, changed, req.user.name]);
  res.json({ rows: trips.length, changed });
}));
const PLATE_TAIL = /\s*\(.*\)\s*$/;
app.post("/api/import/ntta", wrap(async (req, res) => {
  need(req.user, "import");
  const tolls = await parseNttaXlsx(Buffer.from(String(req.body.data || ""), "base64"));
  let added = 0;
  for (const t of tolls) {
    const r = await db(`INSERT INTO hk_tolls (tid,plate,at,location,amount,posted) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tid) DO NOTHING`, [t.tid, t.plate, t.at, t.location, t.amount, t.posted]);
    added += r.rowCount;
  }
  await db(`INSERT INTO hk_imports (kind,filename,rows,changed,by_user) VALUES ('ntta',$1,$2,$3,$4)`, [req.body.filename || "", tolls.length, added, req.user.name]);
  res.json({ rows: tolls.length, added });
}));

// Daily sync from Turo and NTTA, read in Jose's own browser by the scheduled run and posted here while he's signed in.
// Trips: adds new ones and updates status, times, place and total. The fee breakdown stays as the monthly CSV set it.
const ITEM_MAP = [[/on-trip charg/i, "evOn"], [/post-trip (re)?charg/i, "evPost"], [/toll/i, "tolls"], [/airport/i, "airportFee"], [/additional distance|excess/i, "excess"], [/clean/i, "cleaning"], [/late/i, "late"]];
const itemKey = (label) => (ITEM_MAP.find(([re]) => re.test(label)) || [null, "other"])[1];
app.post("/api/sync/turo", syncWrap(async (req, res) => {
  const trips = Array.isArray(req.body && req.body.trips) ? req.body.trips : [];
  let added = 0, updated = 0, inv = 0;
  for (const t of trips) {
    const resId = String(t.res || "").trim(); if (!/^\d+$/.test(resId)) continue;
    const r = await db(`INSERT INTO hk_trips (res,guest,plate,vehicle,start_at,end_at,pickup,ret,status,total,fees,synced_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,'{}',now(),now())
      ON CONFLICT (res) DO UPDATE SET guest=COALESCE(NULLIF(hk_trips.guest,''),EXCLUDED.guest), plate=COALESCE(NULLIF(hk_trips.plate,''),EXCLUDED.plate),
        start_at=CASE WHEN hk_trips.fees='{}'::jsonb OR hk_trips.fees ? 'fromSync' THEN COALESCE(EXCLUDED.start_at,hk_trips.start_at) ELSE hk_trips.start_at END,
        end_at=CASE WHEN hk_trips.fees='{}'::jsonb OR hk_trips.fees ? 'fromSync' THEN COALESCE(EXCLUDED.end_at,hk_trips.end_at) ELSE hk_trips.end_at END, pickup=COALESCE(NULLIF(EXCLUDED.pickup,''),hk_trips.pickup),
        status=COALESCE(NULLIF(EXCLUDED.status,''),hk_trips.status), total=CASE WHEN hk_trips.fees='{}'::jsonb OR hk_trips.fees ? 'fromSync' THEN COALESCE(EXCLUDED.total,hk_trips.total) ELSE hk_trips.total END, synced_at=now(),
        updated_at=CASE WHEN (hk_trips.status,hk_trips.start_at,hk_trips.end_at,hk_trips.total) IS DISTINCT FROM (COALESCE(NULLIF(EXCLUDED.status,''),hk_trips.status),COALESCE(EXCLUDED.start_at,hk_trips.start_at),COALESCE(EXCLUDED.end_at,hk_trips.end_at),COALESCE(EXCLUDED.total,hk_trips.total)) THEN now() ELSE hk_trips.updated_at END
      RETURNING (xmax = 0) AS inserted`,
      [resId, t.guest || "", t.plate || "", t.vehicle || "", t.start || null, t.end || null, t.pickup || "", t.status || "", t.total == null || t.total === "" ? null : r2(t.total)]);
    r.rows[0].inserted ? added++ : updated++;
    for (const i of Array.isArray(t.invoices) ? t.invoices : []) {
      const no = String(i.invoice_no || "").replace(/\D/g, ""); if (!no) continue;
      const items = {}; for (const it of i.items || []) { const k = itemKey(it.label); items[k] = r2((items[k] || 0) + r2(it.amount)); }
      const total = r2(i.total || Object.values(items).reduce((a, v) => a + v, 0));
      if (!Object.keys(items).length && total) items.other = total;
      const status = /paid|resolved/i.test(i.status || "") ? "paid" : /declin/i.test(i.status || "") ? "declined" : /cancel/i.test(i.status || "") ? "canceled" : "open";
      await db(`INSERT INTO hk_invoices (res,invoice_no,sent_on,status,items,total,paid_on,note,created_by,source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'Daily sync','turo')
        ON CONFLICT (invoice_no) WHERE invoice_no IS NOT NULL DO UPDATE SET status=EXCLUDED.status, items=CASE WHEN EXCLUDED.items='{}'::jsonb THEN hk_invoices.items ELSE EXCLUDED.items END,
          total=EXCLUDED.total, paid_on=COALESCE(EXCLUDED.paid_on,hk_invoices.paid_on), sent_on=COALESCE(hk_invoices.sent_on,EXCLUDED.sent_on)`,
        [resId, no, i.sent_on || null, status, JSON.stringify(items), total, i.paid_on || null, i.label || null]);
      inv++;
    }
    // Trips the monthly CSV hasn't covered yet: add live invoice amounts to the total and show their charging/toll lines.
    const cur = (await db(`SELECT fees FROM hk_trips WHERE res=$1`, [resId])).rows[0];
    if (cur && (!Object.keys(cur.fees || {}).length || cur.fees.fromSync)) {
      const L = (await db(`SELECT items FROM hk_invoices WHERE res=$1 AND ${LIVE}`, [resId])).rows;
      const sumK = (k) => r2(L.reduce((a, x) => a + (Number(x.items[k]) || 0), 0));
      const fees = { fromSync: true, evOn: sumK("evOn"), evPost: sumK("evPost"), tolls: sumK("tolls"), airportFee: sumK("airportFee"), excess: sumK("excess"), cleaning: sumK("cleaning"), late: sumK("late") };
      const extra = r2(L.reduce((a, x) => a + Object.values(x.items).reduce((b, v) => b + (Number(v) || 0), 0), 0));
      const base = t.total == null || t.total === "" ? null : r2(t.total);
      await db(`UPDATE hk_trips SET fees=$2, total=COALESCE($3, total) WHERE res=$1`, [resId, JSON.stringify(fees), base == null ? null : r2(base + extra)]);
    }
  }
  await db(`INSERT INTO hk_imports (kind,filename,rows,changed,by_user) VALUES ('turo-sync','daily sync',$1,$2,$3)`, [trips.length, added, req.user.name]);
  res.json({ trips: trips.length, added, updated, invoices: inv });
}));
// Tolls read from the NTTA website (same fields as the XLSX export).
app.post("/api/sync/ntta", syncWrap(async (req, res) => {
  const tolls = Array.isArray(req.body && req.body.tolls) ? req.body.tolls : [];
  let added = 0;
  for (const t of tolls) {
    if (!t.tid || !t.at) continue;
    const r = await db(`INSERT INTO hk_tolls (tid,plate,at,location,amount,posted) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tid) DO NOTHING`,
      [String(t.tid), String(t.plate || "").replace(/^[A-Z]{2}\s*-\s*/, ""), t.at, t.location || "", Math.abs(r2(t.amount)), t.posted || null]);
    added += r.rowCount;
  }
  await db(`INSERT INTO hk_imports (kind,filename,rows,changed,by_user) VALUES ('ntta-sync','daily sync',$1,$2,$3)`, [tolls.length, added, req.user.name]);
  res.json({ tolls: tolls.length, added });
}));
app.get("/api/sync/status", wrap(async (req, res) => res.json({ last: (await db(`SELECT kind, max(at) AS at FROM hk_imports GROUP BY kind`)).rows })));

app.get("/api/tolls", wrap(async (req, res) => { need(req.user, "tolls"); res.json(await tollView(req.user)); }));
// A trip this person can work on (its car is one of theirs).
async function tripCheck(U, resId) {
  const t = (await db(`SELECT plate FROM hk_trips WHERE res=$1`, [String(resId || "")])).rows[0];
  if (!t || !carOK(U, t.plate)) throw deny("That trip isn't on one of your cars.");
}

// Invoices sent to guests (recorded here; they are sent in Turo).
const cleanItems = (items) => { const o = {}; for (const k of Object.keys(INVOICE_ITEMS)) { const v = r2(items && items[k]); if (v) o[k] = v; } return o; };
app.get("/api/invoices", wrap(async (req, res) => {
  need(req.user, "invoices", "invoiceEdit");
  const rows = (await db(`SELECT i.*, t.guest, t.plate, t.start_at, t.end_at FROM hk_invoices i LEFT JOIN hk_trips t ON t.res=i.res ORDER BY COALESCE(i.sent_on, i.created_at::date) DESC, i.id DESC`)).rows
    .filter((r) => carOK(req.user, r.plate)).map((r) => ({ ...r, total: Number(r.total) }));
  res.json({ invoices: rows, items: INVOICE_ITEMS });
}));
app.post("/api/invoices", wrap(async (req, res) => {
  const b = req.body || {}; need(req.user, "invoiceEdit");
  if (!b.res) throw new Error("Pick the trip this invoice is for.");
  await tripCheck(req.user, b.res);
  const items = cleanItems(b.items), total = r2(Object.values(items).reduce((a, v) => a + v, 0));
  if (!(total > 0)) throw new Error("Enter at least one amount.");
  const r = await db(`INSERT INTO hk_invoices (res,invoice_no,sent_on,status,items,total,paid_on,note,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [String(b.res), b.invoice_no || null, b.sent_on || null, b.status || "open", JSON.stringify(items), total, b.status === "paid" ? (b.paid_on || null) : null, b.note || null, req.user.name]);
  res.json({ id: r.rows[0].id });
}));
app.put("/api/invoices/:id", wrap(async (req, res) => {
  const b = req.body || {}; need(req.user, "invoiceEdit"); await invCheck(req.user, req.params.id); await tripCheck(req.user, b.res);
  const items = cleanItems(b.items), total = r2(Object.values(items).reduce((a, v) => a + v, 0));
  if (!(total > 0)) throw new Error("Enter at least one amount.");
  await db(`UPDATE hk_invoices SET res=$2, invoice_no=$3, sent_on=$4, status=$5, items=$6, total=$7, paid_on=$8, note=$9 WHERE id=$1`,
    [Number(req.params.id), String(b.res), b.invoice_no || null, b.sent_on || null, b.status || "open", JSON.stringify(items), total, b.status === "paid" ? (b.paid_on || null) : null, b.note || null]);
  res.json({ ok: true });
}));
async function invCheck(U, id) { const i = (await db(`SELECT res FROM hk_invoices WHERE id=$1`, [Number(id)])).rows[0]; if (!i) throw new Error("Invoice not found."); await tripCheck(U, i.res); }
app.delete("/api/invoices/:id", wrap(async (req, res) => { need(req.user, "invoiceEdit"); await invCheck(req.user, req.params.id); await db(`DELETE FROM hk_invoices WHERE id=$1`, [Number(req.params.id)]); res.json({ ok: true }); }));

// Earnings per car per month (trips count in the month they end).
app.get("/api/earnings", wrap(async (req, res) => {
  need(req.user, "money");
  const cars = (await db(`SELECT plate,name,shared FROM hk_cars WHERE active ORDER BY plate`)).rows.filter((c) => carOK(req.user, c.plate));
  const trips = (await db(`SELECT * FROM hk_trips`)).rows.map(tripRow).filter(counted).filter((t) => carOK(req.user, t.plate));
  const months = {};
  for (const t of trips) {
    const m = monthOf(t.end_at); months[m] ||= {};
    const c = (months[m][t.plate] ||= { total: 0, trips: 0, days: 0, tolls: 0, evOn: 0, evPost: 0, delivery: 0 });
    c.total = r2(c.total + t.total); c.trips++; c.days += t.days || 0;
    c.tolls = r2(c.tolls + (Number(t.fees.tolls) || 0)); c.evOn = r2(c.evOn + (Number(t.fees.evOn) || 0)); c.evPost = r2(c.evPost + (Number(t.fees.evPost) || 0)); c.delivery = r2(c.delivery + (Number(t.fees.delivery) || 0));
  }
  res.json({ cars, months: Object.keys(months).sort().reverse().map((m) => ({ month: m, cars: months[m] })) });
}));

// Shared-car split.
app.get("/api/split/:plate", wrap(async (req, res) => {
  need(req.user, "shared");
  const car = (await db(`SELECT * FROM hk_cars WHERE plate=$1`, [req.params.plate])).rows[0];
  if (!car || !carOK(req.user, car.plate)) return res.status(404).json({ error: "Car not found." });
  const trips = (await db(`SELECT * FROM hk_trips WHERE plate=$1`, [car.plate])).rows.map(tripRow).filter(counted);
  const mrows = Object.fromEntries((await db(`SELECT * FROM hk_split_months WHERE plate=$1`, [car.plate])).rows.map((r) => [r.month, r]));
  const ms = [...new Set([...trips.map((t) => monthOf(t.end_at)), ...Object.keys(mrows)])].sort().reverse();
  res.json({ car, months: ms.map((m) => ({ month: m, ...splitMonth(car, trips.filter((t) => monthOf(t.end_at) === m).sort((a, b) => a.end_at < b.end_at ? -1 : 1), mrows[m]) })) });
}));
app.put("/api/split/:plate/:month", wrap(async (req, res) => {
  need(req.user, "shared"); if (!carOK(req.user, req.params.plate)) throw deny();
  const { expenses, paid, note } = req.body || {};
  await db(`INSERT INTO hk_split_months (plate,month,expenses,paid,paid_on,note) VALUES ($1,$2,$3,$4,CASE WHEN $4 THEN CURRENT_DATE END,$5)
    ON CONFLICT (plate,month) DO UPDATE SET expenses=COALESCE($3,hk_split_months.expenses), paid=COALESCE($4,hk_split_months.paid),
      paid_on=CASE WHEN $4 IS TRUE AND NOT hk_split_months.paid THEN CURRENT_DATE WHEN $4 IS FALSE THEN NULL ELSE hk_split_months.paid_on END, note=COALESCE($5,hk_split_months.note)`,
    [req.params.plate, req.params.month, expenses ? JSON.stringify(expenses) : null, typeof paid === "boolean" ? paid : null, note ?? null]);
  res.json({ ok: true });
}));
app.put("/api/cars/:plate", wrap(async (req, res) => {
  need(req.user, "cars"); if (!carOK(req.user, req.params.plate)) throw deny();
  const { name, shared, settings, active } = req.body || {};
  await db(`UPDATE hk_cars SET name=COALESCE($2,name), shared=COALESCE($3,shared), settings=COALESCE($4,settings), active=COALESCE($5,active) WHERE plate=$1`,
    [req.params.plate, name ?? null, typeof shared === "boolean" ? shared : null, settings ? JSON.stringify(settings) : null, typeof active === "boolean" ? active : null]);
  res.json({ ok: true });
}));
app.get("/api/cars", wrap(async (req, res) => {
  const cars = (await db(`SELECT * FROM hk_cars ORDER BY plate`)).rows.filter((c) => carOK(req.user, c.plate) || req.user.admin);
  res.json({ cars: can(req.user, "shared") || can(req.user, "cars") ? cars : cars.map(({ settings, ...c }) => c) });
}));

// Templates (welcome messages + saved replies).
app.get("/api/templates", wrap(async (req, res) => need(req.user, "messages") || res.json({ templates: (await db(`SELECT * FROM hk_templates ORDER BY kind DESC, title`)).rows })));
app.put("/api/templates/:key", wrap(async (req, res) => {
  need(req.user, "messages"); const { title, body, kind } = req.body || {};
  if (!String(title || "").trim() || !String(body || "").trim()) throw new Error("A template needs a name and text.");
  await db(`INSERT INTO hk_templates (key,title,body,kind,updated_at) VALUES ($1,$2,$3,$4,now()) ON CONFLICT (key) DO UPDATE SET title=$2, body=$3, updated_at=now()`, [req.params.key, title.trim(), body, kind || "reply"]);
  res.json({ ok: true });
}));
app.delete("/api/templates/:key", wrap(async (req, res) => {
  need(req.user, "messages");
  if (/^welcome_/.test(req.params.key)) throw new Error("The welcome templates can be edited but not deleted.");
  await db(`DELETE FROM hk_templates WHERE key=$1`, [req.params.key]); res.json({ ok: true });
}));

// Claude-drafted guest reply, in Jose's voice, using the trip and his saved replies. Drafts only — nothing is sent.
app.post("/api/ai/draft", wrap(async (req, res) => {
  need(req.user, "messages");
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("AI replies are off: ANTHROPIC_API_KEY isn't set.");
  const { res: resId, message } = req.body || {};
  if (!String(message || "").trim()) throw new Error("Paste the guest's message first.");
  if (resId) await tripCheck(req.user, resId);
  const t = resId ? (await db(`SELECT * FROM hk_trips WHERE res=$1`, [resId])).rows[0] : null;
  const tpl = (await db(`SELECT title,body FROM hk_templates`)).rows;
  const Anthropic = require("@anthropic-ai/sdk");
  const ai = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const trip = t ? tripRow(t) : null;
  const system = `You draft Turo guest messages for Jose, who hosts Tesla Model Ys in Dallas–Fort Worth (home base 512 Covey Lane, Mesquite, TX; airport handoffs at DFW's Peer-to-Peer Turo Lot, 2424 E 38th St). His co-host is Isamar.
Write as Jose: plain, friendly, direct, short. Start with "Hi <first name>," unless replying mid-conversation. No emojis except 📍 before an address. No sign-off name. Never promise refunds, discounts, free extensions or anything that changes money or policy — say Jose will confirm. Turo policy: only the primary driver may pick up; extensions must be requested in the Turo app. There is no physical key: the Tesla app on the guest's phone is the key. Return only the message text.
Jose's saved messages, for wording and facts:\n${tpl.map((x) => `### ${x.title}\n${x.body}`).join("\n\n")}`;
  const ctx = trip ? `Trip: ${trip.guest}, reservation #${trip.res}, ${W.longDate(trip.start_at)} to ${W.longDate(trip.end_at)}, car ${trip.plate}, location: ${trip.pickup}, status ${trip.status}.` : "No trip selected.";
  const r = await ai.messages.create({ model: process.env.AI_MODEL || "claude-sonnet-5-5", max_tokens: 800, system, messages: [{ role: "user", content: `${ctx}\n\nGuest's message:\n${message}\n\nDraft Jose's reply.` }] });
  res.json({ draft: r.content.map((c) => c.text || "").join("").trim() });
}));

// Users.
const adminOnly = (U) => { if (!U.admin) throw deny("Only an admin can manage people."); };
const cleanPerms = (p) => Array.isArray(p) ? [...new Set(p.filter((x) => PERMS[x]))] : [];
const cleanCars = (c) => Array.isArray(c) ? [...new Set(c.map(String))] : null;
const emailOK = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || "").trim());
async function adminsLeft(exceptId) { return (await db(`SELECT count(*)::int AS n FROM hk_users WHERE role='admin' AND id<>$1`, [exceptId])).rows[0].n; }
app.get("/api/users", wrap(async (req, res) => {
  adminOnly(req.user);
  res.json({ users: (await db(`SELECT id,name,email,role,perms,cars,created_at FROM hk_users ORDER BY id`)).rows.map((u) => ({ ...withAccess(u), created_at: u.created_at })), permList: PERMS });
}));
app.post("/api/users", wrap(async (req, res) => {
  adminOnly(req.user);
  const { name, email, password, role, perms, cars } = req.body || {};
  if (!String(name || "").trim()) throw new Error("Enter a name.");
  if (!emailOK(email)) throw new Error("Enter a valid email.");
  if ((await db(`SELECT 1 FROM hk_users WHERE email=lower($1)`, [String(email).trim()])).rows.length) throw new Error("Someone already uses that email.");
  const u = await createUser(String(name).trim(), String(email).trim(), password, role === "admin" ? "admin" : "member");
  await db(`UPDATE hk_users SET perms=$2, cars=$3 WHERE id=$1`, [u.id, JSON.stringify(cleanPerms(perms)), cars == null ? null : JSON.stringify(cleanCars(cars))]);
  res.json({ ok: true, id: u.id });
}));
app.put("/api/users/:id", wrap(async (req, res) => {
  adminOnly(req.user);
  const id = Number(req.params.id), b = req.body || {};
  const u = (await db(`SELECT * FROM hk_users WHERE id=$1`, [id])).rows[0];
  if (!u) throw new Error("That person isn't here anymore.");
  if (!String(b.name || "").trim()) throw new Error("Enter a name.");
  if (!emailOK(b.email)) throw new Error("Enter a valid email.");
  if ((await db(`SELECT 1 FROM hk_users WHERE email=lower($1) AND id<>$2`, [String(b.email).trim(), id])).rows.length) throw new Error("Someone else already uses that email.");
  const role = b.role === "admin" ? "admin" : "member";
  if (u.role === "admin" && role !== "admin" && !(await adminsLeft(id))) throw new Error("Keep at least one admin.");
  await db(`UPDATE hk_users SET name=$2, email=lower($3), role=$4, perms=$5, cars=$6 WHERE id=$1`,
    [id, String(b.name).trim(), String(b.email).trim(), role, JSON.stringify(cleanPerms(b.perms)), b.cars == null ? null : JSON.stringify(cleanCars(b.cars))]);
  if (b.password) {
    if (String(b.password).length < 8) throw new Error("Password must be at least 8 characters.");
    const salt = crypto.randomBytes(16).toString("hex");
    await db(`UPDATE hk_users SET salt=$2, hash=$3 WHERE id=$1`, [id, salt, hashPw(b.password, salt)]);
    if (id !== req.user.id) await db(`DELETE FROM hk_sessions WHERE user_id=$1`, [id]);
  }
  res.json({ ok: true });
}));
app.delete("/api/users/:id", wrap(async (req, res) => {
  adminOnly(req.user);
  const id = Number(req.params.id);
  if (id === req.user.id) throw new Error("You can't remove yourself.");
  const u = (await db(`SELECT role FROM hk_users WHERE id=$1`, [id])).rows[0];
  if (!u) return res.json({ ok: true });
  if (u.role === "admin" && !(await adminsLeft(id))) throw new Error("Keep at least one admin.");
  await db(`DELETE FROM hk_sessions WHERE user_id=$1`, [id]);
  await db(`DELETE FROM hk_users WHERE id=$1`, [id]);
  res.json({ ok: true });
}));
app.post("/api/me/password", wrap(async (req, res) => {
  const { password } = req.body || {};
  if (String(password || "").length < 8) throw new Error("Password must be at least 8 characters.");
  const salt = crypto.randomBytes(16).toString("hex");
  await db(`UPDATE hk_users SET salt=$2, hash=$3 WHERE id=$1`, [req.user.id, salt, hashPw(password, salt)]);
  res.json({ ok: true });
}));

app.use(express.static(path.join(__dirname, "public"), { maxAge: 0 }));
app.get(/\.(ico|png|svg|webmanifest|js|css|map|txt)$/, (req, res) => res.status(404).end());
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

const PORT = process.env.PORT || 3000;
(async () => {
  if (pool) { try { await migrate(); console.log("db ready"); } catch (e) { console.error("migrate failed:", e.message); } }
  else console.warn("DATABASE_URL is not set — the app will run but can't save anything.");
  app.listen(PORT, () => console.log(`Host Desk on :${PORT}`));
})();

module.exports = { splitMonth, counted };
