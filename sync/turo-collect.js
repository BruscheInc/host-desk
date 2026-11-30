// Host Desk daily sync — Turo reader. Run on https://turo.com/us/en/trips/booked in Jose's signed-in browser.
// Starts in the background; read window.__hd.done / window.__hd.out (JSON) / window.__hd.err afterwards.
(() => {
  const S = (window.__hd = { done: false, out: null, err: null, log: [] });
  const DAYS_BACK = Number(window.__hdDaysBack || 30); // history trips that ended within this many days are re-read (statuses, late invoices)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const f = document.createElement("iframe");
  f.style.cssText = "position:fixed;left:-5000px;top:0;width:1200px;height:900px";
  document.body.appendChild(f);
  async function load(url, ready, max = 30) {
    f.src = url; let t = "", prev = -1;
    for (let k = 0; k < max * 2; k++) {
      await sleep(500);
      try { t = f.contentDocument.body.innerText; } catch (e) { t = ""; }
      if (ready.test(t) && t.length === prev && k > 4) return t;
      prev = t.length;
    }
    return t;
  }
  const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  const now = new Date();
  // "Nov 23" + "4:30 PM" -> "2026-11-23T16:30:00". Turo leaves out the year, so pick it by what the trip is:
  // "past" = finished trips (latest year not in the future), "future" = booked trips (next one from about 2 months ago), else nearest.
  function ts(md, hm, mode) {
    const m = String(md).match(/([A-Z][a-z]{2})\s+(\d{1,2})/); const h = String(hm || "").match(/(\d{1,2}):(\d{2})\s*([AP]M)/);
    if (!m) return null;
    let best = null;
    const cands = [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1].map((y) => new Date(y, MONTHS[m[1]], +m[2]));
    if (mode === "past") best = cands.filter((d) => d <= new Date(+now + 2 * 864e5)).pop();
    else if (mode === "future") best = cands.find((d) => d >= new Date(now - 60 * 864e5));
    if (!best) for (const d of cands) if (!best || Math.abs(d - now) < Math.abs(best - now)) best = d;
    let hh = h ? +h[1] % 12 + (h[3] === "PM" ? 12 : 0) : 0; const mi = h ? h[2] : "00";
    const p = (n) => String(n).padStart(2, "0");
    return `${best.getFullYear()}-${p(best.getMonth() + 1)}-${p(best.getDate())}T${p(hh)}:${mi}:00`;
  }
  const money = (s) => { const m = String(s || "").match(/-?\$[\d,]+\.\d{2}/); return m ? Number(m[0].replace(/[$,]/g, "")) : null; };
  function listItems(doc) {
    return [...new Map([...doc.querySelectorAll('a[href*="/reservation/"]')].map((a) => [a.href.split("/reservation/")[1].split(/[/?#]/)[0], a.innerText.replace(/\s+/g, " ").trim()])).entries()]
      .filter(([id]) => /^\d+$/.test(id));
  }
  (async () => {
    try {
      const items = new Map();
      // Booked (upcoming + in progress)
      await load("/us/en/trips/booked", /Booked|History/, 20);
      for (const [id, txt] of listItems(f.contentDocument)) items.set(id, { id, txt, from: "booked" });
      // History (scroll to load more)
      await load("/us/en/trips/history", /History/, 20);
      for (let k = 0; k < 4; k++) { try { f.contentWindow.scrollTo(0, 1e6); } catch (e) {} await sleep(1500); }
      const cutoff = new Date(now - DAYS_BACK * 864e5);
      for (const [id, txt] of listItems(f.contentDocument)) {
        if (items.has(id)) continue;
        const m = txt.match(/([A-Z][a-z]{2} \d{1,2}) - ([A-Z][a-z]{2} \d{1,2})/);
        const end = m ? new Date(ts(m[2], "12:00 PM", /canceled on/i.test(txt) ? null : "past")) : null;
        if (end && end < cutoff) continue;
        items.set(id, { id, txt, from: "history" });
      }
      S.log.push(items.size + " trips to read");
      const trips = [];
      for (const it of items.values()) {
        const txt = it.txt;
        const plate = (txt.match(/\b([A-Z0-9]{6,8})$/) || [])[1] || "";
        const canceled = /canceled on/i.test(txt);
        const guest = canceled ? (txt.match(/\d{4} (.+?) canceled on/) || [])[1] || "" : (txt.match(/\d{4} (?:SDV |NLU )?(.+?) #\d+/) || [])[1] || "";
        const mode = canceled ? null : it.from === "booked" ? "future" : "past";
        const t = await load("/us/en/reservation/" + it.id, /RESERVATION #/, 25);
        const d = t.match(/([A-Z][a-z]{2}), ([A-Z][a-z]{2} \d{1,2})\s+(\d{1,2}:\d{2} [AP]M)\s+([A-Z][a-z]{2}), ([A-Z][a-z]{2} \d{1,2})\s+(\d{1,2}:\d{2} [AP]M)/);
        const loc = (t.match(/\n(?:LOCATION|DELIVERY)\n([^\n]+)/) || [])[1] || "";
        const total = money((t.match(/TOTAL EARNINGS\s*\n\s*([^\n]+)/) || [])[1]);
        let status = canceled ? (/Turo canceled/i.test(txt) ? "Turo cancellation" : /^Host|You canceled/i.test(txt) ? "Host cancellation" : "Guest cancellation")
          : "Completed";
        if (!canceled && it.from === "booked" && d) { const st = new Date(ts(d[2], d[3], mode)), en = new Date(ts(d[5], d[6], mode)); status = now < st ? "Booked" : now <= en ? "In-progress" : "Completed"; }
        const head = (t.match(/\n([^\n]{1,40}?)[’']S TRIP\n/) || [])[1];
        const name = head ? head.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : guest.replace(/^.*?, TX /, "").trim();
        let sTs = d ? ts(d[2], d[3], mode) : null, eTs = d ? ts(d[5], d[6], mode) : null;
        if (sTs && eTs && eTs < sTs) eTs = String(+eTs.slice(0, 4) + 1) + eTs.slice(4);
        const trip = { res: it.id, guest: name, plate, start: sTs, end: eTs, pickup: loc.trim(), status, total, invoices: [] };
        if (!canceled && status !== "Booked") {
          const h = await load(`/us/en/reservation/${it.id}/invoice-hub`, /Create Invoice/, 20);
          // Invoices are grouped under status headers (Open / Resolved ...); each ends with "Invoice #N".
          const L = h.split("\n").map((x) => x.trim()).filter(Boolean); let cur = "";
          for (let i = 0; i < L.length; i++) {
            if (/^(Open|Resolved|Declined|Canceled|Cancelled|Expired)$/.test(L[i])) { cur = L[i]; continue; }
            const im = L[i].match(/^Invoice #(\d+)/); if (!im) continue;
            const note = L[i - 1] || "", amt = L[i - 2] || "", desc = L[i - 3] || "";
            const inv = { invoice_no: im[1], status: cur + " · " + note, total: money(amt), label: desc, items: [] };
            const pd = note.match(/Paid on ([A-Z][a-z]{2} \d{1,2})/); if (pd) inv.paid_on = ts(pd[1], "12:00 PM", "past").slice(0, 10);
            const det = await load(`/us/en/reservation/${it.id}/reimbursement/invoice?invoiceId=${im[1]}`, /Invoice total/, 20);
            const D = det.split("\n").map((x) => x.trim()).filter(Boolean);
            const a = D.indexOf("Incidental charges"), b = D.indexOf("OK", a);
            if (a >= 0) for (let j = a; j < (b > a ? b : D.length) - 1; j++) if (/^\$[\d,]+\.\d{2}$/.test(D[j + 1]) && !/^\$/.test(D[j])) inv.items.push({ label: D[j], amount: money(D[j + 1]) });
            trip.invoices.push(inv);
          }
        }
        trips.push(trip);
        S.log.push(`${trip.res} ${trip.guest} ${trip.status} ${trip.invoices.length} inv`);
      }
      S.out = JSON.stringify({ trips });
      if (window.__hdKey) {
        const r = await fetch((window.__hdBase || "https://host-desk-production.up.railway.app") + "/api/sync/turo", { method: "POST", headers: { "Content-Type": "application/json", "X-Sync-Key": window.__hdKey }, body: S.out });
        S.posted = r.status + " " + (await r.text());
      }
    } catch (e) { S.err = String(e && e.stack || e); }
    f.remove(); S.done = true;
  })();
  return "started";
})();
