# NJS Royale event ticketing — synthetic UAT report

**Written for Mrs. Shuler, Marketing and Finance, with a technical section for whoever
builds Phase 2.**

Branch `feat/event-ticketing`, draft PR #32. Nothing has been merged, nothing has been
deployed to production, no live payment credential exists, no database migration has
been applied, and no email has been sent to anybody.

---

## ⚠ The figures in this report are fictional

Marketing has not approved prices, capacities or benefits. To test the platform at all
it needs numbers, so this exercise used the synthetic values supplied for it:

| Category | Synthetic price | Synthetic capacity | Admits |
|---|---|---|---|
| Regular | ₦12,345 | 150 | 1 person |
| VIP | ₦45,678 | 60 | 1 person |
| Table for 6 | ₦123,456 | 20 tables | 6 people |

**These are not NJS prices and must never be presented as such.** They live in
`tests/fixtures/syntheticEvent.ts`, which is test-only code and is never imported by a
page, a route or a component. The approved catalogue in `lib/ticketing/catalogue.ts`
still carries `price: null`, `capacity: null` and no benefits, and three tests enforce
that:

- the approved catalogue contains no amounts;
- the synthetic amounts appear nowhere outside `tests/` (this one found my own
  explanatory comment quoting ₦12,345 and failed the build until I removed it);
- no route, page or component supplies its own catalogue.

Every revenue figure below is therefore **synthetic revenue in a synthetic ledger**. It
is a test of arithmetic, not a forecast.

---

## 1. Results at a glance

| Suite | Result |
|---|---|
| Unit and integration | **298 passed, 0 failed** (234 before this round, 64 new) |
| PostgreSQL concurrency | **9 prepared, 9 skipped — none has ever run.** See §6 |
| Browser (desktop 1440×900 and phone 390×844) | **86 passed, 0 failed** |
| QR verification against independent encoder and decoder | 9 matrix comparisons, 15 round-trip decodes, all passed |
| Typecheck | Clean |
| Production gate (built with `VERCEL_ENV=production`, then served) | Every ticketing surface 404; homepage and `/first-look` unaffected |

**Three defects were found and corrected in this round.** They are in §5.

### The two synthetic runs

Both use the same seed, so the same 200 invented guests buy the same baskets in the
same order every time the suite runs.

**Run A — 200 attempts at the capacities in the brief (150 / 60 / 20).** Demand exceeded
supply, which is the realistic case and the one worth testing.

| | |
|---|---|
| Booking attempts | 200 |
| Orders created | 157 |
| Refused because the category was full | 43 (42 sold out, 1 insufficient capacity) |
| Ended fulfilled | 82 |
| Ended expired (declined, abandoned, never paid, short transfer) | 57 |
| Ended refunded | 9 |
| Ended cancelled by the guest | 9 |
| Tickets issued | 193 (173 live, 20 voided by refund) |
| Synthetic verified revenue | ₦5,191,224 |
| Units sold against capacity | Regular 114/150, VIP 45/60, Table for 6 14/20 |

**Run B — the same 200 guests where capacity is not the constraint.** Needed because in
Run A the event sells out partway through and every later attempt is correctly refused,
which leaves the later payment outcomes untested. Run B gives every scripted outcome a
chance to settle.

| | |
|---|---|
| Orders created | 200 of 200 |
| Ended fulfilled / expired / refunded / cancelled | 106 / 71 / 12 / 11 |
| Tickets issued | 266 (239 live, 27 voided by refund) |
| Synthetic verified revenue | ₦6,950,436 |

Across both runs: **400 booking attempts, 357 orders, 459 tickets issued, 282 people
admitted at three entrances, and 42 re-scans of already-used codes — all 42 refused.**

---

## 2. The ten testing requirements, one by one

### 1. At least 200 customer booking attempts across the three categories ✅

400 attempts across two runs, every category exercised, including 20+ mixed baskets per
run. Mixed baskets are asserted rather than hoped for: they are the case where a
per-line capacity check and a per-order total can disagree, and they would be the least
tested path if the generator only ever bought one category at a time.

Reproducibility is itself tested: the same seed produces identical guests and baskets,
and a different seed does not.

### 2. Successful, failed, abandoned and duplicate payment scenarios ✅

Ten scripted outcomes, each assigned by position rather than by chance so every run
exercises all of them. Run B settled: 82 successes, 23 declines, 12 abandonments,
12 duplicate webhook deliveries, 12 left pending until the hold lapsed, 12 refunds,
11 cancellations, 12 transfers verified, 12 transfers short-paid, 12 transfers never
confirmed.

Each one is asserted to leave the order in exactly one state, and to have issued
tickets or not issued them accordingly. A declined or abandoned payment releases its
hold immediately rather than waiting out the full twenty minutes on money that is not
coming. A redelivered webhook is recognised: one stored payment event, one set of
tickets, no second charge.

Additionally — and not part of the rotation, because it is rare and serious — a payment
reporting the **wrong amount in either direction, or no amount at all**, is refused and
issues nothing, and the order stays unpaid.

### 3. QR ticket generation and successful gate admission ✅

Every ticket in the run carries a payload that parses, whose serial matches its record,
and whose serial is unique across the whole run. A fixed sample is encoded into an
actual QR matrix and read back. The encoder itself is proved separately against an
independent encoder and an independent decoder.

At the gate, 282 people were admitted across three entrances in the two runs, and the
admission record for each carries which gate, which operator and what time.

### 4. Duplicate scans, invalid and cancelled tickets rejected ✅

| Presented at the gate | Result |
|---|---|
| A genuine ticket, second scan | Refused — "That ticket has already been used" |
| The same code at two gates simultaneously | Exactly one admitted, one admission recorded |
| A ticket with one character of its signature changed | Refused |
| An invented serial | Refused, with the **same message** as a bad signature |
| A refunded order's ticket | Refused — "withdrawn and does not admit" |
| A cancelled order | No ticket ever existed, and a late webhook cannot create one |
| A ticket for a different event | Refused |
| Empty string, a URL, a future payload version | Refused |

The identical message for an unknown serial and a bad signature is deliberate: telling
a forger which half they got right is free help. The distinction is logged, not shown.

### 5. Table for 6 admissions, including guests arriving separately ✅

A table is **one** ticket admitting six, not six tickets — the party should not have to
distribute six codes among themselves to sit at their own table.

Tested: 2 people, then 3 at a different entrance two hours later, then 1 at seven in the
evening; the seventh person refused. A single scan for 7 refused outright, and a scan
for 3 when only 2 admissions remain refused with "Only 2 of that ticket's 6 admissions
remain" — and neither refusal admitted anybody. Two tables in one order are two
independent codes; using one up leaves the other untouched. A mixed basket of 3 Regular
plus 1 table issues four codes for nine people.

Fifteen tables arrived in two separate groups across the two runs, and **none of them
was reported as a duplicate** — a party arriving separately across two entrances is the
case the counter exists for, not an anomaly.

### 6. Simultaneous purchases competing for the final ticket ✅ *within one instance*

Twelve orders for one remaining VIP ticket, all issued before any was awaited: **exactly
one won**, eleven were refused as sold out, and allocated capacity ended at exactly one.
Forty concurrent orders of one and two units against a capacity of 25 never exceeded 25,
and the successful orders accounted for precisely what was allocated.

A party wanting three when two remain is refused and told how many remain. Partial
allocation is deliberately not offered: selling two of the three seats a party asked for
splits them up without their agreement. A mixed basket is refused **whole** when one of
its lines will not fit, and nothing is allocated from the line that would have fitted.

**This result is real but limited, and the limit matters.** See §6.

### 7. Sold-out categories, expired reservations, refund processing ✅

In Run A all three categories reached their ceiling and every subsequent attempt was
refused on capacity — not one on validation, which would have meant the generator was
feeding the engine input it rejects and made the whole run's counts meaningless.
Recounted independently from the stored orders rather than read from the store's own
counter: **nothing was oversold.**

Expiry: a lapsed card hold returns its capacity, and the lapsed order can no longer be
paid. A guest arriving after a hold lapses frees it themselves, because expiry runs on
the order path — there is no scheduler, which is a real limitation (**D19**) and is
flagged in the outstanding-payments report rather than hidden. A **transfer** hold lives
48 hours rather than 20 minutes, because a guest paying by transfer is waiting on their
bank and then on Accounts.

Refunds void the tickets **first**, then reverse the transaction, then mark the order
refunded. The provider is asked to reverse the *transaction*, not the notification about
it. Where the provider refuses the reversal, the order stays paid — because no money
moved — while its tickets stay void, which admits nobody and shows up in reconciliation.
An unpaid order cannot be refunded and a paid one cannot be cancelled.

### 8. Dashboard figures validated against the underlying records ✅

Every figure was recomputed from the synthetic script — the basket each guest asked for
and the fixture's price table — and compared against the dashboard. **Not** from
`Order.total`, and not from the report's own arithmetic. So the comparison catches a
report that agrees with a wrong order just as readily as a report that miscounts a right
one.

Checked and agreeing: every order total equals fixture price × quantity; every order's
lines sum to its total; sold, pending, allocated and available per category; available
never negative; revenue; outstanding; reconciliation's verified revenue equals the sales
report's revenue via a different code path.

**A declared but unverified bank transfer is outstanding, never revenue** — tested at
the moment it matters, while the transfer is still awaiting Accounts. A report that
mixed the two would show NJS money it does not have.

Reconciliation's two must-always-be-empty lists — tickets against an unpaid order, and
an order total disagreeing with its lines — were empty in both runs, before and after
the doors opened. Admitting people changes no money and no capacity: a sales report
taken before the gate opened and one taken after agree on every figure except the
admitted count.

### 9. Bank transfers, incorrect amounts, Finance verification ✅

| Case | Result |
|---|---|
| Transfer declared | Recorded as a **claim**. No hosted checkout, no tickets, status `awaiting_verification` |
| Finance confirms the exact amount | Tickets issued; who confirmed it and the bank's own reference both recorded |
| Short by ₦500 | **Refused** — "Do not issue tickets until the difference is explained". Nothing issued |
| Overpaid | **Refused** too — an overpayment usually means the guest paid for a different order, or paid twice |
| Guest sends the balance, Finance re-confirms | Accepted, full set issued |
| Same statement line entered twice | One payment, one set of tickets, one audit event |
| No bank reference given | Refused |
| A **card** order pushed through the transfer path | Refused — closing the obvious back door, a Finance user confirming a card order nobody paid for |

Accounts types what the **statement** says, not what the order says, and the service
checks it against the order. A payment screenshot is not a parameter any function in
this system accepts.

### 10. Entrance connectivity failures, and the operational risks ✅ documented

Covered in §4 below, because the answer is uncomfortable and deserves its own section.

---

## 3. What cannot reach a real person

- **Names** are invented. None was taken from the registrations table or any NJS record.
- **Emails** all end in `.test`, which RFC 2606 reserves as a top-level domain that must
  never exist in public DNS. `uat.guest.001@example.test` cannot be delivered anywhere
  by anyone, whatever a misconfigured mail setting does. The suite also has no mail
  transport at all — there is nothing to misconfigure.
- **Telephone numbers** are in the Nigerian 0700 non-geographic range with a fixed 555
  block, rather than an 080/081/090 mobile prefix, so a number misdialled from a test
  report does not ring a guest.
- **No card details exist anywhere in the schema or the code**, and none ever may: card
  data stays on the processor's hosted page, so NJS never receives it.
- **No live Paystack credential** exists in this repository or in any environment it
  reads. A key not beginning `sk_test_` is refused by the adapter.

---

## 4. The entrance, and the one risk I cannot design away

A scan has to establish four things:

1. **Is the ticket genuine?** The signature answers this offline, with no lookup.
2. **Which ticket is it?** The payload carries only a serial; the event, category and
   admission count come from our own record, so a payload cannot assert a category it
   was not sold.
3. **Is it for this event, and still valid?** Answerable from a cached manifest.
4. **Has it already been used?** **This cannot be answered offline.**

A signature proves a ticket is genuine. It cannot prove it is unused, because a
photograph of a genuine ticket carries a genuine signature. The only thing separating
the first scan from the second is a record of the first, and that record has to be
somewhere both gates can see.

So when a gate loses its connection there are exactly two choices, and both are tested:

**Refuse.** Admit nobody until the connection returns. This is what the engine does by
default: it never invents an admission it could not record. Tested — with the network
down the gate admits nobody, records nothing, leaves the ticket untouched, and the guest
is admitted normally once the connection returns. The cost is a queue at the door.

**Admit and reconcile.** Admit on the signature alone, record `offline: true`, and find
the duplicates afterwards. Tested — two gates each admitting the same code offline
produces a reconciliation finding naming both gates, flagged as offline-involved, and
the admissions report shows **more people admitted than the tickets allow** rather than
quietly capping the figure. The duplicates are *discoverable*, not *preventable*.

Claiming otherwise would be the dangerous thing. A system reporting "validated offline"
as if it meant single-use would hand NJS a false assurance at exactly the moment nobody
can check.

**The operational recommendation** is one gate device per entrance holding the
authoritative connection, with offline mode as a degraded fallback rather than normal
running — and a wired or tested mobile connection at each entrance confirmed before
December 19. Which of the two behaviours NJS wants on the night is **D13**, and it is a
business decision, not a technical one.

---

## 5. Defects found and corrected in this round

**1. The capacity-release function over-reported, cumulatively.**
`release_lapsed_ticket_holds()` in the migration counted *every* order already in
`expired` with no hold, not the orders that call had just released. The second sweep of
an evening would report the first sweep's work as its own, and anyone logging the figure
would see holds being released that nothing had released. Found while writing the
PostgreSQL test for it. Fixed to count from the set of orders the statement actually
expired. The test that would prove the fix is written and, like the rest of §6, has not
been run.

**2. My own explanatory comment published a synthetic price.** The guard test asserting
that the synthetic figures appear nowhere outside `tests/` failed on a comment I had
written in `lib/ticketing/service.ts` quoting ₦12,345. I removed the figure from the
comment rather than relaxing the test. Minor in itself, and the reason it is listed: the
safeguard works on my code as readily as on anyone else's.

**3. A missing comma in the migration's SQL** between two common table expressions,
introduced by the fix for defect 1 and caught on re-reading the file. It would have
failed the migration outright rather than silently — but it would have failed it at the
moment somebody was trying to apply it under time pressure.

No defect was found in the ticketing engine itself this round. That is worth stating
plainly rather than presenting as a clean bill of health: the engine had already been
through the previous round's tests, and this round's new ground was volume, the
dashboard's agreement with its own ledger, and the database constraints — which is
exactly where the three findings above landed.

Three further errors were mine, in the new test code, and were caught by the typechecker
before anything ran: iterating a `Set` under this project's ES5 target, a wrong option
name on the QR encoder, and passing `null` where the test runner wants `false`. They are
listed for completeness, not because they say anything about the platform.

For context, the previous round found five defects, including a payment-event key
collision that silently discarded every success record and left refunds unable to find
the transaction to reverse, and an entrance console that accepted any staff key and only
revealed a bad one at the first scan.

---

## 6. What this exercise does **not** prove

This is the most important section in the report.

**The in-memory store cannot sell a ticket, and no number of passing tests changes
that.** The contention result in §2.6 — twelve simultaneous orders, one winner — is a
real property of the code, and it is a property of **one Node process**. Vercel runs
many serverless instances, each with its own module memory. Two guests served by
different instances would each see the last VIP ticket as available, and both would buy
it. Nothing written in JavaScript can fix that.

It is fixed in the database or not at all, by two constraints in
`lib/ticketing/migrations/001_ticketing.sql`:

```
ticket_capacity_not_oversold   allocated <= capacity
tickets_not_over_admitted      admitted  <= admits
```

Nine tests that would prove those constraints work are written in
`tests/ticketing-postgres.test.ts`. They use **two real connections racing each other**,
which is the only way to test it, because the race cannot be reproduced on one. They
cover: the migration applying and re-applying cleanly; two connections unable to both
take the last ticket; the capacity constraint refusing an over-allocation outright; a
redelivered webhook inserting once while its initialisation event lives alongside it;
one bank statement line unable to verify two orders; two gates unable to both admit one
single-admission ticket, with no audit row left by the refused scan; a table admitting
six across separate scans and refusing a seventh; an offline queue replayed twice
recording each admission once; and the capacity release returning capacity and counting
only what it released.

**None of them has ever executed.** Two reasons, and both are honest:

1. The migration has not been applied to any database. Applying it needs NJS approval,
   and this exercise was told not to apply one.
2. There is no PostgreSQL available in this environment at all — no server, no client,
   no container runtime — so they could not have been run here even against a throwaway
   database.

So the status is **PREPARED, NOT RUN**, and no claim about multi-instance safety should
rest on them until that changes. This is **D16**, and it is the single largest remaining
piece of work.

The suite also refuses to run against the live database: it skips entirely unless
`TICKETING_TEST_DATABASE_URL` is set, and refuses outright if that value matches
`DATABASE_URL`, `POSTGRES_URL` or `POSTGRES_URL_NON_POOLING`. A warning in test output
is read after the damage; a refusal is read before it.

### Other limits worth naming

- **Prices and capacities are invented.** Every figure in this report changes when
  Marketing approves real ones. The *arithmetic* has been tested; the *numbers* have not
  been reviewed by anybody, because there is nothing to review yet.
- **No email has been sent.** Delivery is designed, not built (**D15**).
- **Rate limiting is per-instance and in memory** (**D18**).
- **Hold expiry has no scheduler** (**D19**).
- **Staff keys are shared secrets.** They cannot identify which member of staff scanned
  a ticket, cannot be revoked for one person, and cannot be rotated without telling
  everybody at once. Adequate for a rehearsal; not for a live event (**D7**).
- **Paystack's webhook signing scheme has changed** and the page specifying it refuses
  automated readers. Only the verified half is wired in (**D6**).
- **Preview deployment protection was not verified** in this session (**D17**). Please
  confirm it is still in force for this branch before sharing the preview.

---

## 7. What NJS still owes, in the order it blocks work

Unchanged from `docs/ticketing-architecture.md`, which holds the full list of nineteen
decisions. The blockers:

| | Decision | Blocks |
|---|---|---|
| **D1** | **Approved prices** for Regular, VIP and Table for 6 | Every sale |
| **D2** | **Approved capacities**, including whether a table's six count against general capacity | Every sale |
| **D16** | **Approval to apply the migration** to a Preview database | Multi-instance safety, durability, reconciliation — everything |
| **D7** | **Named staff accounts** instead of shared role keys | Any gate rehearsal |
| **D13** | **Connectivity at the gate**: refuse, or admit and reconcile | The entrance plan for the night |
| **D3** | **Benefits per category**, if any are to be published | The event page's copy |
| **D9** | **The NJS account details** for bank transfers | The transfer path going live |

Marketing's figures can be dropped into one fixture and the whole suite re-run against
them in minutes. **D16 cannot be short-cut**: until the store is transactional and
durable, a sold-out category is a statement about one serverless instance's memory.

---

## 8. How to reproduce every figure in this report

```bash
npm run typecheck                                  # clean
npm test                                           # 298 passed, 9 skipped, 0 failed
npx playwright test                                # 86 passed
node --no-warnings scripts/verify-qr.mjs           # QR, against independent libraries
node --no-warnings scripts/ticketing-uat-figures.ts  # every number in §1
```

The figures script runs the same seeded simulation the test suite asserts against, and
it fails loudly if a re-scan is ever admitted or if more people are admitted than the
tickets allow. The report's numbers are therefore regenerable and checkable rather than
transcribed by hand.

To run the PostgreSQL tests once there is approval, see the header of
`tests/ticketing-postgres.test.ts`: create a disposable database, export
`TICKETING_TEST_DATABASE_URL`, and run `npm test`. The suite applies the migration to
that database itself.

### Where the synthetic data lives

| File | What it holds |
|---|---|
| `tests/fixtures/syntheticEvent.ts` | The fictional prices, capacities and event |
| `tests/fixtures/syntheticGuests.ts` | The seeded generator: invented guests, baskets, payment outcomes |
| `tests/fixtures/syntheticSimulation.ts` | The run driver and the arrivals phase |
| `tests/ticketing-uat.test.ts` | 64 assertions over the above |
| `tests/ticketing-postgres.test.ts` | 9 prepared concurrency tests, skipped |
| `scripts/ticketing-uat-figures.ts` | Prints §1 |

---

## 9. What has not been touched

- The Aiosell booking prototype and PR #29. `origin/feat/booking-prototype` is
  unchanged, and `lib/booking` does not exist on this branch.
- Guest-room reservations. Not activated, not reachable.
- Zoho Social, Zoho CRM and VAP. No integration, no messaging, no configuration change.
- The production website's design, content, branding, registrations table and security
  controls.
- Production DNS.
- The approved ticket catalogue's prices, capacities, benefits and sales status.

Nothing has been merged. Nothing has been deployed to production. No live payment has
been activated. No guest has been contacted.
