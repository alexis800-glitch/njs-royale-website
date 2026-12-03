# Ticketing database: isolation plan and migration review

**For Mrs. Shuler's approval. Nothing in here has been executed.**

**Written for Mrs. Shuler and whoever administers the NJS databases.** §4 onward is
technical and is the migration review requested; §1–§3 and §7 are the parts that need
a decision.

Branch `feat/event-ticketing`, draft PR #32. No migration has been applied to any
database. No database has been created or provisioned. No production resource has been
touched.

---

## 1. What is being asked for

**One new, empty PostgreSQL database, used by nothing except event ticketing, reachable
only from the protected Preview deployment.**

That is the whole request. Specifically **not** being asked for:

- any change to the Production database or the `registrations` table;
- any change to production DNS, domains or the Vercel Production environment;
- a Neon branch of the existing project (see §3 — this is the dangerous option);
- live payment credentials, which remain a separate decision.

Once it exists and the migration is applied, the nine PostgreSQL concurrency tests and
the ten restart-and-multi-instance tests run against it, and the single largest open
question — whether this platform can be trusted not to oversell when Vercel runs many
instances — gets an answer that is evidence rather than argument.

---

## 2. Why a separate database rather than the one the website already has

The site already has a Postgres database holding the First Look and Founding Guest
`registrations` table. Putting the ticketing schema in it would be the path of least
resistance and it is the wrong answer, for four reasons:

**Blast radius.** The ticketing schema is new, unexercised against a real database, and
will be iterated on during December. Rebuilding it from scratch is a normal thing to
want to do, and `rollback_ticketing.sql` exists for exactly that. In a shared database
one careless rollback sits a few characters away from the live guest registration data.

**Different retention, different rules.** Registrations are marketing consents.
Ticketing orders are financial records that Finance will reconcile months later. They
have different retention periods, different lawful bases and different people who ought
to be able to read them. One database makes that one conversation instead of two.

**Credentials.** The ticketing Preview deployment needs a working connection string.
If that string is the live database's, then anyone who can read Preview's environment
can read the live registrations. A separate database means the Preview credential is
worth nothing outside ticketing.

**This project has already been bitten once.** `docs/registration-meta-verification.md`
records that Neon's Vercel integration was creating preview branches **copy-on-write
from Production, including its data** — so every preview branch would have contained a
copy of real guest registrations, readable by anyone who could open a Preview
deployment. It was caught while Production was still empty. The standing rule from that
incident is that preview branching stays off and `DATABASE_URL` is set manually per
environment. Nothing in this plan may reintroduce that mechanism.

---

## 3. The three ways to provide it, and the recommendation

### ✅ Recommended — a **new Neon project**, separate from the website's

A new Neon project has its own compute, its own roles and its own connection strings. It
shares nothing with the registrations database: there is no parent branch to clone, no
shared role, and nothing to get confused about in the Vercel dashboard.

Neon's free tier covers a database of this size comfortably. If NJS prefers everything
in one place, a paid project is a small, predictable cost — and it is the kind of cost
worth paying for the words "the ticketing work cannot touch the guest data" to be
literally true rather than a matter of care.

### ⚠️ Acceptable — a new, **empty** branch in the existing Neon project

Workable if NJS would rather not manage a second project, **provided the branch is
created empty and NOT from the Production branch.** A branch created the normal way is a
copy-on-write clone of its parent, which means a copy of every guest registration. That
is the exact mechanism the earlier incident turned on.

If this option is chosen, the thing to verify afterwards is not the branch's name but its
contents: `scripts/migrate-ticketing.ts` refuses to run against any database containing a
`registrations` table, so a mistake here fails loudly rather than silently. That check is
in the script, not in this document.

### ❌ Not acceptable — the existing database, or a branch cloned from Production

For the four reasons in §2. The migration runner refuses both.

---

## 4. How the isolation is enforced in code, not in a document

A plan can be followed carefully and still be got wrong at 11 p.m. in December. So the
separation is mechanical:

| Mechanism | Where | What it prevents |
|---|---|---|
| Ticketing reads **only** `TICKETING_DATABASE_URL` | `lib/ticketing/server.ts` | Deploying this branch anywhere that has `DATABASE_URL` set — which is everywhere, including Production — cannot point the ticketing schema at the registrations database. There is **no fallback**, deliberately. |
| Refuses if `TICKETING_DATABASE_URL` equals `DATABASE_URL`, `POSTGRES_URL`, or either unpooled relative | `lib/ticketing/server.ts`, `scripts/migrate-ticketing.ts`, `scripts/ticketing-staff.ts`, `tests/ticketing-postgres.test.ts` | Somebody copying the live string into the new variable. All four refuse to start. |
| Refuses if the target database contains a `registrations` table | `scripts/migrate-ticketing.ts` | The case the variable names cannot catch: a correctly-named variable pointing at the wrong database. Checked against the database itself. |
| Unset variable means the **in-memory** store | `lib/ticketing/server.ts` | A deployment with no ticketing database silently connecting to somewhere real. It gets the fixture that cannot sell a ticket and says so. |
| Default is a **dry run** | `scripts/migrate-ticketing.ts` | Applying by reflex. `scripts/migrate.mjs` applies by default, which was right for one idempotent table; this applies two migrations to a database that will hold money records, so it has to be asked for. |
| Rollback needs `--confirm <database>` typed by hand | `scripts/migrate-ticketing.ts` | A destructive command arriving from shell history. |

`TICKETING_DATABASE_URL` should be set **on Preview only** and left unset on Production,
where every ticketing surface 404s anyway.

---

## 5. Migration review

Two migrations, both written, neither applied.

### `001_ticketing.sql` — orders, payments, tickets, admissions

| Table | Holds | Notes |
|---|---|---|
| `ticket_events` | The event | Mirrors the catalogue; the code stays authoritative for December 19 |
| `ticket_categories` | Regular, VIP, Table for 6 | `price_minor` and `capacity` are **nullable**, and null means *unknown*, never *free* or *unlimited* |
| `ticket_orders` | Guest name, email, telephone, total, status | Personal data. No card data, ever |
| `ticket_order_lines` | What was bought, at what price | Snapshots the category name, price and admits-per-unit, so a later rename or repricing cannot rewrite a sold order |
| `ticket_capacity` | One counter row per category | **The oversell defence.** See below |
| `ticket_payment_events` | Every provider notification | `unique (provider, provider_ref)` is the whole of duplicate-webhook handling |
| `ticket_transfer_declarations` | What the guest *says* they sent | Evidence of nothing |
| `ticket_transfer_verifications` | What Accounts *found* | `bank_reference` unique, so one statement line cannot pay for two orders |
| `tickets` | Serial, admits, admitted, QR payload | **The duplicate-scan defence.** See below |
| `ticket_admissions` | Every admission | Append-only. Never updated, never deleted |

### `002_staff_accounts.sql` — named staff accounts (D7)

| Table | Holds |
|---|---|
| `ticket_staff_accounts` | One row per person: username, display name, one role, scrypt passphrase hash, lock state |
| `ticket_staff_sessions` | SHA-256 of a bearer token, its expiry, and whether it was revoked |
| `ticket_staff_audit` | Append-only: sign-ins, failures, suspensions, resets |

It also adds `staff_account_id` to `ticket_admissions` and
`ticket_transfer_verifications`, nullable and `on delete set null` — so losing an account
never deletes the record of an admission. See `docs/ticketing-staff-accounts.md`.

### Capacity constraints — how overselling is actually prevented

```sql
constraint ticket_capacity_not_oversold check (allocated <= capacity)
constraint tickets_not_over_admitted    check (admitted  <= admits)
```

Two CHECK constraints, and they are where correctness lives. Not in the application.

An order allocates with **one statement that both tests and increments**:

```sql
update ticket_capacity set allocated = allocated + $n, capacity = $cap
 where event_id = $e and category_id = $c and allocated + $n <= $cap
```

Under PostgreSQL's default READ COMMITTED isolation, a second transaction issuing the
same statement **blocks** on the row lock, and when the first commits it **re-evaluates
its WHERE clause against the new row version**. So exactly one wins. A `select sum(...)`
followed by an `update` would not have that property: both transactions would read the
same total and both would proceed, which is why a counter row is used rather than a
derived sum.

If the guard is ever wrong, the CHECK refuses the transaction and the guest sees a
refusal rather than NJS having sold a seat that does not exist. Having both is the point:
the guard gives a readable message, the constraint gives the guarantee.

The trade-off is that a counter has to be decremented when a hold lapses or an order is
cancelled or refunded. `release_lapsed_ticket_holds()` does that for lapsed holds, the
adapter does it on a status transition out of a capacity-holding status, and the
reconciliation report compares the counter against the orders so a drift is visible
rather than silent. The decrement is clamped at zero, because a negative counter would
read as free capacity that does not exist — clamping turns the worst case into "slightly
too full", which turns away a guest rather than overselling one.

### Transaction boundaries

| Operation | In one transaction | Why it has to be |
|---|---|---|
| `createOrder` | Seed event/category rows → check idempotency → allocate capacity per line → insert order → insert lines | An order that exists without its allocation oversells; an allocation without its order loses capacity forever. A mixed basket is refused **whole**, so nothing is allocated from the line that would have fitted |
| `transitionOrder` | Compare-and-set the status → release capacity if the new status no longer holds it | A status change that releases capacity, without the decrement, leaves the event permanently reading fuller than it is |
| `saveTickets` | `select … for update` the order → check for existing tickets → insert | Without the row lock, two fulfilment attempts both find no tickets and both insert a set |
| `admit` | Guarded increment on `tickets` → insert the admission row | A refused scan must leave no audit row; a successful one must not be lost |
| `setPassphraseHash` / `setStatus('suspended')` | Update the account → revoke every live session | Otherwise the person whose credential was compromised keeps a working session through the reset meant to stop them |
| `expireLapsedHolds` | The whole `release_lapsed_ticket_holds()` function, one statement | Reading the lines, deciding, then decrementing would race with a concurrent purchase |
| Each migration file | One transaction | PostgreSQL has transactional DDL, so a migration that fails half way leaves the schema exactly as it was rather than in a state nobody has a name for |

Capacity release runs in its **own** transaction before `createOrder`'s, rather than
inside it. The sweep touches many rows, and holding those locks for the length of a
purchase would make two unrelated simultaneous purchases contend on each other.

### Rollback procedure

`lib/ticketing/migrations/rollback_ticketing.sql`, run via
`scripts/migrate-ticketing.ts --rollback --confirm <database>`.

It drops every ticketing table in dependency order, in one transaction, and:

- **does not** touch `registrations` — every `DROP` names its table explicitly rather
  than using a schema-wide drop, so even pointed at the wrong database, registrations
  survives;
- **does not** drop the `pgcrypto` extension, which registrations uses for
  `gen_random_uuid()`;
- **does not** use `cascade` — if an unknown dependency exists, the drop fails loudly
  rather than quietly taking something else with it;
- is kept **outside** the numbered sequence so no runner can pick it up by applying
  everything in the directory.

**The honest limit on it.** This is a rollback for the isolated test and Preview
database, before any real sale. **After the first real ticket is sold it is not a
rollback, it is data destruction**, and a schema change after that point is a forward
migration — 003, 004 — that preserves rows. There is no rollback from having taken
somebody's money. The file says so at the top, and the runner demands the database name
typed by hand.

### Review notes, including a defect this review found

**One defect, found and fixed.** `release_lapsed_ticket_holds()` returned a count of
every order already sitting in `expired` with no hold, rather than the orders that call
had just released. The count therefore grows for the life of an event: the second sweep
of an evening would report the first sweep's work as its own, and anyone logging the
figure would see holds being released that nothing had released. Fixed to count from the
set of rows the statement actually expired. The test that proves it is written and
skipped, like the rest of §6.

**Three things worth NJS knowing about the schema as it stands:**

1. **The code is authoritative for prices and capacities, not the database.** The adapter
   upserts the event and its categories from the catalogue on the order path, so that
   pointing at a fresh database needs no separate seeding step — the step somebody forgets,
   on the day. The consequence is that `ticket_capacity.capacity` follows the catalogue.
   Once capacities are managed by Ticketing Administration rather than by a deployment
   (a natural follow-on to **D2**), that direction should reverse.
2. **There is still no scheduler.** `release_lapsed_ticket_holds()` exists but nothing
   calls it periodically; expiry happens on the order path, so a lapsed hold can sit with a
   stale status until somebody next tries to buy. The outstanding-payments report flags
   that rather than hiding it. A real deployment wants both — this on a timer **and** the
   check on the order path (**D19**).
3. **Retention is undecided.** These tables will hold guest names, emails and telephone
   numbers alongside financial records, indefinitely, because nothing deletes them. That
   needs a decision, and it is a new one: **D20** below.

---

## 6. What runs once this is approved

Nineteen tests, all written, none ever executed.

**Nine on the schema's constraints** (`tests/ticketing-postgres.test.ts`, part one), using
two real connections racing each other, which is the only way to test a race:

1. the migrations apply, and applying them twice changes nothing;
2. two connections cannot both take the last ticket;
3. the capacity constraint refuses an over-allocation outright;
4. a redelivered webhook inserts one payment event, with its initialisation event
   alongside rather than colliding;
5. one bank statement line cannot verify two orders;
6. two gates cannot both admit the same single-admission ticket — and the refused scan
   leaves no audit row;
7. a Table for 6 admits six across separate scans and refuses a seventh;
8. an offline queue replayed twice records each admission once;
9. releasing lapsed holds returns capacity and counts only what it released.

**Ten on the adapter, across restarts and instances** (part two). An "instance" here is a
separate connection pool — which is not a *simulation* of two Vercel serverless
instances, it **is** that condition; the database cannot tell the difference:

10. orders, payment records, tickets and admissions survive a process restart, and a
    ticket admitted before the restart is still refused after it;
11. two instances cannot both sell the last ticket;
12. four instances and twenty orders against a capacity of seven never oversell, and the
    successful orders account for exactly what is allocated;
13. two instances scanning one ticket at once admit it once;
14. a table admitted in two groups from two instances totals six, never seven;
15. a webhook redelivered to a *different* instance settles the order once;
16. releasing a hold on one instance frees capacity for another;
17. a staff session established on one instance is recognised by another, and suspending
    on one takes effect on the other at once;
18. an admission records which staff account made it, and still resolves after a restart;
19. money survives as an exact integer, with no floating-point drift.

They skip unless `TICKETING_TEST_DATABASE_URL` is set, and refuse if it matches the live
connection string. **A disposable database for the tests is better than the Preview one**,
because they create and drop rows freely; a second empty branch or a local container is
ideal.

---

## 7. Approved — and what happens next

**Approved by Mrs. Shuler, 2 December 2026**, with these decisions:

| | Decision | Where it is reflected |
|---|---|---|
| 1 | A new, empty Neon project dedicated to ticketing development | [ticketing-provisioning-runbook.md](ticketing-provisioning-runbook.md) §1 |
| 2 | Credentials managed by Veridion; no secrets in GitHub, chat or logs | Runbook §7 records identifiers only |
| 3 | The ticketing database is configured for **Preview only** | Runbook §2 |
| 4 | A separate disposable database for the 19 tests | Runbook §1 — two databases, one branch |
| 5 | **D20 retention stays open** pending Finance and legal approval, before any real customer data is collected | Runbook §6 |
| 6 | Verify Neon–Vercel preview branching is still disabled before provisioning | Runbook §4 step 0 — **needs console access I do not have** |

Entrance policy confirmed as **fail-closed**: no admission without successful online
verification. Already implemented and tested — see
[ticketing-gate-operations.md](ticketing-gate-operations.md).

**The exact proposed identifiers, the isolation verification and the dry-run results are in
[ticketing-provisioning-runbook.md](ticketing-provisioning-runbook.md)**, which is the
document now awaiting review. Nothing has been provisioned.

### The questions this plan originally asked, for the record

| | Decision | Why it blocked |
|---|---|---|
| **1** | **May a new, empty ticketing database be created** — and as a new Neon project (recommended) or an empty branch in the existing one? | Nothing in §6 can run without it |
| **2** | **Who provisions it and holds the credential?** | The connection string has to reach Vercel's Preview environment, and it should not travel through a chat message |
| **3** | **Confirm `TICKETING_DATABASE_URL` is set on Preview only**, never Production | Production 404s every ticketing surface; a connection string there would be a credential with no purpose |
| **4** | **A second disposable database for the test suite**, or may the tests run against the Preview one? | The tests create and drop rows. Against Preview they would disturb whatever is being demonstrated |
| **5** | **D20 (new): how long are ticketing records kept?** Orders hold guest names, emails and telephone numbers next to financial records. Finance will want the money records for years; the personal data probably should not be kept that long | Nothing deletes anything today. A decision now is cheaper than a clean-up later |
| **6** | **Confirm the Neon–Vercel integration is still disconnected** and preview branching still off | It is the mechanism that nearly put a copy of real guest registrations into every preview deployment |

The full sequence now lives in
[ticketing-provisioning-runbook.md](ticketing-provisioning-runbook.md) §4, with one change
from the sketch that was here: **the test database is migrated first, not Preview.** No
PostgreSQL server has ever parsed these migrations, so the first apply should land in the
database that exists to be thrown away.

---

## 8. What remains out of scope, unchanged

No merge. No deployment to production. No live Paystack credential, no merchant
activation, no real payment. No guest-room reservations. No Zoho or VAP integration. No
customer-facing activation. No production DNS change. PR #29 and the Aiosell booking
prototype untouched. Prices and capacities still unapproved, still absent from the
catalogue, and still enforced as absent by a test.
