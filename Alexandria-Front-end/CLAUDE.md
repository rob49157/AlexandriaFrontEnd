# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Context: Alexandria Frontend

This repository contains the **React frontend** for Alexandria, a decentralized, censorship-resistant Web3 library designed to preserve human knowledge permanently on Arweave.

The frontend is the user-facing layer — it handles wallet interactions, communicates with the backend API for uploads/search, and calls smart contracts directly for all on-chain transactions (staking, registration, rentals, payments). It also displays rented books: the reader signs, and the backend sends back that reader's watermarked copy (the browser never decrypts and never holds a book key).

### Alexandria System Architecture (Full Stack)
- **Frontend (THIS REPO):** React + Vite (wallet connection, upload UI, search, rental, signed book opening, PDF display)
- **Backend Gateway:** Node.js + Express (upload orchestration, validation, encryption, Arweave storage via Irys, PostgreSQL/Prisma indexing) — `AlexNode` repo
- **AI Validation:** Python + FastAPI (OCR/text extraction, content quality analysis, NLP-based checks) — separate service
- **Blockchain:** Base Sepolia (84532) / Solidity (handles $ALEX token, archivist staking, time-bound rental permissions) — `AlexandriaSmartContract` repo
- **Storage:** Arweave via Irys (permanent encrypted file storage) + PostgreSQL on Neon (off-chain search indexing)

### Frontend Responsibilities
This app handles:
- **Wallet Connection:** MetaMask/Rabby integration for signing on-chain transactions on Base Sepolia
- **Upload UI:** PDF file selection + metadata form, sends to backend, then handles on-chain staking
- **Search & Browse:** Query the backend API, display paginated results with category filtering
- **Rental Flow:** Call smart contracts directly to rent books with $ALEX
- **Opening & Display:** The reader signs an EIP-4361 message; the backend has the Lit Action check access, decrypts and watermarks the book, and sends the PDF; the Reader displays it and closes it when access ends
- **Reader Dashboard:** Books rented now (time left, Read →) and rental history
- **Archivist Dashboard:** View own uploads, stake status, countdown to release, publish, set/change the daily rental price, rental revenue
- **Librarian Dashboard:** Review flagged uploads, challenge suspicious content on-chain, claim rewards

### What the Frontend Does NOT Do
- **Validate PDFs** — backend handles all 5 validation layers
- **Encrypt PDFs** — backend generates symmetric keys and encrypts before Arweave upload
- **Decrypt or watermark books** — since 2026-11-29 the backend does both (AlexNode
  KEY-BINDING.md R10): no book key ever reaches the browser
- **Upload to Arweave** — backend uploads encrypted PDFs via Irys
- **Register uploads on-chain** — backend registrar wallet registers uploads to AlexandriaLibrary
- **Store data** — backend manages PostgreSQL, frontend only reads via API
- **Listen to blockchain events** — backend event listener syncs on-chain state to PostgreSQL

## Key Flows

### Upload Flow (Archivist)
```
=== FRONTEND (UI + on-chain transactions) ===
0. Upload page shows the wallet's limits first (GET /api/upload/quota/:address):
   uploads waiting for a stake (max 3, each with "Stake now →"/"View progress →"),
   uploads in the last 24 h (max 10), and the shared daily storage budget. At a
   limit the button is disabled and the reason shown.
1. Archivist selects PDF file and fills in metadata (title, author, category, description)
2. The wallet signs an EIP-4361 message naming the PDF's SHA-256
   (buildUploadMessage in src/services/unlockMessage.js); frontend sends PDF +
   metadata + wallet address + authMessage + authSignature: POST /api/upload
3. Backend checks the signature and limits → validates → encrypts (AES-256) → signs the Arweave L1 tx → seals key envelope in Lit TEE → indexes in Postgres → posts to Arweave (202); a worker stores it and registers it on AlexandriaLibrary
4. Frontend polls GET /api/storage/:arweaveHash until status is "pending"

=== FRONTEND (on-chain, signed by archivist's wallet) ===
5. Frontend calls token.approve(stakeContractAddress, 100 ALEX) — archivist signs
6. Frontend calls stake.stake(arweaveHash, 100 ALEX) — archivist signs
7. Backend event listener picks up on-chain Staked event → updates status
8. Display confirmation with arweaveHash and stake status

=== 14-DAY CHALLENGE WINDOW (starts at the stake, stake.sol CHALLENGE_PERIOD) ===
9. Librarians may read the book (Lit Action review door) and challenge it
10. No challenge by the end → Archivist dashboard shows "Publish & reclaim stake"
    (GET /api/stake/archivist/:address → canPublish) → stake.unstake(arweaveHash),
    archivist signs → book Approved (rentable), stake returned, upload reward paid.
    Nothing approves it automatically: only the staker can call unstake()
11. Challenged → see Challenge Flow

=== AFTER APPROVAL: RENTAL PRICE (Archivist dashboard, PriceEditor) ===
12. An Approved book is not rentable until it has a price. The archivist types a
    daily price in $ALEX → rent.setBookPrice(arweaveHash, pricePerDayWei),
    archivist signs. Rent.sol allows only the uploader, only on an Approved book,
    any number of times; rentBook() charges price × days at the moment it runs,
    so a change applies to new rentals only. Archivist gets 70% (payment.sol)
13. Backend listener indexes BookPriceSet → Upload.pricePerDay (search, cards);
    GET /api/rental/book/:hash reads the live price. Amounts stay atomic BigInt
    end to end (utils/formatters.js parseAlexAmount / alexFromWei), never Number
```

### Rental Flow (Reader)
```
1. Reader searches for a book → frontend calls GET /api/search → displays results
2. Reader selects a book → frontend calls GET /api/rental/book/:hash → shows details & price
3. Reader selects duration (1, 7, or 30 days) and clicks rent
4. Frontend calls token.approve(rentContractAddress, totalPrice) — reader signs
5. Frontend calls rent.rentBook(arweaveHash, durationSeconds) — reader signs
6. Rent.sol records active rental on-chain
7. Dashboard → Reader tab (/dashboard/reader, src/pages/ReaderDashboard.jsx) lists
   the wallet's rentals, current and past: GET /api/rental/renter/:address, read
   from the BookRented events the backend indexes (a new rental shows up once the
   listener catches up). Informational: opening a book re-checks access
```

### Opening a Book (Reader — after rental)
Since 2026-11-29 the BACKEND decrypts and watermarks (AlexNode KEY-BINDING.md R10).
The browser never receives a book's key `k`: before, a reader's own client could
name a key it could read and get `k`, which opens the public Arweave file for
anyone, forever (PAGE-RENDERING-PLAN.md check C3). V2 moves the backend's part
into an attested enclave.
```
1. GET /api/rental/decrypt-params/{arweaveHash}/{readerAddress}: the free access
   check, plus what the reader signs over: the sealed envelope (litEncryptedKeyId)
   and the SERVER's session key hash (sessionKeyHash). Also expiry (rental),
   reviewEndsAt (librarian review), serverTime.
2. The reader signs an EIP-4361 message (src/services/unlockMessage.js, built in
   src/services/lit.js → openSignedBook) naming their wallet, sha256(sealed key),
   the server's session key hash, localhost:5173, chain 84532, a fresh nonce and
   a 5-minute window. No gas.
3. POST /api/rental/open/{arweaveHash} { code, authMessage, authSignature }
   → the backend checks it (a message naming any key but the server's is refused;
     each signed message opens the book ONCE, so a copied request is refused)
   → Decryption Lit Action (src/services/litAction.js) refuses any session key
     not pinned in SERVER_SESSION_KEY_HASHES (the server's), recovers the
     wallet, unseals the envelope, gates on the sealed arweaveHash (rental /
     uploader who STAKED the book / librarian review, two RPC providers must
     agree), and returns k wrapped to the SERVER's key
   → the backend decrypts, watermarks every page with the signing wallet (footer
     below), and answers application/pdf, Cache-Control: no-store, X-Granted-Via
4. The Reader downloads it (progress shown), hands it to pdf.js, and shows the door
   (X-Granted-Via): "Expires in" countdown, "Your upload", or "Librarian review
   copy, closes in …"
5. The copy closes when access ends: a rental at `expiry`, a review copy at
   `reviewEndsAt` (src/utils/readerDeadline.js, `npm run test:deadline`). Counted
   with two clocks, whichever ends first: this computer's,
   and performance.now() counted from `serverTime`, so setting the computer's clock
   back does not keep a book open. A check in the browser: it keeps honest readers
   to the rental, not a modified client.
6. Re-opening (after leaving the Reader) signs again and costs one Lit call
   (~1 cent): no key is kept anywhere between opens.
7. Memory: pdfjsLib.getDocument({ data }) TRANSFERS the bytes to the pdf.js worker
   (the page's copy is detached), so unmount destroys the loading task, which frees
   the book. The PDF is NEVER saved to localStorage, IndexedDB, or disk. The Reader
   deletes the `alexandria-keys` IndexedDB database an earlier version used.
8. "← Back" goes to the dashboard tab for the door used: rental → Reader,
   uploader → Archivist, librarian_review → Librarian
```

### Challenge Flow (Librarian)
```
1. Librarian views pending/flagged uploads on dashboard
2. Librarian reviews content and decides to challenge (inside the 14-day window)
3. Frontend calls stake.challengeUpload(arweaveHash, reason) — librarian signs
4. Upload status changes to "challenged" on-chain
5. Review: 14 MORE days counted from the challenge. Active librarians (not the
   challenger, uploader or staker) may open the book (Lit Action review door) and
   each submit one wallet-signed vote, uphold or dismiss
   (POST /api/librarian/challenges/:hash/reviews, stored off-chain). Votes stay
   blind until 3 are in or the 14 days end; then reading and voting close
6. Recommendation: 2 of 3, or after the deadline the majority of votes cast
   (tie or no votes → dismiss). Advisory: the contract does not read it
7. Contract owner resolves on-chain from the dashboard:
   stake.resolveChallenge(hash, approved = consensus === 'dismiss', false)
   → dismissed: book Approved, stake returned, challenger loses 50% of its stake
   → upheld: archivist's stake slashed (70% challenger, 30% burned), book Rejected
8. Librarian claims rewards: stake.claimLibrarianRewards() — librarian signs
   (dashboard button is still a placeholder)
```

## Environment & Tooling

- **Runtime:** Node.js v18+ (managed via nvm)
- **Module System:** ES Modules (`"type": "module"` in package.json)
- **Framework:** React 19 + Vite 7
- **Language:** JavaScript (JSX)
- **Linting:** ESLint with React hooks/refresh plugins
- **Global Installs Blocked:** Always use `npx` for CLI tools

### Expected Dependencies
```
# Core (already installed)
react                    — UI framework
react-dom                — React DOM renderer
vite                     — Build tool and dev server

# Routing
react-router-dom         — Client-side routing

# Web3 / Blockchain
ethers                   — Smart contract interaction (read + write, user's wallet signs)
@lit-protocol/lit-node-client  — Lit Protocol SDK for key retrieval
@lit-protocol/constants        — Lit Protocol chain/network constants

# HTTP
axios                    — HTTP client for backend API calls

# PDF
pdfjs-dist               — PDF rendering in browser
(pdf-lib moved to AlexNode with the watermark, 2026-11-29)

# UI (TBD — pick one)
tailwindcss              — Utility-first CSS (or alternative)

# Dev (already installed)
eslint                   — Linting
@vitejs/plugin-react     — Vite React plugin
```

## Development Commands

```bash
# Install dependencies
npm install

# Start development server
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview

# Lint
npm run lint
```

## Project Structure (Planned)

```
Alexandria-Front-end/
├── index.html                      # HTML entry point
├── package.json
├── vite.config.js
├── .env.example                    # Template for required environment variables
│
├── public/
│   └── assets/                     # Static assets (logos, icons)
│
├── src/
│   ├── main.jsx                    # React DOM entry point
│   ├── App.jsx                     # Root component, routing setup
│   │
│   ├── config/
│   │   ├── contracts.js            # Contract addresses + ABIs
│   │   └── lit.js                  # Lit Protocol configuration
│   │
│   ├── context/
│   │   └── WalletContext.jsx       # Wallet connection state (provider, signer, address)
│   │
│   ├── hooks/
│   │   ├── useWallet.js            # Wallet connection/disconnection
│   │   ├── useContracts.js         # Smart contract instances (token, stake, library, rent, payment)
│   │   ├── useUpload.js            # Upload flow (backend API + on-chain calls)
│   │   ├── useSearch.js            # Search API calls
│   │   ├── useRental.js            # Rental flow (smart contract + Lit + decryption)
│   │   └── useLitProtocol.js       # Lit Protocol key retrieval
│   │
│   ├── pages/
│   │   ├── Home.jsx                # Landing page, search bar
│   │   ├── Search.jsx              # Search results, category filters, pagination
│   │   ├── BookDetail.jsx          # Single book view, rent button
│   │   ├── Upload.jsx              # Archivist upload form
│   │   ├── Reader.jsx              # PDF viewer (decryption + watermark + display)
│   │   ├── ReaderDashboard.jsx     # Reader's current rentals and rental history
│   │   ├── ArchivistDashboard.jsx  # Archivist's uploads, stakes, revenue
│   │   └── LibrarianDashboard.jsx  # Flagged uploads, challenge UI, rewards
│   │
│   ├── components/
│   │   ├── WalletButton.jsx        # Connect/disconnect wallet
│   │   ├── SearchBar.jsx           # Search input
│   │   ├── BookCard.jsx            # Book preview card in search results
│   │   ├── UploadForm.jsx          # PDF file input + metadata fields
│   │   ├── PDFViewer.jsx           # Watermarked PDF display
│   │   ├── RentalTimer.jsx         # Rental expiry countdown
│   │   ├── StakeStatus.jsx         # Stake status display with countdown
│   │   └── TransactionStatus.jsx   # Pending/confirmed transaction feedback
│   │
│   ├── services/
│   │   ├── api.js                  # Backend API calls (upload, quota, search, storage, decrypt-params, open)
│   │   ├── lit.js                  # openSignedBook: sign over the server's key, POST /rental/open, get the PDF
│   │   ├── litAction.js            # The decryption Lit Action (security code; its CID is what Lit permits;
│   │   │                           #   SERVER_SESSION_KEY_HASHES pins the server's key)
│   │   └── unlockMessage.js        # EIP-4361 messages the wallet signs: unlock and upload
│   │   (keyStore.js, decryption.js and utils/watermark.js were removed 2026-11-29:
│   │    the backend decrypts and watermarks; see "Opening a Book")
│   │
│   ├── utils/
│   │   ├── readerDeadline.js       # When the Reader closes a copy (two clocks; npm run test:deadline)
│   │   ├── formatters.js           # Address truncation, date formatting, token amounts
│   │   └── constants.js            # Allowed categories, rental durations, etc.
│   │
│   └── styles/
│       ├── index.css               # Global styles
│       └── ...                     # Component/page styles
```

## Environment Variables

```bash
# Backend API
VITE_API_URL=http://localhost:3001/api

# Blockchain (Base Testnet / Sepolia)
VITE_CHAIN_ID=84532
VITE_RPC_URL=https://sepolia.base.org
VITE_TOKEN_CONTRACT_ADDRESS=
VITE_LIBRARY_CONTRACT_ADDRESS=
VITE_STAKE_CONTRACT_ADDRESS=
VITE_RENT_CONTRACT_ADDRESS=
VITE_PAYMENT_CONTRACT_ADDRESS=

# Lit Protocol — nothing in the bundle. Opening a book goes through the backend
# (POST /api/rental/open), and the PKP id is a constant in src/services/litAction.js. LIT_GROUP_ID is for
# `npm run lit:register` and `npm run lit:lockdown` only; both ask for the Lit
# account key at a hidden prompt and refuse to run if LIT_API_KEY is set, so the
# key never lands in .env.
# .env is gitignored and untracked (KEY-BINDING.md F7): copy .env.example.

# Arweave
VITE_ARWEAVE_GATEWAY=https://arweave.net
```

Note: Vite requires the `VITE_` prefix for environment variables to be exposed to the client.

## Smart Contract Integration

The frontend calls smart contracts directly using ethers.js with the user's wallet (MetaMask) as the signer. The backend never writes to the blockchain.

### Contracts the Frontend Interacts With
```javascript
// token.sol — $ALEX ERC20
token.approve(stakeContractAddress, amount)     // Before staking
token.balanceOf(userAddress)                    // Display balance

// library.sol — Upload registry
library.registerUpload(arweaveHash, metadata)   // After backend returns arweaveHash
library.getUpload(arweaveHash)                  // View upload details

// stake.sol — Staking & validation
stake.stakeForUpload(arweaveHash, amount)       // Lock tokens for 14-day validation
stake.getStakeStatus(arweaveHash)               // View stake state
stake.challengeUpload(arweaveHash, reason)      // Librarian challenges
stake.claimLibrarianRewards()                   // Librarian withdraws rewards

// Rent.sol — Rental permissions
rent.setBookPrice(arweaveHash, pricePerDayWei)  // Uploader, Approved books only; changeable
rent.rentBook(arweaveHash, duration)            // Reader rents (pays price × days in $ALEX)
rent.isRentalActive(arweaveHash, userAddress)   // Check active rental

// payment.sol — Revenue (called indirectly via rentBook)
// Splits happen automatically on-chain
```

### Contract ABIs
ABIs are generated by `npx hardhat compile` in the `AlexandriaSmartContract` repo. Copy the relevant JSON ABI files into `src/config/contracts.js` after each contract deployment.

## Book Keys, the PDF, and Security

### Rules
- **No book key ever reaches the browser.** The signed message names the server's
  session key (decrypt-params `sessionKeyHash`), and the Action wraps only to a key
  pinned in `SERVER_SESSION_KEY_HASHES`. Never build a feature that names a browser
  key, adds a browser key to that list, or otherwise hands `k` to the page. That was
  the hole R10 closed.
- Do not edit `src/services/litAction.js` without the full re-registration steps
  below: any edit, even a comment, changes its CID. A new server key (AlexNode
  `scripts/server-session-key.js`) means a new entry in `SERVER_SESSION_KEY_HASHES`,
  so a new CID too. Tests run the same source with their own key pinned
  (`buildDecryptActionCode`); test 68 checks that list is the only difference.
- Register, switch and clean up in the order of `V1-CUTOVER-PLAN.md`:
  `npm run lit:register -- --register`, set the CID in AlexNode, open a book, then
  `npm run lit:lockdown -- --keep <CID> --apply` (older CIDs wrap to any key).
- The watermarked PDF exists **only in browser memory** (in the pdf.js worker)
- NEVER write the PDF to localStorage, sessionStorage, IndexedDB, or disk
- Free it on leaving the Reader (destroy the pdf.js loading task); the Reader leaves
  when the rental or review ends

### Watermarking (Every Page) — on the server
The backend stamps every page before sending it (AlexNode
`services/watermark.service.js`, moved there from `src/utils/watermark.js`; tests in
AlexNode `npm run test:watermark`). The browser never sees the book unmarked.
```
Rental:   "Licensed to: 0x1234…5678 | Rental: 2026-02-24 | Expires: 2026-03-03 | Rental tx: 0xabcd…"
Uploader: "ARCHIVIST COPY | Uploader: 0x… | Opened: 2026-02-24"
Review:   "LIBRARIAN REVIEW COPY — not for distribution | Librarian: 0x… | Opened: …"
```
- "Rental:" is the day this copy was opened. The tx hash is printed in full, so it
  can be looked up on Basescan; it is this rental's, never an earlier one, and left
  out until the backend has indexed the rental. Uploader and review copies have none.
- The footer wraps at " | " to stay on the page: one line on Letter or A4, two on a
  5.5 in book page.
- Still text added to the page: a determined reader can save the PDF
  (`pdfDoc.getData()`) and strip it. Burning it into page images is page rendering
  (PAGE-RENDERING-PLAN.md, V2).

### Why Watermarking Matters
- One symmetric key per book, now kept off every reader's device: a leak is a copy,
  and the copy names the wallet that opened it
- Social/legal consequences for leakers
- Economic disincentive (lose stake, get blacklisted)

## Wallet Integration

### MetaMask Connection
- Detect if MetaMask is installed (`window.ethereum`)
- Request account access (`eth_requestAccounts`)
- Get signer for transaction signing
- Listen for account/chain changes
- Verify user is on Base Sepolia (chain ID 84532), prompt to switch if not
- Reconnect after a reload (src/context/WalletContext.jsx): the chosen wallet's
  EIP-6963 rdns is kept in localStorage (`alexandria:wallet`, never the address);
  on load the app asks that wallet `eth_accounts`, which never prompts. `restoring`
  is true meanwhile, so pages wait instead of asking to connect. Disconnect forgets
  the wallet and best-effort `wallet_revokePermissions`; the wallet dropping the
  account itself (locked) keeps it remembered

### Wallet Address in Upload Requests
The frontend includes the connected wallet address in upload requests so the backend can associate the upload with the archivist in MongoDB. This is not cryptographic auth — the real proof of ownership happens on-chain when the archivist stakes with their wallet.
```javascript
// Include wallet address in the upload form data
formData.append('walletAddress', address);
```

## Relationship to Other Repos

- **AlexNode (Backend):** Frontend calls the backend REST API for uploads (`POST /api/upload`) and search (`GET /api/search`). Backend returns `{ arweaveHash, litEncryptedKeyId }` after processing uploads. Frontend does NOT call the backend for rentals or payments.
- **AlexandriaSmartContract:** Frontend needs contract ABIs and deployed addresses. ABIs come from `npx hardhat compile` in that repo. Frontend calls contracts directly with the user's wallet for all on-chain transactions.
- **Arweave:** The frontend does not download books any more: the backend reads the ciphertext from Arweave nodes (proof-checked, cached) and sends the reader a watermarked PDF.
- **Lit Protocol:** The decryption Lit Action lives here (`src/services/litAction.js`), but requests reach Lit through the backend (`POST /api/rental/open/:arweaveHash`), which holds the only key that can run it and rate-limits it. The Action checks the chain itself and answers with the key wrapped to the server's session key, the only key it pins; the server decrypts and watermarks. ⚠️ So the server sees each book's key while opening it: the V1 trade-off (AlexNode KEY-BINDING.md R10), moved into an attested enclave in V2. Every edit to the Action changes its CID: run `npm run test:lit-action`, re-pass the checklist in `AlexNode/KEY-BINDING.md`, `npm run lit:register`, then set `LIT_DECRYPT_ACTION_CID` in the backend.

## V2: No Single Party Can Take a Book Down

Alexandria is meant to be a library nobody can censor. The V1 contracts still let a
few keys stop a book being rented or read. Delisting is the plainest case: one owner
call, permanent, no reason given, no appeal. **V2 removes delisting.** The only way a
book is refused stays the public one: a librarian's staked challenge inside the
14-day window, reviewed by librarians and resolved on-chain (Challenge Flow above).

**Until V2, build no UI for any lever below:** no Delist button, takedown page or
admin blacklist screen. The deployed contracts can still pull them, so keep showing
their effects correctly (a delisted book reads "can no longer be rented" in
BookDetail.jsx and on the Archivist dashboard).

### Levers in the V1 contracts (checked 2026-11-21)
| Lever | Who can pull it | Effect |
|---|---|---|
| `Rent.delistBook(hash)` (Rent.sol:104) | Rent owner | No new rentals, ever. No reason stored, no undo. AlexNode search hides it (search.controller.js:100); paid rentals run out |
| `library.updateUploadStatus(hash, status)` (library.sol:100) | Library owner **and every authorized caller, which includes the backend wallet** (deployment.md:173) | Any book to any status at any time, e.g. Approved → Rejected, which stops new rentals. Stronger than delisting, and held by a server hot key |
| `Rent.blacklistAddress(renter)` (Rent.sol:95) | Rent owner | The wallet loses even rentals it already paid for: `isRentalActive` checks the blacklist (Rent.sol:58). Meant for leakers |
| `library.blacklistUploader(addr)` (library.sol:57) | Library owner or authorized caller (backend wallet) | The wallet can never register an upload again |
| `Rent.pause()` | Rent owner | `isRentalActive` is `whenNotPaused`, so it reverts and the Lit Action refuses every renter (litAction.js:141): nobody reads while paused |
| AlexNode | Whoever runs the server | Search can leave a book out; the open route holds the only key that runs the decryption Action, so it can refuse any open. Since 2026-11-29 it also decrypts every book it opens, so it can read any book (KEY-BINDING.md R10) |

### V2 changes
1. Remove `delistBook`, the `delisted` mapping and `BookDelisted`. Then drop the
   `delisted` column and search filter in AlexNode, and the delisted copy here.
2. Only the stake contract may call `updateUploadStatus`: not the owner, not the
   backend. Give the backend a role that can only `registerUpload`.
3. Reading must not depend on pause: an emergency pause may stop new rentals, never
   rentals already paid for (`isRentalActive` without `whenNotPaused`).
4. Decide whether `blacklistAddress` and `blacklistUploader` stay at all. If they do:
   who may use them (multisig or DAO), evidence on record, an appeal, and whether a
   blacklisted renter keeps what they already paid for.
5. Admin keys to a multisig or DAO (already planned: AlexandriaContract/CLAUDE.md, "Access").
6. Off-chain: the AlexNode search index and open route are single points of
   control. Plan how readers find and unlock a book if that server refuses or disappears.

Open question for the design: with no takedown in the protocol, a book found to be
illegal after its 14-day window stays rentable. If moderation is ever needed, keep it
in an interface (one frontend choosing not to list a book) while the contracts keep
renting and serving it, so any other frontend still can.
