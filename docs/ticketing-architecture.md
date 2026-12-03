# NJS Royale event ticketing — Phase 1 assessment and prototype

**Status: prototype on `feat/event-ticketing`. Not merged, not deployed to production, no live payments, no merchant activation, no real tickets.**

Written for Mrs. Shuler, Marketing and Finance, with a technical section for whoever
builds Phase 2. Sections 1–4 and 9 need no technical background; sections 5–8 do.

---

## 1. What exists today

A working ticketing engine and the three interfaces around it, for the
December 19, 2026 opening:

| Surface | What it does | Where |
|---|---|---|
| Event page | Shows the three categories, takes a selection and guest details, starts a payment | `/events/phase-one-opening` |
| Order page | The guest's reference, status and QR tickets | `/events/phase-one-opening/order/<reference>` |
| Mock checkout | Stands in for the payment provider's own page; offers success, decline and abandonment | `/events/mock-checkout` |
| Dashboard | Sales, capacity, outstanding payments, admissions, reconciliation | `/ticketing-admin` |
| Entrance console | Scan, check and admit, including part of a table | `/ticketing-admin/gate` |

A guest can choose tickets, enter their details, pay by card through a mock
provider, and receive QR tickets that the entrance console then validates and
refuses on a second scan. That whole journey runs today and is covered by
automated tests on desktop and on a phone.

**None of it exists on the public website.** Every ticketing page and API returns
"not found" on production. This was verified by *building* with the production
setting and then serving that build, not merely by starting a build made without
it — the distinction matters, because a page built one way and served another can
give a false result.

## 2. What is deliberately absent

These are not oversights. Each is a decision NJS has not made, and the system
refuses rather than guessing:

- **No prices.** The approved catalogue carries no price for any category. A test
  fails the build if one appears. To exercise the journey, preview deployments
  apply obviously-round placeholder amounts, and every one is labelled *"Indicative
  placeholder — not an NJS price"* wherever it is shown.
- **No capacities.** Unknown capacity is treated as *unknown*, not unlimited, and
  no ticket can be sold against it. Overselling is the one failure a guest cannot
  be apologised out of — they have paid, they have travelled, and there is no seat.
- **No benefits.** Each category shows only what it structurally *is*. "Reserved
  seating for six" follows from admitting six people; "complimentary champagne"
  would be an invention, so it is not there.
- **No NJS bank account.** The transfer flow does not print an account number,
  because a fabricated one would send a guest's money into the void. It says the
  details will be sent by email.
- **No live payments.** Only a mock provider runs. The Paystack adapter refuses any
  key that is not a test key, and authorising live payments requires changing a
  constant in a reviewed commit — not a setting in a dashboard.
- **No database.** The Postgres adapter, both migrations and a rollback are written;
  no database has been provisioned and no migration has been applied. Unset
  `TICKETING_DATABASE_URL` means the in-memory store, which cannot sell a ticket and
  says so — rather than a silent connection to somewhere real. See
  [ticketing-database-plan.md](ticketing-database-plan.md), awaiting approval.
- **No offline admission.** Fail-closed is the policy: a ticket cannot be admitted
  when central verification is unreachable. The offline path is written,
  instrumented and disabled, and enabling it needs management approval in writing
  and a reviewed commit, because the risk it accepts is commercial rather than
  technical. See [ticketing-gate-operations.md](ticketing-gate-operations.md).

## 3. The three categories, as modelled

| Category | Admits | Price | Capacity |
|---|---|---|---|
| Regular | 1 guest | *awaiting NJS* | *awaiting NJS* |
| VIP | 1 guest | *awaiting NJS* | *awaiting NJS* |
| Table for 6 | 6 guests | *awaiting NJS* | *awaiting NJS* |

The **Table for 6** is the one that shapes the design. It is sold as **one ticket
admitting six**, not six tickets — a party should not have to distribute six codes
among themselves to sit at one table. The gate counts admissions against that
allowance, so a table party may arrive **together or in instalments**: four at
eight o'clock and two at ten is the ordinary case, and the console is built around
it rather than treating it as an exception.

## 4. How a guest's money becomes a ticket

**Card payment**

1. The guest chooses tickets and enters their details.
2. The **server** computes the amount from its own catalogue and holds the
   capacity for 20 minutes. The browser never says what anything costs.
3. The guest is sent to the payment provider's own page. NJS never sees a card
   number, an expiry or a security code — which is also what keeps NJS's PCI DSS
   obligations at the lightest level.
4. The provider tells us the outcome two ways: a signed notification to our server,
   and the guest's return to a callback URL.
5. **Arriving at the callback proves nothing.** Anyone can visit that URL with any
   reference. So the server asks the provider directly what happened, and compares
   the amount against its own copy of the order.
6. Only then are tickets issued.

**Bank transfer**

1. The guest reserves; the capacity is held for 48 hours.
2. They are told the amount and asked to use their order reference as the
   narration.
3. **NJS Accounts confirm the funds against the company statement.** A screenshot
   is not confirmation and there is no screen anywhere in this system that accepts
   one. The amount Accounts enter is checked against the order, so a short payment
   cannot quietly issue a full set of tickets.
4. Only then are tickets issued.

Paid and fulfilled are **separate states**, deliberately. If a payment succeeds but
ticket generation fails, the guest's order reads *paid* and fulfilment is retried.
Their payment is never disowned because delivery broke.

## 5. The gate, and one limitation stated plainly

A scan has to establish four things:

1. **Is it genuine?** — the signature, verifiable offline with no lookup.
2. **Which ticket is it?** — the code carries only a serial; the category and
   admission count come from NJS's own record, so a code cannot claim to be VIP
   when it was sold as Regular.
3. **Is it for this event, and still valid?**
4. **Has it already been used?**

The first three work offline. **The fourth cannot.** A signature proves a ticket is
genuine; it cannot prove it is unused, because a photograph of a genuine ticket
carries a genuine signature. Distinguishing the first scan from the second requires
a record of the first, somewhere both gates can see.

So: **two gates working offline at the same moment can each admit the same ticket.**
That window is real and is not designed away. It is bounded instead — every offline
admission is flagged, the dashboard reports suspected duplicates, and the
operational answer is one connected device per entrance with offline as a degraded
fallback, not as normal running.

Claiming otherwise would be the dangerous thing. A system that reported "validated
offline" as though it meant single-use would hand NJS a false assurance at exactly
the moment nobody can check.

## 6. Roles

| Role | Can | Cannot |
|---|---|---|
| Ticketing Administration | Configure events, cancel unpaid orders, issue/void/reprint tickets, see sales | Refund, confirm a transfer |
| Finance | Confirm transfers, refund, reconcile, see all money | Admit at a gate |
| Entrance Staff | Scan and admit, see admissions | See any revenue figure, or read any order |
| Management | Read everything | Change anything |

The separation that matters most: **entrance staff see no money.** This is enforced
on the server — the reports endpoint leaves those sections out of the response
entirely, rather than sending them to be hidden in the page, so there is nothing to
read in a browser's network tab.

**The permission model is real, and the sign-in behind it has now been built —
but is not yet in force.** Named staff accounts, session tokens, scrypt
passphrases, per-account lockout, suspension that revokes a live session, and an
append-only audit trail are implemented and tested. The per-role shared keys still
work until accounts are provisioned, because flipping the switch with an empty
staff table would lock NJS out of its own dashboard.

The permission model itself did not change: routes still ask `can(role, permission)`,
and entrance staff still see no money. Only how the role is established changed.
Retiring the shared keys is one constant — `NAMED_STAFF_ACCOUNTS_REQUIRED` — and the
sequence is in [ticketing-staff-accounts.md](ticketing-staff-accounts.md) §6. It
needs the database first, because a session has to outlive a cold start and be
visible to every instance. See decision **D7**.

## 7. Technical notes

### Reuse beyond December 19

The engine is built around an `Event` with `TicketCategory` rows. A rooftop evening,
a restaurant sitting, a swimming-academy term or a cinema screening is a new event
and its categories — not a new engine, a new payment integration or a new gate. The
`admits` field already generalises "a table seats six" to "a lane holds eight" or
"a screening row holds four".

Per the brief, Phase 1 is scoped to a reliable December 19 MVP. The reusability
above is structural, and no second experience has been built.

### Storage — the one true prerequisite

The prototype runs on an **in-memory store, which cannot sell a ticket.** It is
per-instance and not durable: Vercel runs many instances, each with its own memory,
so two guests on two instances would both be sold the last VIP ticket, and a restart
loses every order, ticket and admission.

Three requirements are impossible without one shared transactional store —
preventing overselling, refusing a duplicate scan, and reconciling a bank statement
months later.

**The Postgres adapter is now written** (`lib/ticketing/postgresStore.ts`), along
with both migrations and a rollback. **Nothing has been applied and no database has
been provisioned**, and the in-memory store remains in use everywhere until one is.

Overselling is prevented by a capacity counter plus a `CHECK` constraint rather than
a `SELECT sum(...)`, because two transactions can both read the same sum under
Postgres's default isolation and both proceed. The adapter uses a guarded update —
one statement that both tests the condition and makes the change — so a second
transaction blocks on the row lock and re-evaluates against the committed value.
Correctness lives in the constraint, not in the adapter; having both means the guard
gives a readable message and the constraint gives the guarantee.

Nineteen tests would prove it, using independent connections and separate pools —
which is not a simulation of two serverless instances but that exact condition.
**None has ever run.** Ten of them cover survival across a process restart and
agreement between instances, which the in-memory store cannot be asked about at all.
The plan, the full migration review, the transaction boundaries and the rollback
procedure are in [ticketing-database-plan.md](ticketing-database-plan.md).

### Paystack — one unresolved detail

Implemented from the published documentation: `POST /transaction/initialize` with
the amount in kobo, `GET /transaction/verify/:reference`, and the explicit warning
that visiting the callback does not confirm payment.

**Paystack has moved to a newer webhook signing scheme** using a dedicated `whsec_`
signing secret, a `t=<timestamp>,v1=<signature>` header and a 300-second tolerance;
the legacy `x-paystack-signature` header is deprecated and stops being sent once the
secret key is deleted. The page specifying the new scheme refuses automated clients,
so **the exact header name could not be confirmed.** Rather than guess it, the modern
verifier is written and tested but not wired in, and the legacy header is read for
now. See decision **D6**. Building only on the legacy scheme would be building on
something already on its way out.

### QR codes

Generated by a self-contained encoder — no new dependency ships to a gate device.
It is **verified rather than trusted**: `scripts/verify-qr.mjs` compares module
matrices against an independent encoder and reads our own symbols back with an
independent decoder.

That caught a real defect during development: one format-information cell mapped to
the wrong coordinate, which shifted every subsequent bit by one. The symbols still
looked like QR codes and still scanned — they simply decoded to the wrong thing.
"It renders" is not evidence that a ticket will work at a gate.

Payloads stay inside the QR alphanumeric character set, which makes the symbol about
a third smaller, so the printed modules are larger and scan from further away in
poor light.

## 8. Testing

| Suite | Count | Covers |
|---|---|---|
| Unit and integration | 337 passed | Pricing, capacity, idempotency, signatures, roles, reports, payment boundary |
| ⤷ of which synthetic UAT | 64 | 400 booking attempts at volume, the dashboard against its own ledger, the gate |
| ⤷ of which staff accounts | 26 | Passphrase storage, uniform refusals, lockout, revocation, suspension |
| ⤷ of which gate policy | 13 | Fail-closed, the mid-scan outage, recovery, what offline cannot establish |
| PostgreSQL | 19 **prepared, skipped, never run** | Nine on the schema's constraints, ten on restarts and multiple instances. Needs D16 |
| Browser | 104 (desktop + phone) | The full journey, the gate, the dashboard, role separation, the staff HTTP surface |
| QR verification | 9 matrices + 15 round-trip decodes | Against independent encoder and decoder |

The synthetic UAT round is reported in full in [ticketing-uat-report.md](ticketing-uat-report.md):
400 reproducible booking attempts against fictional prices held in test fixtures, every
payment outcome, 282 gate admissions, 42 re-scans all refused, and the three corrections
that round produced. Its figures regenerate with `node --no-warnings scripts/ticketing-uat-figures.ts`.

Typecheck clean. The suite is written around what would actually cost NJS money:
two orders racing for the last ticket; the same code at two gates at once; a short
bank transfer; a payment for the wrong amount in either direction; a Regular ticket
re-signed as VIP; a seventh guest on a table for six; a refund the provider refuses.

**Five real defects were found by these tests and fixed**, including a payment-event
key collision that silently discarded every success record and left refunds unable
to find the transaction to reverse, and an entrance console that accepted any staff
key and only revealed a bad one at the first scan.

## 9. Decisions needed from NJS

Nothing below can be inferred, and the system refuses rather than guessing.

### Marketing and Mrs. Shuler

| # | Decision | Blocks |
|---|---|---|
| **D1** | **Price** of Regular, VIP and Table for 6 | Any sale |
| **D2** | **Capacity** of each category — how many exist | Any sale |
| **D3** | **Benefits** per category, as approved wording | Category descriptions |
| **D4** | **Is the ticket subtotal the final price?** Are taxes, VAT or a service charge added, and does NJS or the guest bear the payment-processing fee? Until answered, every figure is labelled a subtotal | Showing a payable total |
| **D5** | **When do sales open**, and do they close before the event or continue at the door? | Sales status |

### Finance

| # | Decision | Blocks |
|---|---|---|
| **D6** | **Paystack merchant account** — and confirm the current webhook signing scheme's header name with Paystack | Live card payments |
| **D8** | **NJS company bank account** for transfers — bank, account name, account number | Transfer instructions |
| **D9** | **Refund and cancellation policy** — is a ticket refundable, until when, and is there a fee? | Refund workflow |
| **D10** | **How long may a transfer be held?** Currently 48 hours, a working default, not policy | Hold expiry |
| **D11** | **Who in Accounts confirms transfers**, and what is the approval path? | Transfer sign-off |

### Operations

| # | Decision | Blocks |
|---|---|---|
| **D7** | **Staff accounts.** DESIGNED AND BUILT — see [ticketing-staff-accounts.md](ticketing-staff-accounts.md). Needs the list of named staff (**D7a**), who administers them (**D7b**), and a view on single sign-on (**D7c**) and two-factor for Finance (**D7d**). Needs D16 | Gate audit trail |
| **D12** | **How many entrances**, and how many scanning devices at each? | Gate deployment, and the rehearsal |
| **D13** | **Connectivity at the gate.** RESOLVED as policy: fail-closed is adopted, implemented and tested — a ticket cannot be admitted when central verification is unreachable. Confirm it, then arrange the backup connectivity (**D13a**) and rehearsal dates (**D13b**) in [ticketing-gate-operations.md](ticketing-gate-operations.md) | The entrance plan |
| **D14** | **Door sales?** If tickets may be bought at the entrance, that is a different flow | Scope |
| **D15** | **Ticket delivery.** Email is assumed. Which sending service? No email is sent today | Delivery |

### Technical, needing approval

| # | Decision | Blocks |
|---|---|---|
| **D16** | **Apply the database migrations** to an isolated database. The adapter, both migrations, the rollback and nineteen tests are written; nothing is applied and no database has been provisioned. **The plan and migration review awaiting approval is [ticketing-database-plan.md](ticketing-database-plan.md)** | Everything |
| **D17** | **Confirm preview deployment protection** is still in force for this branch, so the prototype is reachable only by NJS. *This could not be verified in this session* | Sharing the preview |
| **D20** | **Retention.** Orders hold guest names, emails and telephone numbers beside financial records, and nothing deletes them. Finance will want the money records for years; the personal data probably should not be kept that long | Nothing today; cheaper to decide now than to clean up later |
| **D18** | **Rate limiting** is per-instance and in-memory. A real sale wants it in the shared store or at the edge | Launch hardening |
| **D19** | **Hold expiry runs on the order path, not a schedule.** A lapsed hold can keep capacity until someone next tries to buy. A scheduled sweep is needed | Accurate availability |

## 10. Recommended order of work

1. **D16** — approve [ticketing-database-plan.md](ticketing-database-plan.md), provision
   one isolated database, apply the two migrations, run the nineteen PostgreSQL tests.
   Everything else depends on it, and it is the only item whose answer is evidence
   rather than a decision.
2. **D1, D2** — nothing can be sold without a price and a capacity. Marketing's figures
   drop into one fixture and the whole suite re-runs against them in minutes.
3. **D7a, D7b** — the list of named staff and who administers them. Then provision the
   accounts and take the switch-off sequence in
   [ticketing-staff-accounts.md](ticketing-staff-accounts.md) §6.
4. **D13a, D13b** — backup connectivity at each entrance, and the gate rehearsal in
   [ticketing-gate-operations.md](ticketing-gate-operations.md) §5. This is the largest
   remaining *operational* risk and it is not a software one.
5. **D6, D8** — the merchant account and the bank account.
6. **D15** — email delivery.
7. **D18, D19, D20** — launch hardening and retention.
7. A full rehearsal on Preview with real staff and real devices, including a
   deliberate connectivity failure at the gate.

## 11. What has not been touched

- The Aiosell booking prototype and PR #29 — untouched; this branch is cut from
  `main`, where that code does not exist.
- Guest-room reservations — not activated. Accommodation still opens with Phase Two
  on July 23, 2027.
- Zoho and VAP — outside this implementation, as instructed.
- The public website's design, content, dates and functionality — unchanged. A
  browser test asserts the homepage still carries both approved dates and that no
  ticketing surface has leaked onto it.
