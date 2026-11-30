/**
 * Jose's welcome message, in his own format (see the turo-welcome-message skill).
 * Three versions: pickup at home, delivery to an address, and DFW airport.
 * The bodies live in the database (hk_templates) so they can be edited in the app;
 * these are the defaults it is seeded with.
 */
const HOME = "512 Covey Lane, Mesquite, TX 75150";

const KEY_PARA = (beforeWhat) =>
  `Important: There is no physical key with the vehicle. Your phone, through the Tesla app, is the vehicle key. Please accept the invitation before ${beforeWhat}. If you don't already have a Tesla account, you'll be prompted to create one when accepting the invitation.`;

const DFW_BLOCK = `DFW Pickup Instructions:

From your terminal, take the purple Rental Car Center shuttle.

Go to the Peer-to-Peer Turo Lot at:
2424 E 38th St, Dallas, TX

Open your Tesla app to locate and unlock the vehicle.

DFW Lot Capacity:

Please check lot capacity before pickup and return:
https://app.parkmycarshare.com/current-occupancy/DFW_TURO

DFW Return Instructions:

If spaces are available, return the vehicle to the Peer-to-Peer Turo Lot at 2424 E 38th St.

If the lot is full, use the alternate return location at 2400 South Airfield Drive.

Do not pull a parking ticket. The gate will open automatically.`;

const CLOSE = `Please note that only the primary driver listed on the reservation may pick up the vehicle and must be present at the start of the trip, per Turo's policy.

If you have any questions before or during your trip, feel free to reach out.`;

const HEAD = `Hi {name},

Welcome!

Your trip is scheduled from {start} through {end}.`;
const LICENSE = `Please complete your driver's license verification in the Turo app within 24 hours of your trip start time.`;

const DEFAULTS = {
  welcome_home: `${HEAD}

Pickup Location:

📍 {address}

${LICENSE}

Shortly before your trip begins, you'll receive a Tesla app invitation. This will allow you to use your phone as the vehicle key and view the vehicle's location for pickup.

${KEY_PARA("arriving for pickup")}

${CLOSE}`,
  welcome_delivery: `${HEAD}

Delivery Location:

📍 {address}

${LICENSE}

Shortly before your trip begins, you'll receive a Tesla app invitation. This will allow you to use your phone as the vehicle key and view the vehicle's location.

${KEY_PARA("pickup")}

${CLOSE}`,
  welcome_dfw: `${HEAD}

Delivery Location:

📍 Dallas/Fort Worth International Airport (DFW)

${LICENSE}

Shortly before your trip begins, you'll receive a Tesla app invitation. This will allow you to use your phone as the vehicle key and view the vehicle's location for pickup.

${KEY_PARA("arriving")}

${DFW_BLOCK}

${CLOSE}`,
};

function kindFor(pickup) {
  const p = String(pickup || "").toLowerCase();
  if (/dfw airport|2400 aviation|dallas\/fort worth/.test(p)) return "welcome_dfw";
  if (p.startsWith("512 covey")) return "welcome_home";
  return "welcome_delivery";
}

// "2026-11-20T14:00:00" -> "Friday, November 20 at 2:00 PM"
function longDate(ts) {
  const [d, t] = String(ts).split("T");
  const [y, m, day] = d.split("-").map(Number);
  const [hh, mm] = (t || "00:00").split(":").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  const mo = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
  const h12 = ((hh + 11) % 12) + 1;
  return `${wd}, ${mo} ${day} at ${h12}:${String(mm).padStart(2, "0")} ${hh < 12 ? "AM" : "PM"}`;
}

const LICENSE_RE = /Please complete your driver's license verification in the Turo app within 24 hours of your trip start time\./;
const DROP_Q = "Is this a hotel or a residence? If there's a specific spot where you'd like the car dropped off, just let me know. Our drop-offs and pickups are contactless, so the car will be waiting for you there.";

// Hours from now until the trip starts. Trip times are Central clock text; the server runs on Central time (TZ=America/Chicago).
function hoursUntil(ts, now = new Date()) {
  const [d, t = "00:00"] = String(ts || "").split("T");
  const [y, m, day] = d.split("-").map(Number); const [hh, mm] = t.split(":").map(Number);
  return (new Date(y, m - 1, day, hh, mm) - now) / 36e5;
}
function whenWord(ts, now = new Date()) {
  const [d, t = "00:00"] = String(ts || "").split("T");
  const [y, m, day] = d.split("-").map(Number); const hh = Number(t.split(":")[0]);
  const start = new Date(y, m - 1, day), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((start - today) / 864e5);
  const part = hh < 12 ? "morning" : hh < 17 ? "afternoon" : "evening";
  return days <= 0 ? `today` : days === 1 ? `tomorrow ${part}` : `soon`;
}

function render(body, trip, now = new Date()) {
  const first = String(trip.guest || "").trim().split(/\s+/)[0] || "there";
  const nice = first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  const start = trip.start_at || trip.start;
  let out = body
    .replace(/\{name\}/g, nice)
    .replace(/\{start\}/g, longDate(start))
    .replace(/\{end\}/g, longDate(trip.end_at || trip.end))
    .replace(/\{address\}/g, trip.pickup || HOME);
  // Already inside the 24 hours: ask for the license check right away instead.
  if (hoursUntil(start, now) <= 24) out = out.replace(LICENSE_RE, `Since your trip starts ${whenWord(start, now)}, please complete your driver's license verification in the Turo app as soon as possible.`);
  // Deliveries: ask where they want the car, right under the address.
  if (/Delivery Location:/.test(out) && !/Dallas\/Fort Worth International Airport/.test(out) && !out.includes("hotel or a residence"))
    out = out.replace(/(Delivery Location:\n\n📍[^\n]*(?:\n[^\n]+)*)/, `$1\n\n${DROP_Q}`);
  return out;
}

module.exports = { DEFAULTS, kindFor, render, longDate, HOME };
