# The entrance on December 19 — policy, backup, rehearsal

**Written for Mrs. Shuler and whoever will run the entrances**, with a technical note at
the end.

Branch `feat/event-ticketing`, draft PR #32. The policy below is implemented and tested.
§4 and §5 need decisions and arrangements from NJS.

---

## 1. The policy: fail closed

**A ticket cannot be admitted when the central ticket system is unreachable.**

This is adopted as the launch policy and is now enforced in code, not left to the operator:
`OFFLINE_ADMISSION_ENABLED = false` in `lib/ticketing/config.ts`. A scan that cannot reach
the store returns one specific refusal, worded for somebody with a guest in front of them:

> **DO NOT ADMIT** — the ticket system cannot be reached. Hold the guest and call the
> supervisor.

Nothing is recorded, nothing is assumed, and the ticket is untouched — so the moment the
connection returns, that guest is admitted normally. A test proves exactly that, including
the nastier case where the connection drops *after* the ticket has been read and *before*
the admission can be written.

Changing this requires **management approval in writing and a reviewed commit**, not an
environment variable. The risk it would accept is a commercial one — people inside who did
not pay — so the person accepting it should be the person who owns that risk.

---

## 2. Why the alternative cannot be made safe

A scan has to establish four things:

| | Question | Offline? |
|---|---|---|
| 1 | Is this ticket genuine? | ✅ from the signature, no lookup |
| 2 | Which ticket is it? | ✅ from a cached list |
| 3 | Is it for this event, and still valid? | ✅ from a cached list |
| 4 | **Has it already been used?** | ❌ **never** |

A signature proves a ticket is genuine. **It cannot prove it is unused, because a
photograph of a genuine ticket carries a genuine signature.** The only thing separating
the first scan from the second is a record of the first, and that record has to be
somewhere every gate can see.

So admitting on the signature alone means accepting that two gates can each admit the same
code — one guest, two entrances, both scans valid. The duplicates would be *discoverable*
afterwards (every offline admission is marked, reconciliation reports them, and the
admissions report shows more people admitted than the tickets allow) but they are not
*preventable*.

Reporting "validated offline" as though it meant single-use would be the dangerous
thing: it would hand NJS a false assurance at exactly the moment nobody can check.

**What fail-closed costs**, said plainly rather than discovered on the night: during a
connectivity outage, a queue at the door. §4 is about making that outage short.

---

## 3. What happens at a gate, in each case

| At the entrance | What the operator sees | What to do |
|---|---|---|
| Valid ticket | `Regular — admit one` | Admit |
| Table for 6, part of the party | `Table for 6 — admitted 2, 4 of 6 still to come` | Admit the ones present. The rest may come later, to any entrance |
| Table complete | `admitted 1, table complete` | Admit |
| Already used | *That ticket has already been used* | **Do not admit.** Supervisor |
| Seventh on a table | *Every admission on that ticket has been used* | **Do not admit.** Supervisor |
| Refunded ticket | *That ticket has been withdrawn and does not admit* | **Do not admit.** Supervisor |
| Wrong event | *That ticket is for a different event* | **Do not admit** |
| Not a genuine code | *That ticket could not be found* | **Do not admit.** Supervisor |
| **No connection** | **DO NOT ADMIT** — … call the supervisor | **Hold the guest.** Do not wave them through. Nothing has been recorded, so they lose nothing by waiting |

The last row is the one to brief, and the one to rehearse. An operator who has never seen
it will guess, and the guess is almost always to wave the guest through.

Note the two refusals that deliberately read the same: an invented serial and a forged
signature both say *that ticket could not be found*. Telling a forger which half they got
right is free help.

---

## 4. Backup connectivity — what NJS needs to arrange

Fail-closed means connectivity **is** the entrance plan. The queue at the door is as long
as the outage, so the arrangements matter more than the software.

### Recommended, in order

1. **A wired or fixed-wireless connection at each entrance**, on the resort's own
   internet, as the primary. Not guest wifi — that is the network that falls over when a
   thousand guests arrive, which is precisely the moment the gate needs it.
2. **A mobile data connection per gate device**, on a **different network** from the
   primary, as the automatic fallback. Different carrier, not just a different SIM: on an
   opening night the local cell site is congested by the same crowd queuing at the door.
3. **One nominated device per entrance** holding the authoritative connection, with the
   others as spares rather than as parallel scanners. Fewer devices is better here: each
   one is another thing that can be offline, and the system's guarantees get stronger as
   the number of independent paths to the database goes *down*.
4. **A charged power bank per device.** A gate phone at 3% is a connectivity failure.

### What to test, and when

Not on the night. The week before, at each entrance, at the time of day the doors will
open — a connection that works in an empty resort at 11 a.m. on a Tuesday is not evidence
about 11 a.m. on December 19.

**Measure**, do not assume: open the entrance console at each entrance and scan a test
ticket. If a scan takes more than about two seconds, the queue will build faster than it
clears, and that is a connectivity problem to fix rather than a staffing one.

### The supervisor's escalation

When a gate reports **DO NOT ADMIT — cannot be reached**:

1. hold the guest, courteously, and tell them it is a system check, not a problem with
   their ticket — which is true;
2. try the second connection on the same device;
3. try the spare device;
4. if neither works, move that guest to a working entrance rather than admitting them;
5. if **every** entrance is down, that is a management decision in the moment, not an
   operator's. §6 is what that decision would involve.

---

## 5. Gate rehearsal plan

A rehearsal, not a demonstration. The point is to find out what the staff do when
something goes wrong, which means things have to go wrong on purpose.

### When

**Twice.** A first rehearsal as soon as the durable database and named staff accounts are
in place (**D16**, **D7**) — early enough that what it finds can still be fixed. A second,
short one on the day, at each entrance, before doors.

### Who

Every member of entrance staff who will scan, each on the device they will actually use,
signed in to **their own named account**. Plus the supervisor who will take escalations,
and somebody from Ticketing Administration who can void and reissue.

### What to rehearse, in this order

| | Scenario | What must happen | Who learns what |
|---|---|---|---|
| 1 | Sign in on your own device | Signed in, name shown | That it is *their* account, not a shared key |
| 2 | A valid Regular ticket | Admitted | The normal case, so the abnormal ones stand out |
| 3 | The same ticket again | Refused | What a double-scan looks like |
| 4 | **The same ticket at a second entrance** | Refused there too | That the gates share one memory |
| 5 | A Table for 6: two now, three later, one later still | All admitted; a seventh refused | The counter, and that a party may split |
| 6 | A screenshot of somebody else's ticket | Refused | That a photograph does not work |
| 7 | A refunded ticket | Refused | That a refund really does withdraw a ticket |
| 8 | **Turn the gate device's data off, then scan** | **DO NOT ADMIT** | The row that matters. Rehearse the words |
| 9 | Turn it back on and scan the same ticket | Admitted | That holding the guest cost them nothing |
| 10 | Mistype a passphrase five times | Locked, 15 minutes | That it unlocks itself, and to be careful |
| 11 | Supervisor suspends a staff account mid-rehearsal | That device stops working at once; the others keep going | That one person can be stopped |

Scenario 8 is the whole reason for the rehearsal. Scenario 11 is the whole reason for D7.

### What to record

How long a scan takes at each entrance; anything an operator had to ask about; any wording
on screen that was misread. Wording that gets misread in a rehearsal will get misread with
a queue behind it, and it is cheap to change beforehand.

### What NJS needs for it

- the durable database and named accounts in place (**D16**, **D7**);
- a handful of **test** tickets issued against the Preview event — never real customer
  tickets;
- the actual devices, the actual entrances, the actual connections.

---

## 6. If NJS ever wants to change the policy

The offline path is **written, instrumented and disabled** rather than absent. That is
deliberate: if the risk is ever accepted, the honest implementation should already exist
and be tested, instead of being written in a hurry on the day by somebody who has not
thought through the duplicate window.

Were it enabled, it would:

- check authenticity, identity and entitlement offline, from the signature and a cached
  list, and refuse a forgery exactly as it does online;
- refuse an admission the **device itself** already knows about — and be unable to refuse
  one another device recorded a second earlier;
- require a per-scan **device reference**, so a queue uploaded twice records each admission
  once (the database enforces it);
- mark every admission `offline: true`, so reconciliation finds the duplicates and the
  admissions report shows more people admitted than the tickets allow, rather than quietly
  capping the figure at something plausible.

**It would not** make duplicate admission impossible. Nothing can, offline. What NJS would
be deciding is whether a shorter queue is worth some number of people getting in on a
photographed ticket — a commercial judgement, which is why the switch needs a person's
name against it and not a configuration change.

---

## 7. Decisions

| | Decision | Blocks |
|---|---|---|
| **D13** | **Confirm fail-closed as the launch policy.** Implemented and tested on that assumption | Nothing — but the opposite would need a reviewed commit, so confirming it closes the question |
| **D12** | **How many entrances**, and how many scanning devices at each | The rehearsal, and the connectivity arrangements |
| **D13a** | **The connectivity arrangements in §4** — who provides them, and when they are tested | The rehearsal. This is the real launch risk, and it is not a software one |
| **D13b** | **Rehearsal dates**, and who attends | §5 |
| **D14** | **Door sales?** If tickets may be bought at the entrance, that is a different flow and is not built | Scope |

### Technical note

`lib/ticketing/gate.ts` holds `redeem()` (online, fail-closed) and `admitOffline()`
(refuses while the policy holds). Thirteen tests in `tests/ticketing-gate-policy.test.ts`
cover the policy, the mid-scan outage, recovery, the part-admitted table, and what offline
validation could and could not establish. `GATE_UNREACHABLE` answers 503 — a genuine
service problem — and `OFFLINE_ADMISSION_NOT_PERMITTED` answers 403, because a gate
refusing on instruction is working correctly, not failing. A console can tell the
difference between "we have been told not to" and "we cannot reach it", and should say
which.
