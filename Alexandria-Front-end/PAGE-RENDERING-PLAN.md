# Page Rendering Plan — the browser never receives the book key

> **The requirement, in one sentence:**
> No reader's device ever receives a book's AES key (`k`) or the unwatermarked PDF. It receives only page images that already carry the reader's identity.

Written 2026-10-26 ("option 4" of the 2026-10-26 review). **Status: plan only.** Nothing is built, and nothing on the Lit account, the chain or any server was changed while writing it.

**Reviewed 2026-10-27:**
- D1 is decided: AWS Nitro Enclaves.
- The proof of concept starts with transcryption (§5.6).
- Every code citation was re-checked against the code.

**Updated 2026-11-29: V1 is built, and it is D9 (a).** The browser no longer receives `k`. The **backend** decrypts and watermarks, and the Action pins the backend's key. So the plan is now *V1 → V2*: move that work from the backend into the enclave. What is done, what changes and the cut-over are in **§0**. Code citations in §1–§17 describe the code as of 2026-10-27. Where V1 changed it, §0 says so.

**Before launch:** re-verify prices, live counts and sources.

Read this together with `AlexNode/KEY-BINDING.md` (R10 is V1) and `V1-CUTOVER-PLAN.md`. This plan keeps everything KEY-BINDING.md requires of the decryption Lit Action, and changes only *who receives the key*.

---

## 0. V1 → V2 (2026-11-29)

### 0.1 What V1 already did
V1 is D9 option (a): the renderer's job runs beside the backend, without a TEE,
and the Action pins its key. Owner decision 2026-11-29, KEY-BINDING.md R10.

| Plan item | V1 state | Keep in V2? |
|---|---|---|
| `k` never reaches the browser (G1, reader side) | ✅ Done. But the **backend** holds `k` while opening, which is not a TEE | V2 moves it into the enclave |
| `/api/rental/unlock` gone (§10 gate) | ✅ Removed. `POST /api/rental/open` returns the watermarked PDF | Replaced by the session routes (§5.2) |
| The Action never wraps to a key a reader chose | ✅ It wraps only to a pinned key hash (`SERVER_SESSION_KEY_HASHES`) | **No.** V2 replaces the pin with the attestation check (§6.2 B) and wraps a *grant* to the renderer |
| Reader downloads a copy, not the Arweave ciphertext (§5.6 frontend change) | ✅ Done. It is a plain PDF over TLS, so the backend sees it | The copy arrives encrypted to the browser (§5.6) or as pages (§5.3) |
| `keyStore.js`, `decryption.js`, `pdf-lib` out of the frontend (§8) | ✅ Deleted | A session store comes back for `{ sessionId, P, notAfter }` (§5.2 step 13) |
| Watermark | Server-side text marks (`AlexNode/services/watermark.service.js`) | Into the enclave image; §7 burns them into pixels |
| Each signed message opens once (`unlockReplay.service.js`) | ✅ New in V1 | Keep, in the backend |
| Ciphertext disk cache, open slots, limits | ✅ New in V1 | Keep: the parent feeds the enclave from the cache |
| Reader closes at expiry or review deadline, on the server's clock (`readerDeadline.js`) | ✅ New in V1 | Keep; for pages, `notAfter` comes from the session |
| Browser-release Actions out of the decrypt group (§8 Lit account, §10) | ⏳ `npm run lit:lockdown` built, not run (V1-CUTOVER-PLAN.md step 6) | — |

### 0.2 What V2 changes, by component

| | V1 (today) | V2 PoC: transcryption (§5.6) | V2: page rendering (§5.1–5.5) |
|---|---|---|---|
| **Session-key slot of the signed message** | The **server's** key | The **browser's** key again. `lit.js` gets back its per-read RSA pair; the grant binds `s = sha256(browser key)` | Same as the PoC |
| **Lit Action** | Pins the server's key hash, wraps `k` to it | Drops the pin and the wrap to the session key. Verifies the renderer attestation; wraps the grant `{k, h, r, g, s, n, t}` to `rendererPublicKey` | Same Action |
| **Who decrypts** | Backend (`unlock.controller.js`, steps 9–10) | Enclave | Enclave |
| **What the browser receives** | The watermarked PDF, over TLS | The PDF watermarked **in the enclave**, encrypted under `Kr`, with `Kr` wrapped to the browser key | Page images encrypted under `P` |
| **What the backend sees** | `k` and the clean PDF, per open | Nothing usable (G4) | Nothing usable |
| **Server session key file** | Needed | **Destroyed** at cut-over | — |

Note on §5.6 as written: it left the watermark in the browser. Since V1 already
watermarks on the server, the PoC should watermark **in the enclave** before
re-encrypting. That costs nothing extra and keeps the browser from ever seeing
an unmarked book.

### 0.3 Cut-over from V1 to V2
1. Register the v2 CID, switch `LIT_DECRYPT_ACTION_CID`, and run the live tests (§11).
2. Add the V1 pinned CID (`QmYZXYGm…`, or its successor) to `RETIRED_DECRYPT_CIDS` in `scripts/litLockdown.js`, then run `npm run lit:lockdown -- --keep <v2 CID> --apply`. The V1 CID releases book keys to the backend, so it must leave the group.
3. Delete the backend's decrypt path (`openBook` steps 9–10, `serverSessionKey.service.js`) and **destroy** `.server-session-key.pem`. From then on the backend cannot receive any book key.
4. Gate (§10): the V1 and browser-release CIDs are in no group, `LIT_DECRYPT_ACTION_CID` is v2, and the server key file is gone.

### 0.4 New decisions
| | Decision | Notes |
|---|---|---|
| D11 | **Real books on V1?** D9 recommended "(a) on testnet only, **never with real books**". The reason: whoever controls the backend can read every book it opens. | Owner's call. If yes, record it, and treat the backend's operator and secrets as part of the trust base until V2. |
| D12 | **Books opened under V1:** at the V2 cut-over, are they exposed? | The backend saw their `k`. Exposed only if the server (or its key file plus the reader Lit key) was ever compromised. |
| D13 | **Keep V1 as a fallback during the V2 rollout?** | Recommend **no**: two permitted Actions means the weaker one is the real rule. Cut over, then remove V1. |

---

## 1. Why

Today the decryption Lit Action (`src/services/litAction.js`) releases `k` to the reader's browser, wrapped to a per-read RSA key. The browser unwraps it (`src/services/lit.js:135-143`), decrypts the whole PDF in memory (`src/services/decryption.js`), watermarks it (`src/pages/Reader.jsx:23-48`), and keeps `k` in IndexedDB until the access ends (`src/services/keyStore.js`).

Checked on 2026-10-26. The scripts were kept outside the repo, like T1–T5 in KEY-BINDING.md:

| # | Check | Result |
|---|---|---|
| C1 | Real Chrome 156: store a non-extractable AES key in IndexedDB the way `keyStore.js` does, then try to read it from the page | Blocked: `exportKey` and `wrapKey` both refuse, and `JSON.stringify` shows `{}` |
| C2 | The same profile, searched on disk for the key's 32 bytes | **Found as plain bytes** in `Default\IndexedDB\http_…indexeddb.leveldb\000003.log` |
| C3 | A renter's own client, run against the real Action source (Lit and chain simulated). It uses an RSA pair whose private key it **can** read, a genuine signature and an active rental | **The Action releases `k`.** The renter unwraps it and decrypts the Arweave ciphertext offline, with no watermark |
| C4 | `Reader.jsx` | The unwatermarked PDF is a `Uint8Array` in page memory (`Reader.jsx:203`) until `addWatermarks` runs |

**C3 is the decisive check.** It needs no disk tools, and the Action cannot detect it, because it only ever sees the *public* half of the session key.

What follows from these checks:
- **One extracted `k` opens the book for anyone, forever.**
  - `k` is fixed per book.
  - The ciphertext on Arweave is public and permanent.
  - The IV and auth tag are public too (`AlexNode/controller/rental.controller.js:288-289`).
  - `k` can never be rotated without uploading the book again (KEY-BINDING.md R3).
- **A leaked `k` cannot be traced.** It produces clean copies with no watermark.
- **The IndexedDB cache is not the cause.** Removing it closes C2 only. C3 and C4 do not depend on it.

No design in which the browser decrypts can fix this (R3: "time-bound access through the app, not time-bound possession"). So the browser must stop receiving `k`.

---

## 2. Goals and non-goals

**Goals**

| | Goal |
|---|---|
| G1 | `k` exists in the clear only inside attested TEEs: Lit (as today) and the new **renderer**. |
| G2 | Every page image a reader receives carries their wallet and a session id, **burned in before it leaves the renderer**. |
| G3 | **The access gate stays the reviewed Lit Action.** It keeps the same three doors (rental, staked uploader, librarian review), the same EIP-4361 signature and the same two RPC providers. The renderer decides nothing about access. |
| G4 | Nobody between the renderer and the reader's browser can see page images or `k`. That covers the backend, proxies and logs. |
| G5 | Lit cost no worse than today: **one Lit call per reading session**, about 1 cent (KEY-BINDING.md U6). |

**Non-goals**
- **Screenshots and photos of the screen.** These cannot be prevented. The answer is traceability (G2).
- **Books whose `k` already reached a browser.** As far as the docs show, none has (§10).
- **Smart-contract wallets.** R1 stays deferred.

---

## 3. The design in one picture

**Before 2026-11-29**
```
browser ──signed request──► backend relay ──► Lit Action: check reader, unseal, wrap k to the BROWSER key
browser ◄──────────── wrapped k ◄─────────────
browser: unwrap k → decrypt the whole PDF → watermark → show       ← k and the clean PDF on the reader's device
```

**V1, today (§0)**
```
browser ──signed request (names the SERVER key)──► backend ──► Lit Action: check reader, unseal,
                                                                wrap k to the pinned SERVER key
                                                   backend: unwrap k → decrypt → watermark     ← k and the clean PDF on the server
browser ◄──────────── watermarked PDF (TLS) ◄──────
```

**New**
```
browser ──signed request (same EIP-4361 message)──► backend ──► Lit Action v2:
                                                                  check reader          (unchanged)
                                                                  check renderer attestation   (new)
                                                                  unseal, wrap GRANT {k, book, reader, …}
                                                                  to the RENDERER key           (new)
                                            backend ──grant──► renderer (TEE): open a session
browser ◄── { sessionId, page key wrapped to the browser key, pageCount } ◄──

browser ── GET page n ──► backend ──► renderer: decrypt the PDF with k, render page n,
                                                burn in the watermark, encrypt with the page key
browser ◄────────── encrypted page image ◄──────
browser: decrypt the page image → draw                              ← only watermarked images on the device
```

The per-read browser RSA pair (`lit.js:84-89`) stays. It now protects the **page key**, and so the pages, rather than `k`.

---

## 4. Components

| Component | Runs in | New / changed | Holds in the clear |
|---|---|---|---|
| Browser (Reader) | reader's device | changed | its session RSA pair (non-extractable), the page key `P` (non-extractable), decrypted page images |
| Backend (AlexNode) | server | changed: session and page routes replace `POST /api/rental/unlock` | only public or opaque data: sealed envelopes, IV/tag, ciphertext, wrapped grants, encrypted pages |
| Lit Action **v2** | Lit TEE | changed | `k`, for the duration of one call |
| **Renderer** (a transcryptor first, §5.6) | an AWS Nitro Enclave on our EC2 instance (D1) | **new** | its own RSA key (created inside the enclave); `k` and the decrypted PDF only while it works on them (§5.5, §5.6); session state |
| Chain, Arweave | — | unchanged | — |

---

## 5. Flows

### 5.1 Renderer start-up (once per boot)

1. The renderer generates an **RSA-OAEP-4096 / SHA-256** key pair in memory. The private half never leaves the TEE, and nothing is written to disk.
2. It asks its platform for an attestation naming its public key:
   - **Nitro (D1):** an attestation document with `public_key = spki`. An RSA-4096 SPKI is 550 bytes (measured), within the field's 1024-byte limit (§6.3).
   - Confidential Space: a token with `aud = "alexandria-renderer"` and `eat_nonce = sha256hex(spki)`, which is 64 bytes and within both documented nonce limits (§6.3).
3. It hands `{ spki, attestation }` to the backend only, and refreshes the attestation periodically. On Nitro this goes over vsock to the parent instance, the enclave's only channel [N6]. How fresh the Action requires it to be is part of spike U11.

### 5.2 Opening a book (one Lit call)

**Browser**
1. `GET /api/rental/decrypt-params/:hash/:address`, as today. This is the free access pre-check. *(V1: it serves `litEncryptedKeyId`, and `lit.js` hashes it for the message; it no longer serves `litDataToEncryptHash`. V2 drops V1's `sessionKeyHash`, because the browser names its own key again.)*
2. Creates the session RSA pair, as `lit.js:84-89` did before V1 removed it, and builds and signs the **unchanged** EIP-4361 message (`unlockMessage.js`), naming the **browser's** key. Keeping the format unchanged avoids changing all three of its parsers (`unlockMessage.js:9-14`).
3. `POST /api/read/session/:arweaveHash` with `{ code, authMessage, authSignature, sessionPublicKey }`.

**Backend.** Same pre-checks as V1's `openBook` (`unlock.controller.js`): `verifyUnlockRequest`, **each message once** (`unlockReplay.service.js`), the per-wallet and global rate limits, `checkReadAccess`, the CID pin and the credit guard. Then:

4. Takes the renderer's `{ spki, attestation }` from a short-lived cache.
5. Calls Lit `/lit_action` in privacy mode with `js_params`:
   - `ciphertext`: the sealed envelope, **from Postgres**
   - `authMessage`, `authSignature`, `sessionPublicKey`
   - `rendererPublicKey`, `rendererAttestation`

**Lit Action v2**

6. Runs today's checks in today's order, unchanged: shape, message, domain/chain/window, the sealed-key and session-key bindings, signature, session-key import, chain clock and expiry.
7. **New, still before unsealing:** verifies the renderer's attestation (§6.2). Any failure stops the call, and nothing is unsealed.
8. Unseals and checks the envelope, then runs the gate, both unchanged. It also reads **when access ends**:
   - **rental:** `Rent.rentals(hash, reader)`, which stores the expiry timestamp (`Rent.sol:28`; `isRentalActive` compares it with `block.timestamp`, `Rent.sol:57-58`). Both providers must agree, as with every read (R5).
   - **librarian review:** `stakedAt + CHALLENGE_PERIOD`, which the gate already computes.
   - **uploader:** no end.
9. Builds the **grant** (§5.4), RSA-OAEP-encrypts it to `rendererPublicKey`, and responds `{ wrappedGrant, grantedVia }`. It **never** returns `k`, and never wraps anything to the browser key.

**Backend**

10. Refuses any answer that carries `key` or `k`, exactly as today (`unlock.controller.js:189-194`). Then it calls the renderer: `POST /sessions` with `{ arweaveHash, wrappedGrant, sessionPublicKey }`.

**Renderer**

11. Unwraps the grant and requires:
    - `grant.h === arweaveHash`
    - `grant.s === sha256hex(sessionPublicKey)`
    - `grant.n === 0` or `grant.n > now`

    It then receives the ciphertext and IV/tag from the backend and decrypts with `k`. On Nitro the enclave cannot fetch anything: it has no network, so the parent passes them in over vsock [N6]. The GCM tag proves `k` belongs to this ciphertext, so the parent cannot swap in another book.
12. Creates the session:
    - `sessionId`: 128 random bits
    - page key `P`: a random AES-256-GCM key
    - `notAfter = min(grant.n || ∞, now + SESSION_MAX)`

    It wraps `P` to `sessionPublicKey` with RSA-OAEP, the same call the Action makes today, and responds `{ sessionId, wrappedPageKey, pageCount, notAfter, grantedVia }`.

**Browser**

13. Calls `unwrapKey` to turn `P` into a non-extractable AES-GCM key, the same call as `lit.js:135-143`. It saves `{ sessionId, P, notAfter, grantedVia }` in IndexedDB per wallet and book. This replaces the `k` entry in `keyStore.js`.

### 5.3 Reading a page (no Lit call)

1. Browser: `GET /api/read/session/:sessionId/page/:n?scale=1.5`.
2. Backend proxies the request to the renderer, with a per-session rate limit.
3. Renderer:
   - checks that the session is alive
   - renders page `n` (pdf.js + `@napi-rs/canvas`; spike in §12)
   - burns in the watermark (§7) and encodes the image
   - AES-GCM-encrypts it with `P`, using a fresh 12-byte IV and **AAD = `sessionId:n:scale`**, so the backend cannot swap pages around
   - returns `iv ‖ ciphertext`
4. Browser decrypts with `P`, then `createImageBitmap` → canvas. It prefetches page `n+1`.

### 5.4 The grant

```json
{ "v": 1, "k": "<base64, 32 bytes>", "h": "<arweaveHash from the ENVELOPE>", "r": "<reader, recovered>",
  "g": "rental | uploader | librarian_review", "s": "<sha256 hex of the browser session key>",
  "n": <access end, unix s; 0 = none>, "t": <issued, chain time> }
```

- **Size.** 281 bytes at its largest, measured with `g: "librarian_review"`. RSA-OAEP/SHA-256 carries at most 190 bytes with a 2048-bit key, 318 with 3072 and 446 with 4096. Hence **4096**. The Action refuses with `grant_too_large`; it never truncates.
- **`h` comes from the envelope, never from a parameter.** This is KEY-BINDING.md's core rule, unchanged.
- **Why the renderer can trust an unsigned grant.** Anyone can encrypt *to* the renderer's public key, but a grant that opens a book needs that book's real `k`, and only Lit has it. The renderer checks that `k` decrypts the requested book (the GCM tag) and that `h` matches it.
- **Replay.** If the backend replays a captured `wrappedGrant` with the same `sessionPublicKey`, it only opens another session whose pages are encrypted to *that reader's* browser key. That gets it nothing, and `n` bounds it.

### 5.5 Re-opening, expiry and revocation

- **The same browser, before `notAfter`, while the renderer still holds the session:** no signature and no Lit call, as with `keyStore.js` today.
- **After `notAfter`, after a renderer restart, or in another browser:** the reader signs again, which costs one Lit call.
- **`SESSION_MAX` bounds how long a revoked reader keeps reading.** A blacklisted renter (`Rent.blacklistAddress`, `Rent.sol:95`) can read for up to `SESSION_MAX` before the gate is asked again (decision D3).
- **What leaks if `P` or the session key leaks from this reader's disk:** only this reader's own watermarked pages, which they can screenshot anyway.
- **How long `k` stays in the renderer:** while a session for that book is live, and never past `grant.n`.
  - It is dropped when no session uses it (§8).
  - It is gone after any restart: an enclave has "no persistent storage" [N6].
  - It is never kept "forever": every new session needs a fresh grant from Lit.

### 5.6 Proof of concept first: transcryption

Decided 2026-10-27. Before page rendering, the enclave only **transcrypts**: it decrypts the book with `k` and re-encrypts the whole PDF under a one-time key `Kr` for this reader.

- **What it fixes:** `k` never leaves a TEE (G1). A leaked `Kr` opens only that reader's own copy.
- **What it doesn't fix:** the browser still receives the whole clean PDF, and the watermark is still added in the browser. G2 is not met. Page rendering (§5.1–5.5) is the step that fixes this.
- **Same Lit Action v2.** Steps 1–10 of §5.2 are unchanged, and so is the grant (§5.4). Only the enclave's work after it differs, so P2 is shared.
- **The transcryptor, per request:**
  1. unwraps the grant and makes the step 11 checks (`h`, `s`, `n`)
  2. receives the ciphertext from the parent and decrypts it with `k`; the GCM tag proves it is this book
  3. re-encrypts it under a random `Kr` with a fresh IV, and wraps `Kr` to `sessionPublicKey` with RSA-OAEP, the format `lit.js` already unwraps
  4. zeroes the buffers holding `k`, the plaintext and `Kr` (best effort in JavaScript, K10), and returns `{ copy, wrappedKr }`. `Kr` is fresh random bytes, not derived from `k`.
- **Frontend changes:**
  - `lit.js` unwraps `Kr` with the same `unwrapKey` call (`lit.js:135-143`)
  - `decryption.js` is unchanged
  - `Reader.jsx` downloads its copy instead of the Arweave ciphertext
  - `keyStore.js` keeps `Kr` instead of `k`
- **How long `k` stays in the enclave:** one request, from about 5 ms for a 1 MiB book to about 0.3 s for a 150 MiB one (§13). Nothing is kept between requests, so a restart loses nothing.
- **Lit calls:** one per browser, per book, per access period, as today, **provided the reader's encrypted copy is kept** until access ends (D10). Without a kept copy, each open needs a new copy, which means `k`, a new wallet signature and a new Lit call (~1 cent).
- **Checked with simulations on 2026-10-27** (scripts kept outside the repo; Lit, AWS and the attestation format simulated):
  - the parent never saw `k` or the book's text
  - refused: replayed, forged and cross-book grants, a modified image, a debug-mode enclave, a swapped key, and a grant replayed after a restart

---

## 6. Proving the renderer to Lit (attestation)

### 6.1 Why it is needed

Lit must wrap `k` only to a key that lives **inside the reviewed renderer image, inside a TEE**. If it wrapped to whatever key the backend names, then whoever controls the backend would get every `k`. That is the property R4 promised the relay would never have.

### 6.2 Options

| | How Lit trusts the renderer key | Trust anchors | Work inside the Lit Action | Verdict |
|---|---|---|---|---|
| **A. Google Confidential Space** | A Google-signed OIDC token with `eat_nonce = sha256(spki)` and the image digest on an allowlist | Google attestation + confidential-VM hardware + the reviewed image | Fetch the JWKS (1 of the 50 allowed fetches), verify RS256 with WebCrypto, check the claims | Recommended on 2026-10-26; not chosen (D1) |
| B. AWS Nitro Enclaves | A Nitro attestation document (COSE_Sign1, ES384, cert chain to the AWS Nitro root), PCRs on an allowlist, and its `public_key` field | AWS Nitro PKI + the reviewed image | Bundle a CBOR parser, COSE and X.509 chain validation into the Action | **Chosen (D1).** More security code in the Action (U10) |
| C. Pinned key, no attestation in Lit | The renderer's public key is a constant in the Action; its private key is sealed with AWS KMS to the enclave's measurements | B's anchors **+ anyone who can edit the KMS key policy** | None | Downgrade: an account admin who changes the policy can obtain every `k` |
| D. No TEE (the backend renders) | A backend key is a constant in the Action | The backend operator | None | Downgrade: breaks "the backend never holds a raw key", so a backend breach exposes every book |

**Checks the Action makes on a Nitro attestation (B, chosen).** These follow AWS's validation steps [N2]:
- decode the CBOR `COSE_Sign1` (tag 18); its protected header must name ES384 (`{1: -35}`)
- build the chain from `certificate` through `cabundle`, which lists the root first, and check that it ends at the AWS Nitro root, pinned as a constant by its published fingerprint (`64:1A:03:21:…:8F:79:BB:5B`)
- every certificate's validity period includes `now`, the chain clock the Action already computes (AWS: no CRL check)
- the COSE signature verifies with the public key in `certificate`
- `timestamp` is recent; how recent is settled by spike U11
- the PCRs are not all zero, since debug-mode enclaves report zeros [N3]
- PCR0, PCR1 and PCR2 match a **constant allowlist**
- `public_key` equals `rendererPublicKey` byte for byte, so the backend cannot swap in its own key

**Checks on a Confidential Space token (A, the alternative):**
- the signature, using the JWKS key whose `kid` matches the token
- `iss === "https://confidentialcomputing.googleapis.com"`
- `aud === "alexandria-renderer"`
- `exp > now`, where `now` is the chain clock the Action already computes
- `swname === "CONFIDENTIAL_SPACE"`
- `dbgstat === "disabled-since-boot"`; debug images are refused
- `submods.confidential_space.support_attributes` includes `"STABLE"`
- `submods.container.image_digest` is in a **constant allowlist**
- `eat_nonce` contains `sha256hex(rendererPublicKey)`, so the backend cannot swap in its own key

**The image allowlist is part of the Action's CID.** A new renderer release therefore means a new CID and another `npm run lit:register`, the same rule as the domain allowlist (KEY-BINDING.md R2). Permit two digests while a rollout is in progress.

**Why B, although A was recommended on 2026-10-26.**
- **The case for A:** it is a standard JWT check, using primitives T2 found in the Lit runtime (`fetch`, `crypto.subtle`; KEY-BINDING.md T2). B puts more parsing code (CBOR, COSE, X.509) into security-critical, CID-pinned source.
- **D1 chose B anyway:**
  - it is cheaper (§13)
  - Marlin Oyster, the most usable decentralized host found (`TEE-PROVIDER-RESEARCH.md`), is also Nitro, so the same check carries over to it
- **Still unknown:** whether Lit's runtime can verify ES384 (U10).

### 6.3 Platform facts (checked 2026-10-26)

**Google Confidential Space**
- **Token issuer and keys.** OIDC discovery at `https://confidentialcomputing.googleapis.com/.well-known/openid-configuration` gives `issuer` = that host, a `jwks_uri` under `www.googleapis.com/service_accounts/v1/metadata/jwk/…`, and `RS256`. Fetched live; the JWKS holds RSA keys.
- **Requesting a token.** A workload asks for a custom token by sending `POST http://localhost/v1/token` on `/run/container_launcher/teeserver.sock` with `audience`, `nonces` and `token_type` (`OIDC` or `PKI`) [G2].
- **Nonce size.** Each nonce is 10–74 bytes per [G2], but 8–88 bytes per [G1]. A 64-byte hex digest fits both.
- **Claims.** `submods.container.image_digest`. `dbgstat` is `disabled-since-boot` in production images and `enabled` in debug images. `swname` is `CONFIDENTIAL_SPACE`. `support_attributes` takes values such as `STABLE` [G1].
- **Validation.** For OIDC tokens, check the signature with the JWKS key whose `kid` matches, then check the audience and nonces [G2].

**AWS Nitro Enclaves**
- **Isolation.** Enclaves "have no persistent storage, interactive access, or external networking", and their memory cannot be reached by "root or admin" of the parent instance [N1].
- **Price.** "No additional charges" beyond the EC2 instance [N1].
- **Attestation document.** CBOR, signed with COSE_Sign1 using ES384. It holds `pcrs`, `certificate`, `cabundle` and optional `public_key`, `user_data` and `nonce` of up to 1024 bytes each. The chain validates to the AWS Nitro root, whose fingerprint is published [N2].
- **Measurements.** PCR0 measures the enclave image. Debug-mode enclaves report all-zero PCRs [N3].
- **KMS.** Attested `Decrypt` and `GenerateDataKey` return plaintext encrypted to the attestation document's public key [N4]. Key policies can require the enclave's measurements [N5].

**Not checked:** whether a Confidential Space workload can accept inbound connections (U4). Prices are in §13.

### 6.4 Why not render inside a Lit Action

Lit already runs our Action in a TEE, so rendering there would need no second platform. The documented limits [L1] rule it out:
- **Memory:** an Action gets 64 MB, but uploads go up to 150 MB (`AlexNode/config/uploadLimits.js:1`).
- **Response size:** at most 1 MB per response.
- **Cost:** every page would be a separate call at about 1 cent each (U6).

The current design already keeps PDFs out of Lit on purpose (`AlexNode/controller/litProtocol.js:8-9`).

### 6.5 Decentralized TEE networks (checked 2026-10-26)

**What decentralization changes, and what it doesn't.**
- **It removes the single operator.** No one company can switch the renderer off or refuse to host it, and app identity and key release can be governed on-chain.
- **It does not remove trust in the hardware vendor.** Every TEE's attestation ends at a manufacturer or cloud root: Intel for TDX, AMD for SEV, AWS for Nitro. That is true of Lit's own TEE too.
- **Running on several platforms helps availability** (any one can serve) **but widens trust**: a break in any one of them exposes `k`. TEEs can't give both at once.

| | Phala Cloud (dstack) | Oasis ROFL | Marlin Oyster |
|---|---|---|---|
| TEE | Intel TDX CVMs [PH1] | Intel SGX/TDX; deploy offers list `tdx` [OA1][OA2] | AWS Nitro: its attestation server "uses the NSM API", and operators "prepare their AWS account" [MA1] |
| Who runs the machines | Not stated in the docs read [PH1]. The dstack framework itself also deploys to GCP and AWS [PH2] | "a permissionless pool of ROFL nodes including billing" [OA1]; the CLI defaults to an "Oasis-managed ROFL provider" [OA2] | Third-party operators, each on its own AWS account [MA1] |
| Runs our container | Docker Compose [PH1] | Compose → `.orc` bundle [OA2] | Docker → enclave image [MA1] |
| Inbound HTTP | Ports in the compose file get public endpoints, with HTTP/TCP-over-TLS [PH1] | Proxy URLs such as `https://p<port>.….rofl.app` [OA2] | CVMs talk "over IP (TCP)" [MA2] |
| Price | `tdx.large` (4 vCPU, 8 GB) **$0.232/h ≈ $169/month**, billed per minute [PH3] | Mainnet price not found; the testnet example is 5 TEST/hour [OA2] | Live operator rates: 35–146 USDC/month per enclave, plus a bandwidth cap (`TEE-PROVIDER-RESEARCH.md` §2.4) |
| How our Lit Action could verify it | TDX quote. Phala recommends Automata's on-chain DCAP verifier (Solidity, several chains) [PH1] | Apps are "managed through the Oasis Sapphire blockchain", and Sapphire contracts can verify ROFL origin [OA1]. The Action already reads EVM chains | A Nitro attestation (as option B), or Marlin's verifier server / RISC Zero proof [MA1][MA2] |

**Marlin Oyster and Akash were researched in depth on 2026-10-27: see `TEE-PROVIDER-RESEARCH.md`.** In short: Oyster can prove our exact image and bind our own key, at 35–146 USDC/month per enclave plus a bandwidth cap. But one operator runs about 90% of its jobs, and every operator is on AWS. Akash's confidential compute is experimental, has one TEE provider online (GPU only), and its attestation can't tie a key to our code.

**Open questions for each, to settle in a spike:**
- **Phala:** who operates the hardware; whether the Action can use Automata's verifier without sending a transaction.
- **Oasis:** whether third-party providers exist on mainnet; the mainnet price; how a renderer instance's public key is registered on Sapphire so the Action can check it.
- **Marlin:** answered in `TEE-PROVIDER-RESEARCH.md`: live prices in §2.4, key binding in §2.2.

None of this was tested.

---

## 7. Watermark

- **Burned into the pixels by the renderer.** Every page gets:
  - the footer line `Licensed to: <wallet> | Opened: <date> | Expires: <date of grant.n>`, or, for a review copy, today's review wording (`Reader.jsx:28-30`)
  - a faint diagonal mark with the wallet
  - an 8-character **session id**

  The spike (§12) rendered all of these.
- **The expiry date now comes from the chain** (`grant.n`). This also fixes today's bug: `Expires:` is read from `sessionStorage` or defaults to now + 7 days (`Reader.jsx:85-88`; see CLAUDE.md).
- **Audit log** in the backend's Postgres, one row per session: `sessionId`, wallet, `arweaveHash`, `grantedVia`, created, `notAfter`, and pages served. It maps a leaked page's session id back to a wallet. It is also a reading history, so retention needs a decision (D5).
- **Later, not v1:** an invisible, forensic watermark that survives cropping.

---

## 8. Changes by repository

*(2026-11-29: V1 already removed `keyStore.js`, `decryption.js`, `pdf-lib`, `getEncryptedBook` and `unlockBook`, and moved the watermark into AlexNode. The rows below are the target; §0 says what is left from V1. Notably, `litAction.js` v2 must also **remove** V1's `SERVER_SESSION_KEY_HASHES` pin.)*

### Frontend (this repo)
| File | Change |
|---|---|
| `src/services/litAction.js` | **v2.** New params `rendererPublicKey` and `rendererAttestation`. Adds the Nitro attestation check (§6.2), the `rentals()` read and the grant wrap. **Removes the wrap of `k` to the browser key.** New constants: the AWS Nitro root fingerprint and the PCR allowlist. New CID. |
| `tests/decryptionAction.test.js` | Keep all 55 tests, with the success cases re-pointed: a grant opens with the renderer key and **never** with the session key. Add the tests in §11. |
| `src/services/lit.js` | `unlockBookKey` → `openReadingSession`: the same signing, then `POST /api/read/session`, then unwrap `P`. |
| `src/pages/Reader.jsx` | Drop the download, decryption, pdf-lib watermark and pdf.js document. Add page fetch → decrypt → draw, prefetch and zoom (re-render at a new `scale`). The countdown comes from `notAfter`. |
| `src/services/keyStore.js` | Store `{ sessionId, P, notAfter, grantedVia }`. On first run, delete old entries that hold a `k`. |
| `src/services/decryption.js` | Delete. |
| `package.json` | `pdf-lib` and `pdfjs-dist` are imported only by `Reader.jsx` (checked), so they leave the bundle. |
| `src/services/api.js` | Add the session and page calls. Remove `getEncryptedBook` and `unlockBook` at cut-over. |
| `CLAUDE.md` | Rewrite the decryption flow. |

### Backend (AlexNode)
| Area | Change |
|---|---|
| Routes | `POST /api/read/session/:arweaveHash` replaces `POST /api/rental/unlock/:arweaveHash`. Add `GET /api/read/session/:id/page/:n`. Keep `decrypt-params` as the free pre-check. |
| `unlock.controller.js` → `session.controller.js` | Reuse every pre-check. Add the renderer attestation cache and the forward to `POST /sessions`. Keep refusing plain keys. |
| Prisma | New `ReadingSession` audit model and its migration. |
| Limits | Pages per session per minute; a global cap on renderer concurrency. |
| Tests | Mirror `tests/unlockRelay.test.js` and add the tests in §11. |
| Docs | KEY-BINDING.md: R3 and a new v2 section. CLAUDE.md. |

### Renderer (new service; where it lives is decision D6)
- **Stack.** Node 20, `pdfjs-dist` (Apache-2.0) and `@napi-rs/canvas` (MIT); both already render correctly here (§12). No PDF code is shared with the browser any more.
- **Requests, from the backend only:** attestation, open a session, page `n`.
  - On Nitro these are messages over vsock. The parent relays the backend's calls, since the enclave has no HTTP endpoint of its own [N6].
  - This plan writes them as `GET /attestation`, `POST /sessions` and `GET /sessions/:id/pages/:n`.
- **Untrusted PDFs** (risk K2):
  - one worker process per book, and `k` is given only to that worker
  - `maxImageSize` set (pdf.js 6 defaults to no limit); `enableXfa` left at its default, `false`
  - no network of its own: on Nitro its only channel is vsock to the parent [N6]
- **The parent instance is untrusted.** It is our EC2, and whoever has root on it sees every byte on vsock. So nothing crosses in the clear: `k` arrives only inside a grant sealed to the enclave's key, and results leave only encrypted to the reader's key. The enclave answers nothing without a grant: no "decrypt this" request, even for a book whose `k` it holds.
- **No disk writes**, and no logging of keys, grants or page content. Decrypted PDFs live in an LRU sized for 150 MB books. `k` is dropped when no session uses it.

### Lit account
- Register the **v2** CID in the decrypt group.
- **Never register v1**, today's Action that releases `k` to the browser, under any CID.
  - KEY-BINDING.md records it as `QmQ7zq…`, not registered on 2026-10-17.
  - `litAction.js` was edited on 2026-10-25 (commit `1e67b28`), so today's source derives a different CID: `QmbyEY…` (`npm run lit:register`, dry run, 2026-10-27).
  - If any v1 CID has been registered since, remove it (§10).
- KEY-BINDING.md R6 and step D (removing `Any` from group 1, locking down `alex-encrypt`, closing R9) are still prerequisites. They do not depend on this plan.

---

## 9. Who can see what

| | `k` | Clean PDF | Watermarked pages |
|---|---|---|---|
| Reader's browser | **never** | **never** | yes: its own, decrypted with `P` |
| Backend / relay / logs | never (wrapped to the renderer) | never | never (encrypted to `P`) |
| Lit Action | during one call | never | never |
| Renderer (TEE) | while a session is live | while a session is live | while rendering |
| Cloud operator / the parent host | no, if the TEE holds (K6) | no, if the TEE holds | no, if the TEE holds |

In the transcryption proof of concept (§5.6), the reader's browser **does** receive the whole PDF, in memory: watermarked in the enclave if §0.2 is followed. The rest of this table holds there too.

**V1 (today) is different:** the backend sees `k` and the clean PDF for every book it opens, and the backend and anything that terminates TLS see the watermarked PDF. The reader's browser never sees `k`.

---

## 10. Cut-over, and books already exposed

- **According to KEY-BINDING.md, the browser-release Action has never been live.** On 2026-10-17 the decrypt Action was "not registered yet" (Status table). If that is still true, **no reader has received a real book's `k` through the app.** Confirm this on the account with `list_actions` for the decrypt group before relying on it.
- **So: do not run step C with v1.** Go from R6 and step D straight to v2.
- **F3/R9 are separate.** While `Any` sits in group 1, anyone holding the backend upload key could unseal envelopes or export the PKP. If that ever happened, the affected books are exposed whatever this plan does. The R9 remedy is a new PKP and re-sealing every envelope.
- **If v1 does go live before v2,** treat every book opened under it as exposed. Since Arweave is permanent, the only remedy is to upload the book again, which gives a new `k` and a new `arweaveHash`.
- **Update 2026-11-29:** the browser-release Action **did** go live on testnet (`QmWDjC…` and `QmbyEY…` in group 2), so every testnet book opened through it counts as exposed, as above. Since V1, nothing releases `k` to a browser. `npm run lit:lockdown` removes those CIDs (V1-CUTOVER-PLAN.md).
- **Cut-over gate:** v1 is in no group, `LIT_DECRYPT_ACTION_CID` is v2, and `/api/rental/unlock` is gone (✅ since 2026-11-29). Since V1, also: the V1 server-pinned CID is in no group, and the server session key file is destroyed (§0.3).

---

## 11. Tests to add

**Lit Action v2** (simulated runtime, same harness as today). Each case is refused and **unseals nothing**:

| Case | Expect |
|---|---|
| COSE signature invalid, or not ES384 | `renderer_attestation_invalid` |
| The chain does not end at the pinned AWS Nitro root | `renderer_attestation_invalid` |
| A certificate outside its validity period, or a stale `timestamp`, on the chain clock | `renderer_attestation_expired` |
| All-zero PCRs (debug mode) | `renderer_attestation_invalid` |
| PCR0, PCR1 or PCR2 not on the allowlist | `renderer_image_not_permitted` |
| `public_key` ≠ `rendererPublicKey`: the backend swaps in its own key | `renderer_key_mismatch` |

Invariants and positive cases:
- **No response ever contains `k`.** `wrappedGrant` does not open with the browser session key, but does open with the renderer key.
- **The negative test, kept:** rented book A + envelope B → denied (today's #7).
- **`grant.n` is correct for each door:** the rental expiry from `rentals()`, the end of the review window, and `0` for the uploader.
- **An oversized grant** → `grant_too_large`.

**Renderer**
- A grant for book A used to open a session on book B → refused (`h` check, and the GCM tag).
- A session-key hash mismatch → refused.
- After `notAfter` → pages refused.
- A forged grant carrying the wrong `k` → refused (GCM).
- A page decrypts only with `P`, with the AAD `sessionId:n:scale`. A swapped page fails.
- The watermark is present on every page, by a pixel check of the footer region.
- Hostile PDFs (a fuzzing corpus): a worker crash affects no other book, and no `k` appears in crash output.

**Backend**
- A plain `k` in the Lit answer → refused, as today.
- The per-session page rate limit holds.
- One audit row is written per session.
- No body is logged.

**Live, after deployment, in the style of step E**
- Renter, staked uploader, librarian and stranger.
- An expired message.
- A swapped renderer key, injected through a test hook.
- A debug-mode enclave (all-zero PCRs) is refused.
- `k` appears nowhere in the browser: inspect IndexedDB, memory snapshots and the network.

---

## 12. Measurements (spike, 2026-10-26)

**Setup:**
- **Software:** Node 20.19.0, `pdfjs-dist` 6.0.227 with `@napi-rs/canvas` 1.0.0, both already installed in this repo
- **Machine:** i7-12650H laptop
- **PDF:** synthetic, 12 pages and 556 KB — 11 dense text pages and one photo-like page
- **Per page:** render, then burn in the watermark, then encode at quality 80

| Scale (pixels) | Page | Render + watermark | WebP | JPEG | PNG |
|---|---|---|---|---|---|
| 1.5 (918×1188) | text | 22 ms | 175 KB / 84 ms | 258 KB / 12 ms | 542 KB / 41 ms |
| 1.5 (918×1188) | photo | 112 ms | 158 KB / 69 ms | 205 KB / 11 ms | 1206 KB / 67 ms |
| 2.0 (1224×1584) | text | 17 ms | 252 KB / 130 ms | 395 KB / 20 ms | 742 KB / 71 ms |
| 2.0 (1224×1584) | photo | 105 ms | 239 KB / 111 ms | 330 KB / 20 ms | 1981 KB / 128 ms |

What the numbers show:
- **Encoding, not rendering, dominates.** WebP is 23–36% smaller than JPEG but 5.6–7× slower to encode (D2).
- **Bandwidth.** At 160–250 KB a page, reading a 300-page book end to end transfers about 50–75 MB.
- **Opening the document** took 57 ms (562 ms on the first, cold run); the process used 155 MB of resident memory.

**Not measured (U5):** real books (scans, embedded fonts, a 150 MB file), TEE hardware, and memory per open book.

---

## 13. Costs

| Item | Today | v2 | Basis |
|---|---|---|---|
| Lit | one call per unlock (browser + wallet + book, until access ends) | one call per session (until `notAfter`, a renderer restart, or a new browser) | ~1 cent a call (U6) |
| Renderer | — | always-on Nitro EC2 instance(s): **~$55/month each** (D1), ~$110/month for two | see below |
| Bandwidth | one ciphertext download per open | transcryption: one copy per open; pages: ~160–250 KB per page viewed | §12; AWS: 100 GB/month free, then ~$0.09/GB (below) |

**Confidential Space price, the alternative (checked 2026-10-26, us-central1, on-demand).**
- **The fee itself:** Confidential Space has "no additional cost"; you pay for the Confidential VM [G4].
- **The confidential surcharge:** a Confidential VM with **AMD SEV** adds $0.005479 per vCPU-hour and $0.0007342 per GiB-hour [G5].
- **The machine:** `n2d-standard-2` (2 vCPU, 8 GB) is Google's own example for Confidential Space [G6]. Its base price is **$0.0845/hour** [P1].
- **Per VM:** $0.0845 + 2 × 0.005479 + 8 × 0.0007342 = **$0.1013/hour, about $74/month** (730 h). The surcharge itself is $12.29 of that. [P1] also lists a lower monthly base, $49.36 instead of $61.69; with it the total is about $62. The reason for the difference was not checked.
- **Two VMs** (K5): about $124–148/month.

**Chosen for the proof of concept (D1): AWS Nitro Enclaves on our own EC2 instance.**
- **The enclave adds nothing to the bill.** AWS: "no additional charges" beyond the EC2 instance [N1].
- **Instance:** `c6g.large` (arm64, 2 vCPU, 4 GiB) **from $0.068/hour ≈ $50/month** in the cheapest region [P2]. Marlin runs a 1 vCPU / 2 GiB enclave on this same type [research §2.4], so it can host an enclave plus a small parent. For the renderer, `m6g.large` (2 vCPU, 8 GiB) is from $0.077/hour ≈ $56/month [P2]. Both types support enclaves; only `.medium` and `.metal` are excluded in these families [N1].
- **Data transfer:** billed per use, not as a cap. The first 100 GB/month out of AWS is free across all regions [P3]; after that about $0.09/GB in US East (third-party figure) [P4]. At 160–250 KB per page, 100 GB is about 400,000–600,000 pages.
- **AWS free tier:** accounts created on or after 2025-07-15 get $100 plus up to $100 in credits on a "Free Plan" (secondary sources) [P5]. The instance types those sources list for that plan (t3, t4g, c7i-flex, m7i-flex) **don't appear in AWS's Nitro Enclaves supported list** [N1]. Expect to need the paid plan; check in the billing console whether the credits still apply there.
- **Fixed extras:**
  - a public IPv4 address: $0.005/hour, about $3.65/month [P6]
  - the root disk: about $0.64–1.60/month for 8–20 GB, at the $0.08/GB-month that AWS uses in its example [P7]

  That makes about **$55/month** before data transfer.
- **Busy costs the same as idle.** On-Demand instances are billed for running time, per second [P8]. The only CPU-usage charge AWS lists is T2/T3 Unlimited mode, and `c6g` is not a T instance. Heavy use hits a capacity ceiling (below) instead, and grows the data-transfer and Lit bills.

**Capacity at that price: transcryption, measured 2026-10-27.**

How it was measured:
- **Machine:** the i7-12650H laptop, one core, Node 20.19.0. **Not yet on Graviton2.**
- **Per open:** RSA-4096 grant unwrap, AES-256-GCM decrypt and re-encrypt of the whole book, RSA-2048 wrap of Kr.

| Book | CPU per open | Opens/hour, 1 core | Opens/hour at the 0.75 Gbps network baseline [N7] | Opens in the free 100 GB/month |
|---|---|---|---|---|
| 1 MiB | 4.9 ms | ~736,000 | ~322,000 | ~95,000 |
| 10 MiB | 17.5 ms | ~206,000 | ~32,000 | ~9,500 |
| 45 MiB (3,000-page text PDF, upper end) | 71.3 ms | ~50,000 | ~7,150 | ~2,100 |
| 150 MiB (`MAX_FILE_SIZE_MB`) | 294 ms | ~12,000 | ~2,150 | ~640 |

- **Network is the ceiling, not CPU.** From 10 MiB up, the network baseline runs out 5–6× before one laptop core does; at 1 MiB, only 2.3× before. Bursting above the baseline is possible for 5–60 minutes, best effort [N7].
- **Per-open costs that grow:**
  - **Lit:** about 1 cent per unlock (KEY-BINDING.md U6), which is what it costs today too.
  - **Data transfer past 100 GB:** about $0.09/GB [P4], so about $0.001 for a 10 MiB book and $0.014 for a 150 MiB one. Today's flow already sends the whole ciphertext per open (`GET /api/storage/:hash/data`), so this moves the traffic rather than adding it.
- **Not measured:**
  - vsock throughput
  - the parent's own work
  - Graviton2 speed
  - memory: the simple version holds three copies of the book at once, so about 450 MiB per concurrent 150 MiB open; streaming would fix that

**Not offered or not known (Confidential Space).**
- AMD SEV-SNP is cheaper, but Confidential Space offers only SEV or TDX [G6].
- Spot VMs (60–91% off [G5]) are documented for Confidential Space only with GPUs; CPU-only Spot is not stated [G6].
- Not priced: disk and egress.

---

## 14. Risks and limits

| # | Risk | Mitigation |
|---|---|---|
| K1 | The renderer holds `k` for every book with a live session, which makes it a high-value target | TEE; minimal code; `k` only in that book's worker; drop `k` when idle; no network of its own (Nitro: vsock to the parent only) |
| K2 | **Hostile PDFs.** Anyone can upload one: a signed upload proves the wallet, not the content. The renderer parses it while other books' keys sit in memory, so a pdf.js or canvas exploit in a shared process could read them. In the browser today, the same exploit reaches one book for one reader. | One process per book; patch pdf.js promptly; `maxImageSize`; no XFA; fuzzing tests |
| K3 | Screenshots and automated scraping | Not preventable. Every page carries the wallet and session id; per-session rate limits slow scraping |
| K4 | Watermark removal by cropping or inpainting | Session id in several places; a forensic watermark later |
| K5 | Renderer down means nobody can read | Run 2+ instances. Sessions live in one instance's memory, so failover costs a new signature and Lit call |
| K6 | Trust in the cloud's attestation (Google or AWS) and in TEE hardware (side channels) | The same class of trust as Lit's own TEE. Documented, not removed |
| K7 | UX: no text selection, search or screen reader in v1; pages arrive over the network | Prefetch; decision D4 |
| K8 | Privacy: the audit log is a reading history | Retention decision D5 |
| K9 | **v1 still permitted anywhere means a renter can still get `k`** | Cut-over gate (§10) |
| K10 | **Deleting `k` in JavaScript is best effort.** Zeroing a buffer doesn't reach copies in immutable strings (the grant's JSON and its base64 `k`) or inside the crypto library. Those stay in enclave memory until garbage collection reuses it. The parent can't read that memory, but an exploit inside the enclave could (K2). | Lit wraps `k` on its own and binds the grant's details through the RSA-OAEP `label`. The enclave `unwrapKey`s it straight into a non-extractable key, as `lit.js:135-143` does in the browser today. This works in Node (checked 2026-10-27); whether the Lit runtime supports `label` is part of U1. Production could use a language that controls key memory, such as Rust. |

---

## 15. Unknowns (measure, don't assume)

| | Question | Measured by |
|---|---|---|
| U1 | Does the Lit runtime's `crypto.subtle` import and encrypt with an RSA-OAEP-**4096** `spki`, including a `label` (K10)? T5 proved the encrypt path with a 2048-bit key and no label only. (Confidential Space only: does it verify RSASSA-PKCS1-v1_5/SHA-256?) | S2 |
| U2 | *Confidential Space only, not needed for D1.* Can an Action `fetch` Google's JWKS from inside Lit? T2 showed `fetch` exists, but not to this host. | — |
| U3 | *Confidential Space only, not needed for D1.* Does a custom token come back with our `aud` and a 64-byte nonce, and what are the claim values on a production image? | — |
| U4 | *Confidential Space only, not needed for D1.* Can the backend reach a Confidential Space workload (inbound port)? | — |
| U5 | Render time, size and memory on real books, including a 150 MB scan, on TEE hardware | S1 |
| U6b | ✅ Priced (§13). Nitro on `c6g.large`: ~$55/month with disk and IPv4, plus data transfer per GB. Confidential Space: ~$74/month; its egress, disk and CPU-only Spot were not priced | AWS and GCP pricing pages |
| U7 | How pdf.js behaves on hostile PDFs in Node workers, and whether crashes stay contained | fuzz corpus in P3 |
| U10 | Does the Lit runtime verify ECDSA P-384 / SHA-384 (`crypto.subtle`), and do a CBOR and X.509 parser fit in the Action? | S2 |
| U11 | A real Nitro attestation from our own enclave: does it carry our `public_key`, and does the exact function planned for the Action accept it? How fresh must `timestamp` be? | S3 |
| U12 | Throughput and latency of transcryption and page images through vsock and the parent on `c6g.large`. The laptop numbers in §13 are not Graviton2 | S3 |
| U13 | Does `@napi-rs/canvas` ship for linux-arm64 (Graviton)? The transcryptor needs no native code | Check the package, or build |
| U14 | Transcryption: can the browser keep a reader's encrypted copy (up to 150 MiB) until access ends? Storage quotas in Chrome and Firefox | Test in both browsers before D10 |

---

## 16. Build plan

Each phase is done and checked before the next starts. P2–P5 are code only; P6–P8 touch live accounts.

**The proof of concept runs these phases with the transcryptor (§5.6) in place of the renderer:**
- **P1:** S2 and S3.
- **P2:** unchanged; the Action is the same.
- **P3:** a transcryptor.
- **P4:** the relay forwards to it.
- **P5:** the smaller frontend change in §5.6.

Page rendering is then a second pass through P3–P8.

**Since V1 (2026-11-29):**
- **P4:** the backend route, the single-use check, the limits and the ciphertext cache exist, so the work is to swap the decrypt step for the enclave call.
- **P5:** the Reader already downloads a copy. The work is to restore the browser session key and decrypt the copy with `Kr`.
- **P8:** also performs §0.3, removing V1.

| Phase | Work | Done when |
|---|---|---|
| **P0** | Owner answers D2–D10 (D1 ✅) | Every decision recorded here |
| **P1** | Spikes. **S1:** real books (U5). **S2:** a throwaway probe Action that never touches the PKP: an ES384 verify on a locally signed test message, a CBOR and X.509 parse, and an RSA-OAEP-4096 wrap (U1, U10; a few cents). **S3:** a Nitro hello enclave on `c6g.large` that returns an attestation naming its own key, verified in Node with the exact function planned for the Action (U11, U12). | U1, U5 and U10–U14 answered in §15 |
| **P2** | Lit Action v2 + tests | All 55 old tests (re-pointed) and the §11 tests pass, mutation-checked like the existing suites |
| **P3** | Renderer service, run locally. A dev attestation stub exists, and v2 must **refuse** it (not signed by the AWS root, PCRs not on the allowlist). | Renderer tests pass, including the hostile-PDF corpus |
| **P4** | Backend session and page routes, audit model, limits, tests | Backend suites pass |
| **P5** | Frontend: Reader v2, session store, old-key cleanup, PDF libraries out of the bundle | `npm run build`; manual read through the local renderer |
| **P6** | Deploy the renderer as a Nitro enclave. Record its PCR0, PCR1 and PCR2 (printed by `nitro-cli build-enclave` [N3]), put them in the Action's allowlist, then `npm run lit:register`. **Only after R6 and step D.** | v2 CID registered in the decrypt group, with nothing else beside it |
| **P7** | Live tests (§11) | All pass; `k` found nowhere on the reader's device |
| **P8** | Cut-over (§10) and docs (KEY-BINDING.md R3 and v2 section, both CLAUDE.md files) | Gate met |

---

## 17. Decisions for the owner

| | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | TEE platform | Confidential Space · Nitro Enclaves · Phala Cloud · Oasis ROFL · Marlin Oyster · ~~Akash~~ (§6.2, §6.5, `TEE-PROVIDER-RESEARCH.md`) | ✅ **Decided 2026-10-27: the proof of concept runs on AWS Nitro Enclaves on our own EC2 instance.** Decentralized options come later. Marlin Oyster is also Nitro, so the Action's attestation check carries over and only its allowlist grows. Other hardware families need their own check, so keep it **pluggable**. |
| D2 | Image format and default scale | WebP (smaller, slower to encode) · JPEG (5.6–7× faster to encode, 30–57% bigger) | WebP at 1.5×, unless S1 shows the CPU cost is too high |
| D3 | `SESSION_MAX` | Shorter means faster revocation and more Lit calls | 24 h |
| D4 | Text selection, search, accessibility in v1 | None · server-side search that returns page numbers only | None in v1 |
| D5 | Audit log retention | Until access ends · N days · indefinitely | Until access ends + 90 days |
| D6 | Where the renderer code lives | A new repo · `AlexNode/renderer` | A new repo: different deploy target, smaller review surface |
| D7 | Do all three doors go through the renderer, including the uploader? | All · rental and review only | All. One rule: `k` never leaves a TEE |
| D8 | Who pays for renderer hosting (~$55/month per Nitro instance, §13) | Subsidy · a share of the rental fee | Owner's call |
| D9 | Build without a TEE first, while only testnet books exist? | **(a)** The renderer runs beside the backend, and the Action pins its key (option C/D in §6.2): no instance cost, but whoever controls that server can read every book. That is no worse than the live account today, where the backend can already unseal every book until step D (KEY-BINDING.md, "Two consequences"). **(b)** Nitro from the start | (a) on testnet only, but **never with real books**. Everything except attestation is shared code, so moving to (b) adds only the attestation check in the Action and the attestation request in the enclave. ✅ **Built 2026-11-29 as V1 (a)** (KEY-BINDING.md R10). Whether real books may use it is D11. |
| D10 | Transcryption PoC (§5.6): where is the reader's encrypted copy kept until access ends? | The browser (IndexedDB, as ciphertext) · the backend (which cannot open it) · nowhere (a new Lit call and signature on every open) | The browser, as `keyStore.js` keeps `k` today, if U14 shows the quotas allow it; otherwise the backend |

---

## Sources

- [L1] Lit Actions limits, https://developer.litprotocol.com/lit-actions/limits (16 MB code + params, 15 min, 64 MB memory, 50 fetches, 1 MB response, 10 key operations; read 2026-10-26)
- [G1] Confidential Space token claims, https://docs.cloud.google.com/confidential-computing/confidential-space/docs/reference/token-claims
- [G2] Confidential Space, access resources not managed by Google Cloud IAM, https://docs.cloud.google.com/confidential-computing/confidential-space/docs/connect-external-resources
- [G3] OIDC discovery, https://confidentialcomputing.googleapis.com/.well-known/openid-configuration (fetched live 2026-10-26)
- [G4] Confidential Space pricing, https://cloud.google.com/confidential-computing/confidential-space/pricing ("There is no additional cost to use Confidential Space…"; read 2026-10-26)
- [G5] Confidential VM pricing, https://cloud.google.com/confidential-computing/confidential-vm/pricing (AMD SEV, SEV-SNP and TDX surcharges; read 2026-10-26)
- [G6] Deploy workloads, https://docs.cloud.google.com/confidential-computing/confidential-space/docs/deploy-workloads (SEV or TDX; example `n2d-standard-2`; Spot only mentioned for GPUs)
- [P1] gcloud-compute.com, n2d-standard-2 (a third-party mirror of Google's prices, updated 2026-10-25), https://gcloud-compute.com/n2d-standard-2.html. Google's own page loads its tables with JavaScript, so they could not be read directly.
- [P2] instances.vantage.sh — https://instances.vantage.sh/aws/ec2/c6g.large , /m6g.large , /c6a.xlarge ("starting at" price, read 2026-10-27)
- [P3] AWS, "AWS price reduction for data transfers out to the internet" (100 GB/month free) — https://aws.amazon.com/about-aws/whats-new/2021/11/aws-price-reduction-data-transfers-internet
- [P4] CloudZero, AWS egress costs — https://www.cloudzero.com/blog/aws-egress-costs (third party)
- [P5] Tech Insider, "What Changed in the AWS Free Tier for 2026" — https://tech-insider.org/what-changed-in-the-aws-free-tier-for-2026/ ; Infratally — https://infratally.com/articles/aws-free-tier-2026/ (secondary)
- [P6] AWS, Amazon VPC pricing (public IPv4 address, in use or idle: $0.005/hour) — https://aws.amazon.com/vpc/pricing/
- [P7] AWS, Amazon EBS pricing (gp3; the page's example region charges $0.08/GB-month, region not named) — https://aws.amazon.com/ebs/pricing/
- [P8] AWS, EC2 On-Demand pricing ("by the hour or second (minimum of 60 seconds)"; "from the time an instance is launched until it is terminated or stopped") — https://aws.amazon.com/ec2/pricing/on-demand/
- [PH1] Phala Cloud FAQ, https://docs.phala.com/phala-cloud/faqs
- [PH2] dstack-cloud overview, https://docs.phala.com/dstack-cloud/overview
- [PH3] Phala Cloud pricing, https://cloud.phala.com/about/pricing (read 2026-10-26)
- [OA1] Oasis ROFL, https://docs.oasis.io/build/rofl/
- [OA2] ROFL deploy, https://docs.oasis.io/build/rofl/workflow/deploy
- [MA1] Marlin Oyster monorepo README, https://github.com/marlinprotocol/oyster-monorepo
- [MA2] Marlin, https://marlin.org/
- [N1] What is Nitro Enclaves?, https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave.html
- [N2] Verifying the root of trust, https://docs.aws.amazon.com/enclaves/latest/user/verify-root.html
- [N3] Cryptographic attestation, https://docs.aws.amazon.com/enclaves/latest/user/set-up-attestation.html
- [N4] Cryptographic attestation support in AWS KMS, https://docs.aws.amazon.com/kms/latest/developerguide/services-nitro-enclaves.html
- [N5] AWS KMS condition keys for attested platforms, https://docs.aws.amazon.com/kms/latest/developerguide/conditions-attestation.html
- [N6] Nitro Enclaves concepts, https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave-concepts.html: an enclave "has no external network connectivity, and no persistent storage"; vsock "is the only channel of communication that an enclave can use to interact with external services"
- [N7] AWS, compute-optimized network specifications (`c6g.large`: 0.75 Gbps baseline / 10 Gbps burst) — https://docs.aws.amazon.com/ec2/latest/instancetypes/co.html ; Amazon EC2 instance network bandwidth (burst "typically from 5 to 60 minutes", "on a best effort basis") — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-network-bandwidth.html
- `AlexNode/KEY-BINDING.md`: R2–R6, R8, R9, T2, T5, U6, Status
- Code cited inline. Checks C1–C4 and the §12 spike were run on 2026-10-26 with scripts kept outside the repo.
