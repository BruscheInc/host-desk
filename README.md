# Host Desk

Jose's Turo hosting desk: one place for the three Teslas.

- **Overview**: this month's earnings per car, trips that still need a welcome message, tolls to invoice.
- **Trips**: every trip from Turo's earnings export, with the full earnings breakdown. On-trip and post-trip EV charging are always shown as separate lines.
- **Tolls**: NTTA TollTag tolls matched to trips by plate and time, what's still to invoice, and the 90-day deadline. "Invoiced" uses the larger of the invoices recorded here and the tolls Turo's export shows the guest paid.
- **Invoices**: every invoice sent to a guest, line by line (tolls, on-trip EV, post-trip EV, airport fee, and so on).
- **Earnings**: per car, per month.
- **Shared car**: the monthly split for YKL6952.
- **Messages**: welcome templates and saved replies; Claude drafts guest replies (nothing is sent).

## Keeping it up to date
Click **Import files** and drop in:
1. Turo → Business → Earnings → Export (CSV)
2. NTTA → Transaction history (XLSX)

Imports are safe to repeat: they only add what's new or changed.

## Running
Node 20+, Postgres. Variables: `DATABASE_URL`, `ADMIN_EMAIL` + `ADMIN_PASSWORD` (create the first login), optional `ANTHROPIC_API_KEY` for reply drafts.
All times are Central (America/Chicago).
