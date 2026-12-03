# Named staff accounts — D7

**Written for Mrs. Shuler and whoever will manage NJS ticketing staff**, with a technical
note at the end.

Branch `feat/event-ticketing`, draft PR #32. Built, tested, and **not yet in force**: the
shared-key fallback still works until accounts are provisioned, and §6 is the sequence for
turning it off.

---

## 1. What is wrong with what we have now

The preview signs staff in with **one shared key per role** — one for Ticketing
Administration, one for Finance, one for Entrance, one for Management. Four keys, typed
into however many phones and laptops are needed.

That was right for showing NJS a prototype. It is not adequate for an event, for three
specific reasons:

**It cannot name anybody.** Every admission is recorded against `entrance`. If a ticket
turns out to have been admitted wrongly — a photographed code waved through, a table
admitted seven times — the audit trail says that a *role* did it. There is nobody to ask.

**It cannot be revoked for one person.** A member of casual entrance staff who leaves
after the event, or during it, still holds a working key. The only way to stop them is to
change the key for everybody at once, mid-event, at a gate.

**It is shared, so it spreads.** A key typed into four phones at an entrance, or sent in a
message to a supervisor, is a key with no owner. Nobody notices when it spreads, because
spreading is how it is used.

---

## 2. What replaces it

**One account per person.** A username, a passphrase, exactly one role, and a status.

Signing in exchanges the passphrase for a **session token** with an expiry. Every request
afterwards carries the token, and resolves to a **person and a role** rather than to a
role alone.

| Thing | Answers | Where it lives |
|---|---|---|
| Account | who they are | `ticket_staff_accounts` |
| Session | that they are here, now | `ticket_staff_sessions` |
| Audit | what they did | `ticket_staff_audit`, plus `staff_account_id` on every admission and transfer verification |

**The permission model does not change at all.** Routes still ask `can(role, permission)`;
Finance still cannot admit at a gate; entrance staff still cannot see revenue. Only *how
the role is established* changes, which is the seam `lib/ticketing/roles.ts` was written
to leave open.

### Exactly one role per account, not a list

A person who genuinely needs two roles gets **two accounts**. That is deliberate, and the
case it is for is the one NJS will be tempted by: a supervisor who both confirms bank
transfers and scans at the gate. With two accounts, every action is attributable to the
role it was taken under — so "who confirmed this ₦123,456 transfer" and "who was on the
gate at 9:40" are separate questions with separate answers, rather than one account that
could have done either.

---

## 3. How a passphrase is kept

**scrypt**, with a per-account random salt, from Node's own `crypto` — no new dependency.

Not a bare SHA-256: a fast hash over a human-chosen passphrase is a list of passphrases to
anybody who reads the table. scrypt is deliberately slow and memory-hard, so a stolen
table is not a stolen set of credentials. At the parameters used, one verification costs
roughly a tenth of a second — unnoticeable at a sign-in, ruinous for an attacker working
through a dictionary.

The parameters are stored **with** each hash, so they can be raised later without
invalidating accounts that already exist.

**A passphrase is never stored, never logged, and never recoverable.** A forgotten one is
**reset** by a Ticketing Administrator, not retrieved. The reset revokes every live session
for that account in the same transaction — because the person whose credential was
compromised must not keep a working session through the reset meant to stop them.

Passphrases are **generated**, not chosen: five words from a short list, like
`anchor-beacon-canvas-dolphin-ember`. Easier to read out over the telephone to a
supervisor at a gate than the eight-character mixture somebody would otherwise pick, and
considerably stronger. The minimum length is twelve characters, because a gate passphrase
is typed in front of guests on a shared device and will be chosen badly if choosing is
allowed.

**Session tokens** are 32 random bytes. Only their SHA-256 is stored, so a stolen copy of
the sessions table yields no working sessions.

---

## 4. What the system refuses to tell an attacker

**Every sign-in failure returns the same message**, whether the username does not exist,
the passphrase is wrong, the account is suspended, or the account is locked. Telling
somebody a username exists but the passphrase is wrong hands them half the credential;
telling them an account is locked tells them their guessing is working.

The distinction is written to the **audit trail**, which is where it belongs. A test
asserts that all five failure paths produce one indistinguishable message.

A sign-in against a username that does not exist still performs a hash, against a
published decoy, so that a nonexistent username does not answer measurably faster than a
real one.

**Two layers of brute-force defence**, because each alone is defeated:

- a per-caller rate limit, defeated by using many devices;
- a per-account lockout — five consecutive failures, fifteen minutes — defeated by
  spreading guesses across accounts.

Fifteen minutes is deliberately shorter than a shift, so a member of staff who fat-fingers
their passphrase at a gate is not out of action for the evening.

---

## 5. What changes on the night

| Question | Shared keys | Named accounts |
|---|---|---|
| Who admitted this ticket? | `entrance` | `ada.gate`, and the account id it points at |
| Who confirmed this transfer? | `finance` | the person, recorded against the statement line |
| Stop one person scanning | change the key for everybody | suspend the account; their session is revoked at once, on the device in their hand |
| Someone's phone is lost | change the key for everybody | revoke that session |
| Did anybody try to guess their way in? | unknowable | in the audit trail, with the username they tried |
| Did they sign in on the right device? | unknowable | the device label is recorded |

The row that matters most is the third. Suspending an account revokes its live sessions in
the same transaction, so "stop that person scanning" is an **instruction** rather than a
request to wait for a session to expire.

### Why this needs the database (D16)

The in-memory directory cannot authenticate staff for a real event, for the same
structural reasons the in-memory ticketing store cannot sell a ticket: a cold start would
sign everybody out mid-shift, and two serverless instances would disagree about who is
signed in — so a member of staff would be signed in on one scan and not the next, with no
explanation anybody at a gate could act on. Suspending somebody would take effect on
whichever instance happened to serve the next request.

So **D7 and D16 are one piece of work**, not two. The staff tables are
`migrations/002_staff_accounts.sql`, applied alongside `001`.

---

## 6. Provisioning, and how the shared keys get switched off

Accounts are created by a person running a script against the ticketing database. There is
deliberately **no HTTP endpoint that creates a staff account** — an endpoint that mints
staff accounts is an endpoint worth attacking.

```bash
TICKETING_DATABASE_URL=... node --no-warnings scripts/ticketing-staff.ts \
  create ada.gate entrance "Ada Okoro"
```

It prints the generated passphrase **once**. Give it to that person directly, and to
nobody else.

```bash
... scripts/ticketing-staff.ts list                 # who exists, their role, last sign-in
... scripts/ticketing-staff.ts reset ada.gate       # new passphrase; revokes their sessions
... scripts/ticketing-staff.ts suspend ada.gate     # stops them now
... scripts/ticketing-staff.ts reinstate ada.gate
... scripts/ticketing-staff.ts audit ada.gate       # what they did
```

The passphrase is never accepted as an argument, so it cannot end up in shell history, in
a process listing, or in the terminal scrollback of whoever used that machine before.

### The switch-off sequence

1. apply `002_staff_accounts.sql` (needs approval — see `ticketing-database-plan.md`);
2. create one account per named member of staff;
3. have each of them sign in once, on the device they will actually use;
4. set `NAMED_STAFF_ACCOUNTS_REQUIRED = true` in `lib/ticketing/config.ts`, in a reviewed
   commit;
5. delete the four `TICKETING_STAFF_KEY_*` variables from Vercel.

Step 4 refuses every shared key outright, everywhere, with no route changes. Until it is
taken, both mechanisms work and a named account wins where a device holds both — so the
one that can be attributed to a person is always preferred.

It is a **constant, not an environment variable**, for the same reason
`LIVE_PAYMENTS_AUTHORISED` is: which authentication mechanism is in force should not be
one dashboard typo away from changing.

**Step 4 must not be taken before step 2.** Flipping it with an empty staff table locks
NJS out of its own dashboard, which is why it defaults to false and why
`scripts/ticketing-staff.ts list` says so when it finds no accounts.

---

## 7. What this is still not

**It is not single sign-on.** There is no link to Google Workspace, Microsoft 365 or any
NJS identity provider. If NJS already has staff accounts somewhere, using them would be
better than a second set of credentials to manage — and it is a larger piece of work with
a dependency on which provider NJS actually uses. Worth asking before December; not worth
blocking on.

**There is no two-factor authentication.** For a gate device, a second factor is of
questionable value — the phone *is* the second factor, and whoever holds it holds both.
For Finance and Ticketing Administration, who can move money and void tickets, it would be
worth having. Flagged rather than assumed.

**There is no account-management screen.** Provisioning is the script. A screen would be
convenient and is another surface that can create staff accounts, so it is not the first
thing to build.

**A staff account holds no personal contact details** — no email, no telephone number, no
address. Work identity only. NJS's HR records are the place for the rest, and duplicating
them here would create a second copy to keep correct and to protect.

---

## 8. Decisions

| | Decision | Blocks |
|---|---|---|
| **D7a** | **The list of named staff**: who needs an account, and in which role. One role each | Provisioning |
| **D7b** | **Who is the Ticketing Administrator** — the person who creates accounts, resets passphrases and suspends people | Everything in §6 |
| **D7c** | **Should staff sign in with NJS's existing accounts** (single sign-on) instead of a separate passphrase? | Nothing immediately; changes the design if yes |
| **D7d** | **Two-factor for Finance and Ticketing Administration?** | Not launch-blocking; a real gap if NJS expects it |
| **D16** | Apply the migrations | All of it |

### Testing

26 unit tests in `tests/ticketing-staff.test.ts` — passphrase storage, uniform refusals,
lockout and its expiry, session expiry, revocation, suspension taking effect on a live
session, an expired token not falling back to a shared key, and the one-role-per-account
rule. Nine browser tests over the HTTP surface. Two of the nineteen PostgreSQL tests cover
sessions and audit across instances and restarts, and like the rest of that file they have
not been run.
