/**
 * Parsers for the two files Host Desk takes in:
 *  - Turo's trip earnings export (CSV)
 *  - NTTA TollTag transaction history (XLSX)
 * Both are read by header name, so column order changes don't break them.
 */
const ExcelJS = require("exceljs");

function parseCSV(txt) {
  const out = []; let row = [], f = "", q = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (q) { if (c === '"') { if (txt[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && txt[i + 1] === "\n") i++; row.push(f); out.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f || row.length) { row.push(f); out.push(row); }
  return out;
}

const money = (s) => {
  s = String(s ?? "").trim().replace(/[$,\s]/g, "");
  if (!s) return 0;
  const neg = /^\(.*\)$/.test(s) || s.startsWith("-");
  const v = parseFloat(s.replace(/[()-]/g, ""));
  return isNaN(v) ? 0 : Math.round((neg ? -v : v) * 100) / 100;
};

// "10/12/26 10:00" or "11/29/2026 10:23:45" -> "2026-10-12T10:00:00" (local Central time, no zone)
function localTs(s) {
  const m = String(s || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  const p = (n) => String(n).padStart(2, "0");
  return `${y}-${p(m[1])}-${p(m[2])}T${p(m[4])}:${m[5]}:${m[6] || "00"}`;
}

const PLATE_RE = /#\s*([A-Z0-9]{5,8})\)/;
// Money columns kept per trip, keyed by our short name.
const FEE_COLS = {
  tripPrice: "Trip price", boost: "Boost price", delivery: "Delivery", excess: "Excess distance", extras: "Extras",
  cancelFee: "Cancellation fee", addl: "Additional usage", late: "Late fee", improper: "Improper return fee",
  airportFee: "Airport operations fee", airportCredit: "Airport parking credit", tolls: "Tolls & tickets",
  evOn: "On-trip EV charging", evPost: "Post-trip EV charging", smoking: "Smoking", cleaning: "Cleaning",
  fines: "Fines (paid to host)", gasReimb: "Gas reimbursement", gasFee: "Gas fee", otherFees: "Other fees", salesTax: "Sales tax",
};
const DISCOUNT_COLS = ["3-day discount", "1-week discount", "2-week discount", "3-week discount", "1-month discount", "2-month discount", "3-month discount", "Non-refundable discount", "Early bird discount", "Host promotional credit"];

function parseTuroEarnings(text) {
  const rows = parseCSV(text.replace(/^﻿/, ""));
  const H = (rows[0] || []).map((h) => h.trim());
  const at = (name) => H.indexOf(name);
  const need = ["Reservation ID", "Vehicle", "Trip start", "Trip end", "Trip status", "Total earnings"];
  const missing = need.filter((n) => at(n) < 0);
  if (missing.length) throw new Error("This doesn't look like a Turo earnings export (missing: " + missing.join(", ") + ").");
  const trips = [];
  for (const r of rows.slice(1)) {
    const res = String(r[at("Reservation ID")] || "").trim();
    if (!/^\d+$/.test(res)) continue;
    const vehicle = r[at("Vehicle")] || "";
    const pm = vehicle.match(PLATE_RE);
    const fees = {};
    for (const [k, n] of Object.entries(FEE_COLS)) if (at(n) >= 0) fees[k] = money(r[at(n)]);
    fees.discounts = Math.round(DISCOUNT_COLS.reduce((s, n) => s + (at(n) >= 0 ? money(r[at(n)]) : 0), 0) * 100) / 100;
    trips.push({
      res, guest: (r[at("Guest")] || "").trim(), vehicle, plate: pm ? pm[1] : "",
      start: localTs(r[at("Trip start")]), end: localTs(r[at("Trip end")]),
      pickup: (r[at("Pickup location")] || "").trim(), ret: (r[at("Return location")] || "").trim(),
      status: (r[at("Trip status")] || "").trim(), days: Number(r[at("Trip days")]) || null,
      miles: Number(r[at("Distance traveled")]) || null, total: money(r[at("Total earnings")]), fees,
    });
  }
  return trips;
}

async function parseNttaXlsx(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error("The file has no sheet.");
  const H = []; ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => { H[i] = String(c.value ?? "").trim(); });
  const col = (n) => H.indexOf(n);
  const need = ["Transaction ID", "Location", "Plate", "Transaction Type", "Transaction Amount"];
  const missing = need.filter((n) => col(n) < 0);
  if (missing.length) throw new Error("This doesn't look like an NTTA transaction history (missing: " + missing.join(", ") + ").");
  const cEntry = col("Transaction Entry Date/Time") >= 0 ? col("Transaction Entry Date/Time") : col("Posted Date/Time");
  const out = [];
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const v = (i) => { const x = row.getCell(i).value; return x && typeof x === "object" && "result" in x ? x.result : x; };
    if (String(v(col("Transaction Type")) || "").trim().toUpperCase() !== "TOLL") return;
    const raw = v(cEntry);
    const when = raw instanceof Date
      ? raw.toISOString().slice(0, 19)            // exceljs gives dates as UTC with the local clock value
      : localTs(String(raw || ""));
    const tid = String(v(col("Transaction ID")) ?? "").trim();
    if (!tid || !when) return;
    out.push({
      tid, at: when, location: String(v(col("Location")) || "").trim(),
      plate: String(v(col("Plate")) || "").replace(/^[A-Z]{2}\s*-\s*/, "").trim(),
      amount: Math.abs(money(v(col("Transaction Amount")))),
      posted: localTs(String(v(col("Posted Date/Time")) || "")),
    });
  });
  return out;
}

module.exports = { parseCSV, money, localTs, parseTuroEarnings, parseNttaXlsx, FEE_COLS };
