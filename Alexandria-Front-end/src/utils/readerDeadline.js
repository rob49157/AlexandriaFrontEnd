// ── When an open copy must close ──────────────────────────────────
// A rental ends at Rent.sol's expiry (decrypt-params `expiry`); a librarian's
// review copy when the challenge window or the challenge review closes
// (`reviewEndsAt`). An uploader's access never ends: no deadline.
//
// Two clocks, and whichever says "over" first wins:
//   wallMs  the deadline on this computer's clock (Date.now)
//   perfMs  the deadline on performance.now(), counted from the server's own
//           time (decrypt-params `serverTime`). Setting the computer's clock
//           back does not move this one, so it cannot keep an expired book open.
// The countdown starts from the moment decrypt-params was asked, so network
// delay only ever makes it end a little early, never late.
//
// This runs in the reader's browser: it keeps honest readers to their rental,
// not a modified client (AlexNode KEY-BINDING.md R10).

/**
 * @param {'rental'|'uploader'|'librarian_review'} grantedVia
 * @param {{ expiry?: string|null, reviewEndsAt?: string|null, serverTime?: string }} params  decrypt-params
 * @param {number} clockAnchor  performance.now() just before decrypt-params was requested
 * @returns {{ wallMs: number, perfMs: number|null } | null}
 */
export function deadlineFor(grantedVia, params, clockAnchor) {
  const end = grantedVia === 'rental' ? params.expiry : grantedVia === 'librarian_review' ? params.reviewEndsAt : null
  const endMs = Date.parse(end ?? '')
  if (!Number.isFinite(endMs)) return null
  const serverMs = Date.parse(params.serverTime ?? '')
  return { wallMs: endMs, perfMs: Number.isFinite(serverMs) ? clockAnchor + (endMs - serverMs) : null }
}

/**
 * Milliseconds left, 0 once either clock says the deadline has passed.
 * @param {{ wallMs: number, perfMs: number|null }} deadline
 * @param {{ wallNow?: number, perfNow?: number }} [clocks]  for tests
 */
export function remainingMs(deadline, { wallNow = Date.now(), perfNow = performance.now() } = {}) {
  const byWall = deadline.wallMs - wallNow
  const byPerf = deadline.perfMs === null ? Infinity : deadline.perfMs - perfNow
  return Math.max(0, Math.min(byWall, byPerf))
}
