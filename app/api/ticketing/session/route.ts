import { NAMED_STAFF_ACCOUNTS_REQUIRED, TICKETING_ENABLED } from '@/lib/ticketing/config'
import { resolveStaff } from '@/lib/ticketing/auth'
import { staffDirectory, usingDurableStore } from '@/lib/ticketing/server'
import { permissionsFor } from '@/lib/ticketing/roles'
import { bucketKey, clientIp, json, rateLimit, tooManyRequests } from '@/lib/ticketing/http'

// Whether a staff key is valid, and what it may do.
//
// It exists so a console can tell somebody they are NOT signed in at the moment
// they try, rather than at the moment they first scan a ticket. The entrance
// console originally discovered a bad key only on its first scan, which at a
// gate means a member of staff stands there believing they are ready and finds
// out they are not with a guest in front of them.
//
// It returns the role and its permissions and nothing else: no figures, no
// guest data, nothing that depends on the role. So it is safe for every console
// to call on load.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  if (!TICKETING_ENABLED) {
    return json(404, { ok: false, message: 'Not found.' })
  }

  // Rate limited like everything else: this endpoint says whether a key is
  // valid, so it is the one an attacker would guess against.
  const limit = rateLimit(bucketKey('session', clientIp(request)))
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds)

  const staff = await resolveStaff(request, {
    directory: staffDirectory(),
    now: () => new Date(),
  })
  if (!staff) {
    return json(401, { ok: false, code: 'NOT_PERMITTED', message: 'That key was not accepted.' })
  }

  return json(200, {
    ok: true,
    role: staff.role,
    permissions: permissionsFor(staff.role),
    // Reported so a console can say whose session it is, and say plainly when
    // it is a shared key rather than a person. A dashboard that cannot tell the
    // difference is a dashboard that lets the shared-key period run on
    // unnoticed.
    operator: staff.operator,
    displayName: staff.displayName,
    via: staff.via,
    namedAccountsRequired: NAMED_STAFF_ACCOUNTS_REQUIRED,
    durableStore: usingDurableStore(),
  })
}
