// Alexandria Backend API Service
// Wraps all REST API calls to the Alexandria Node.js Gateway.

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

/**
 * Helper for JSON fetch requests with standardized error parsing
 */
async function fetchJson(endpoint, options = {}) {
  const url = `${API_URL}${endpoint}`;
  const response = await fetch(url, {
    headers: {
      'Accept': 'application/json',
      ...options.headers,
    },
    ...options,
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const message = data?.message || data?.error || `Request failed with status ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

/**
 * Search the public catalogue. Approved books only, unless `inReview` also asks
 * for staked books still inside their 14-day challenge window (not rentable yet;
 * each carries `reviewEndsAt`). `inReview` and `status` are mutually exclusive.
 * @param {{ q?: string, category?: string, status?: string, inReview?: boolean, page?: number, limit?: number }} params
 */
export async function searchBooks({ q = '', category = '', status = '', inReview = false, page = 1, limit = 20 } = {}) {
  const query = new URLSearchParams();
  if (q) query.set('q', q);
  if (category) query.set('category', category);
  if (status) query.set('status', status);
  if (inReview) query.set('inReview', 'true');
  if (page) query.set('page', String(page));
  if (limit) query.set('limit', String(limit));

  return fetchJson(`/search?${query.toString()}`);
}

/**
 * Fetch public metadata for a single upload
 * @param {string} arweaveHash
 */
export async function getUpload(arweaveHash) {
  return fetchJson(`/upload/${encodeURIComponent(arweaveHash)}`);
}

/**
 * Fetch live rental status for a user wallet on a book
 * @param {string} arweaveHash
 * @param {string} address
 */
export async function getRentalStatus(arweaveHash, address) {
  return fetchJson(`/rental/status/${encodeURIComponent(arweaveHash)}/${encodeURIComponent(address)}`);
}

/**
 * Fetch book pricing, listing status, and registration state
 * @param {string} arweaveHash
 */
export async function getBookRentalInfo(arweaveHash) {
  return fetchJson(`/rental/book/${encodeURIComponent(arweaveHash)}`);
}

/**
 * Every rental this wallet made, newest first, from the BookRented events the
 * backend indexes. `active` means the rental's expiry is still ahead; opening
 * the book re-checks access, so this list never grants anything. A rental can
 * take a few seconds to appear while the backend's event listener catches up.
 * @param {string} address
 * @returns {Promise<{ address: string, activeCount: number, total: number, unresolved: number,
 *   rentals: { arweaveHash: string, book: object|null, rentedAt: string, expiry: string,
 *     durationDays: number, active: boolean, transactionHash: string }[] }>}
 */
export async function getRenterRentals(address) {
  return fetchJson(`/rental/renter/${encodeURIComponent(address)}`);
}

/**
 * What the reader needs before signing to open a book, and the free access check.
 * @param {string} arweaveHash
 * @param {string} address
 * @returns {Promise<{ grantedVia: string, expiry: string|null, rentalTxHash: string|null,
 *   reviewEndsAt: string|null, serverTime: string, litEncryptedKeyId: string, sessionKeyHash: string }>}
 *   expiry          — rental only: when it ends (Rent.sol)
 *   reviewEndsAt    — librarian review only: when the window or the challenge review closes
 *   serverTime      — the server's clock, to count down from without trusting this computer's
 *   litEncryptedKeyId — the sealed envelope; the signed message names its sha256
 *   sessionKeyHash  — the server's session key: the signed message names it, so the
 *                     Lit Action releases the book key to the server, never to this browser
 *   rentalTxHash    — the rental's BookRented transaction (the server prints it in the watermark)
 */
export async function getDecryptParams(arweaveHash, address) {
  return fetchJson(`/rental/decrypt-params/${encodeURIComponent(arweaveHash)}/${encodeURIComponent(address)}`);
}

/**
 * Open a book with a signed request. The backend checks it, the decryption Lit
 * Action checks the chain and releases the book key to the backend, and the
 * backend answers with the PDF watermarked for this reader. No key reaches this
 * browser. Each signed request works once.
 *
 * @param {string} arweaveHash
 * @param {{ code: string, authMessage: string, authSignature: string }} body
 * @param {{ onProgress?: (fraction: number) => void }} [options]
 *   onProgress — 0 once the server has the book ready, then up to 1 while it downloads
 * @returns {Promise<{ pdfBytes: Uint8Array, grantedVia: string|null }>}
 */
export async function openBook(arweaveHash, body, { onProgress } = {}) {
  const response = await fetch(`${API_URL}/rental/open/${encodeURIComponent(arweaveHash)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/pdf, application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const error = new Error(data?.message || `Could not open the book (${response.status})`);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  const grantedVia = response.headers.get('X-Granted-Via');
  const total = Number(response.headers.get('Content-Length')) || 0;
  onProgress?.(0);
  if (!response.body) return { pdfBytes: new Uint8Array(await response.arrayBuffer()), grantedVia };

  // Read it in pieces to show progress: a scanned book can be 150 MB.
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (total) onProgress?.(Math.min(received / total, 1));
  }
  const pdfBytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    pdfBytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { pdfBytes, grantedVia };
}

/**
 * Upload limits for one wallet, and the shared daily storage budget.
 * @param {string} address
 * @returns {Promise<{ canUpload: boolean, reason: string|null, message: string|null,
 *   awaitingStake: { count: number, max: number, books: { arweaveHash: string, title: string, status: string }[] },
 *   last24h: { count: number, max: number },
 *   budget: { usedAr: string, limitAr: string, percentUsed: number, exhausted: boolean } }>}
 */
export async function getUploadQuota(address) {
  return fetchJson(`/upload/quota/${encodeURIComponent(address)}`);
}

/**
 * Upload a PDF file with metadata and wallet address
 * @param {FormData} formData - contains 'file', 'title', 'author', 'category', 'description', 'walletAddress',
 *   and 'authMessage' + 'authSignature': the wallet's signature over the file (buildUploadMessage)
 */
export async function uploadPdf(formData) {
  const url = `${API_URL}/upload`;
  const response = await fetch(url, {
    method: 'POST',
    body: formData,
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const message = data?.message || data?.reason || `Upload failed with status ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

/**
 * Storage progress of one upload. POST /upload answers 202: the book is stored on
 * Arweave by a background worker (mined → 2 verified copies → 16 confirmations,
 * ~25–40 min), then registered on-chain. Poll this until `status` leaves
 * 'pending_confirmation'.
 *
 * @param {string} arweaveHash
 * @returns {Promise<{ status: string, stored: boolean, mined: boolean, confirmations: number|null,
 *   confirmationsRequired: number, copiesComplete: number, copiesRequired: number,
 *   verifiedCopies: number, error: string|null }>}
 */
export async function getStorageProgress(arweaveHash) {
  return fetchJson(`/storage/${encodeURIComponent(arweaveHash)}`);
}

/**
 * Retry on-chain registration for an upload
 * @param {string} arweaveHash
 */
export async function retryRegistration(arweaveHash) {
  return fetchJson(`/upload/${encodeURIComponent(arweaveHash)}/register`, {
    method: 'POST',
  });
}

/**
 * Check backend registrar wallet status and readiness
 */
export async function getRegistrarStatus() {
  return fetchJson('/upload/registrar/status');
}

/**
 * Fetch on-chain stake and challenge status for a book
 * @param {string} arweaveHash
 */
export async function getStakeStatus(arweaveHash) {
  return fetchJson(`/stake/status/${encodeURIComponent(arweaveHash)}`);
}

/**
 * Every upload this wallet made, newest first, each with its on-chain `stake`
 * (window end, challenge and review deadline) and `canPublish`: true once the
 * 14-day window closed with no challenge, when stake.unstake() approves the
 * book and returns the stake. `unavailable` counts uploads whose chain read failed.
 * @param {string} address
 */
export async function getArchivistUploads(address) {
  return fetchJson(`/stake/archivist/${encodeURIComponent(address)}`);
}

/**
 * Fetch the librarian review queue — books that are registered, actively staked,
 * unchallenged and still inside the 14-day challenge window.
 *
 * The backend applies the same preconditions AlexandriaStake.challengeUpload()
 * enforces, so every book returned is one the librarian can actually challenge.
 * `librarian` is used only to drop the caller's own uploads.
 *
 * @param {{ librarian?: string, limit?: number }} params
 */
export async function getReviewQueue({ librarian = '', limit = 50 } = {}) {
  const query = new URLSearchParams();
  if (librarian) query.set('librarian', librarian);
  if (limit) query.set('limit', String(limit));

  return fetchJson(`/librarian/review-queue?${query.toString()}`);
}

/**
 * Fetch challenged books awaiting three independent librarian reviews. Each
 * has 14 days of review from the challenge (`reviewEndsAt`; `review.closed`
 * once over, when the votes cast decide). Vote directions remain hidden until
 * all three reviews are submitted or the review closes — the caller's own too:
 * before the reveal `review.ownVote` is only `{ submitted: true, reviewedAt }`,
 * because `librarian` is not authenticated.
 * @param {string} librarian
 */
export async function getChallengeReviews(librarian = '') {
  const query = new URLSearchParams();
  if (librarian) query.set('librarian', librarian);
  return fetchJson(`/librarian/challenges?${query.toString()}`);
}

/**
 * Submit one wallet-signed, immutable review for a pending challenge.
 * @param {string} arweaveHash
 * @param {{ librarian: string, vote: 'uphold'|'dismiss', rationale: string, timestamp: number, signature: string }} body
 */
export async function submitChallengeReview(arweaveHash, body) {
  return fetchJson(`/librarian/challenges/${encodeURIComponent(arweaveHash)}/reviews`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
}
