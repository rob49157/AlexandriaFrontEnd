# V1 Cut-over Plan: server-side opening, pinned key, locked-down Lit account

Written 2026-11-29. **Both repos: branch `ALEX-TEE`, nothing committed.**

What V1 promises: no reader's browser ever receives a book's key `k`. The
server decrypts and watermarks each book for the reader who signed for it. The
price, accepted for V1: the server sees each book's key while opening it. V2 moves
that work into an attested enclave (PAGE-RENDERING-PLAN.md, "V1 → V2").

The full design record is AlexNode `KEY-BINDING.md` **R10**. This file is the
order of work to make it live, the checks that prove it, and what is still open.

---

## 1. Where things stand

| | State |
|---|---|
| Server opens books (`POST /api/rental/open`), browser never gets `k` | ✅ Built, tested. Backend: open route 66 tests, chain reads 120. End-to-end over HTTP with the real frontend code. |
| Each signed request opens the book once; one signed before a restart is refused | ✅ Built, tested (open tests 49–52). |
| Server session key, stable, in a file | ✅ Created: `AlexNode/.server-session-key.pem` (RSA-3072, gitignored). sha256 of its public key: `a94cb6172b2657725007d3cfa9043d00a644be70bbeea10683f5e48fa112983c`. |
| The Action pins that key (`SERVER_SESSION_KEY_HASHES`) | ✅ Built, tested (`npm run test:lit-action`, 71; tests 68–71 for the pin). **New CID `QmYZXYGmb9zmG8BRGfrqv4JwfY5j6EzFek35N1Z1kpbWdr`. Not registered yet.** |
| `npm run lit:lockdown`: removes `Any`, the 0x000… wallet and the older unpinned Actions | ✅ Built, tested against a fake account (9 tests). **Not run on the live account yet.** |
| Reader closes a copy at the rental's expiry or the review deadline; setting the computer's clock back does not help | ✅ Built, tested (`npm run test:deadline`, 7). |
| **Live account** | Group 2 permits `QmWDjC…` and `QmbyEY…`. Both are unpinned: they wrap `k` to any key a signed message names. Whether `Any` is in a group on the current account is not known: the lockdown dry run will show it. |

⚠️ **Reading is off until step 3 below.** The frontend now sends the pinned
Action, and the backend forwards only the CID in `LIT_DECRYPT_ACTION_CID`.
Testnet only, so this is expected.

---

## 2. Cut-over steps (owner, in this order)

| # | Do | Expect | If not |
|---|---|---|---|
| 1 | In `AlexNode/.env`: delete the `UNLOCK_RATE_*` lines, or set them to 6 / 10 / 120 / 600. Leave `SERVER_SESSION_KEY_FILE` unset (the default path) unless you moved the file. Then run `node scripts/server-session-key.js` in AlexNode. | It prints `a94cb617…983c`. | A different hash: the Action pins another key. Do not continue. |
| 2 | Frontend: `npm run lit:register` (dry run), then `npm run lit:register -- --register`. It asks for the Lit account key at a hidden prompt. | Dry run: CID `QmYZXYGmb9zmG8BRGfrqv4JwfY5j6EzFek35N1Z1kpbWdr`. After registering, group 2 lists it, and still lists the older ones. | Any other CID: the source differs from the reviewed one. Run `npm run test:lit-action` and compare. |
| 3 | `AlexNode/.env`: `LIT_DECRYPT_ACTION_CID=QmYZXYGmb9zmG8BRGfrqv4JwfY5j6EzFek35N1Z1kpbWdr`. Restart the backend. | Log: `[open] server session key a94cb617…`. | `no server session key`: the file is missing or the path is wrong. |
| 4 | Live checks L1–L5 (§3), at least L1. | A rented book opens. | `session_key_not_allowed`: the CID in `.env` is an old one. |
| 5 | Frontend: `npm run lit:lockdown` (dry run). Read every planned change. | It plans: remove `QmWDjC…` and `QmbyEY…` from group 2; remove `Any` and the 0x000… wallet wherever they are. Nothing else. | Anything unexpected: stop and look at the account first. |
| 6 | `npm run lit:lockdown -- --keep QmYZXYGmb9zmG8BRGfrqv4JwfY5j6EzFek35N1Z1kpbWdr --apply` | "The account now" lists group 2 with only the pinned CID and our PKP. | Every failed call is printed. Fix it, then run the dry run again. |
| 7 | If step 5 warned about usage-key rights: `--fix-key "<name>=<group>"`, which asks for that usage key, or fix them in the Lit dashboard. The encrypt key executes in the encrypt group only; the reader key in the decrypt group only. | No warnings on a new dry run. | — |
| 8 | AlexNode: `node tests/encryption.manual.js` (KEY-BINDING.md step D4). Then upload a small book. | Sealing works. | The encrypt group lost something it needs: restore it before anyone uploads. |
| 9 | Live checks L6–L10 (§3). | All pass. | — |
| 10 | Commit both repos. | — | — |

**Why this order:** steps 2–4 make the pinned Action work before step 6 removes
the old ones, so reading is never left with nothing permitted. Step 6 is what
makes the pin count: until the unpinned CIDs leave group 2, anyone with the reader
Lit key and a renter's signature could still use them.

---

## 3. Live checks

| # | Check | Pass when |
|---|---|---|
| L1 | Rent a book with a fresh wallet and open it. | One signature, the download shows progress, and the footer reads `Licensed to: <wallet> \| Rental: … \| Expires: … \| Rental tx: 0x…` (the tx appears once the listener has indexed it). |
| L2 | Leave the Reader and open the book again. | A new signature, and it opens. The backend does not download from Arweave again (the disk cache). |
| L3 | As the archivist: an unstaked upload, then a staked one. | `stake_required`, then the book opens as `ARCHIVIST COPY`. |
| L4 | As an active librarian, open a book in its challenge window. | `LIBRARIAN REVIEW COPY` on every page, and "closes in …" in the top bar. |
| L5 | A wallet with no rental. | Refused before any signature prompt (decrypt-params 403). |
| L6 | Replay: copy the `POST /rental/open` request from DevTools ("Copy as cURL") and run it after the book has opened. | `409 nonce_used`. |
| L7 | Start opening a book, restart the backend while the wallet prompt is open, then sign. | "The server restarted while you were signing". Opening it again works. |
| L8 | Read the backend's log for L1–L7. | No signature, wallet address in a request, or key material appears. The only `[open]` lines are the startup key hash and any refusals. |
| L9 | After step 6: run `npm run lit:lockdown` again. | No changes planned, no warnings. |
| L10 | After step 6: upload and open one new book end to end. | Both work. |

Already proven by tests, not by hand:
- Setting the clock back does not extend a rental (`test:deadline`).
- A message naming a browser's key is refused by the backend (open test 9).
- The shipped Action refuses an unpinned key before unsealing anything (`test:lit-action` 69–70).

---

## 4. Still open in V1

| Item | Why it matters | Effort |
|---|---|---|
| **E5 / E6** (KEY-BINDING.md step E, R9): a hand-written Action that calls `Decrypt`, and one that calls `getPrivateKey`, run with both usage keys. Both must be refused. | Proves step D held: no code but ours can use the PKP. **Never run this before step 6.** | Small script, needs the usage keys at a hidden prompt |
| **One backend instance only.** The replay list, rate limits and open slots are in memory. | A second instance would let a copied request open once on each. | Move them to Postgres (one table and a sweep) |
| **Reader hardening** (offered 2026-11-22): a "printing disabled" sheet instead of the page, no right-click save on the canvas, a visible diagonal watermark. | Stops casual copying. Every screenshot then names the wallet. | Small, frontend only |
| **The server key file is a secret** in a OneDrive-synced folder, like `.env` and the Arweave wallet. | Whoever has it **and** the reader Lit key **and** a renter's signature can unwrap that book's key. | Decide where server secrets live in production (KMS, a secrets manager) |
| **Key rotation, or a leaked key file:** new key, new hash in the Action, new CID, cut over, remove the old CID. | Recovery path. | Steps are at the top of `AlexNode/scripts/server-session-key.js` |
| **Books opened before 2026-11-29** went through the browser-release flow (PAGE-RENDERING-PLAN.md §10). | Treat their `k` as exposed. Testnet books only. | Upload real books only after the cut-over |
| **`npm audit` in AlexNode:** express dependencies, `multer`, `sanitize-html`. | Pre-existing, unrelated to this work. | Separate task |

---

## 5. Decisions for the owner

| # | Question | Default today |
|---|---|---|
| V1-1 | Lit spending ceilings: 120 opens an hour, 600 a day (about $6 a day at most). | As set |
| V1-2 | `OPEN_MAX_CONCURRENT=2`: two books decrypted at once, about 170 MiB each for a 115 MiB book. Does it fit the server? | 2 |
| V1-3 | `GET /api/storage/:hash/data` stays public. The app no longer uses it. | Keep (anyone can verify what Arweave holds) |
| V1-4 | When V1 ends: when the enclave PoC (PAGE-RENDERING-PLAN.md §5.6) replaces the server's decrypt step. | Open |
| V1-5 | **Real books on V1?** The enclave plan's D9 recommended this design "on testnet only, never with real books" (PAGE-RENDERING-PLAN.md D11), because whoever controls the backend can read every book it opens. | Open: testnet only until you decide |
