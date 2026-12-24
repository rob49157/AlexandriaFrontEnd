// Open a book through the decryption Lit Action, with the reader's signature.
//
// The reader proves who they are by signing an EIP-4361 message
// (unlockMessage.js). The message names the SERVER's session key (decrypt-params
// sessionKeyHash), so the Action, after checking the chain inside its TEE,
// releases the book key to the server and never to this browser. The server
// decrypts the book, watermarks every page with this wallet, and answers with
// the PDF (POST /api/rental/open/:arweaveHash, AlexNode KEY-BINDING.md R10).
//
// Why not to this browser any more: a reader's own client could name a key it
// can read, and the Action cannot tell (PAGE-RENDERING-PLAN.md check C3). One
// extracted key opens the public Arweave file for anyone, forever.
//
// A signed message opens the book once: the server refuses a copy of it, so a
// captured request cannot download this reader's copy again.
//
// No Lit credentials live in this bundle: the server holds the only key that can
// run the Action (KEY-BINDING.md, R4).

import { getAddress } from 'ethers';

import { LIT_DECRYPT_ACTION_CODE } from './litAction';
import { buildUnlockMessage, randomNonce, sha256Hex, toIsoSeconds, UNLOCK_WINDOW_SECONDS } from './unlockMessage';
import { openBook } from './api';
import { isUserRejection } from '../utils/walletErrors';

const GRANTS = new Set(['rental', 'uploader', 'librarian_review']);

// The Action's and the server's error codes, in words a reader can act on.
const ERROR_TEXT = {
  access_denied:
    'Access denied: Base Sepolia shows no active rental, archivist ownership, ' +
    'or open librarian review window for this wallet.',
  no_active_rental: 'No active rental for this wallet. Rent the book first.',
  rent_contract_paused: 'Rentals are paused on-chain right now, so access cannot be checked. Try again later.',
  auth_expired: 'The signature expired before it was checked. Open the book again.',
  auth_not_yet_valid: "Your computer's clock is ahead of the chain. Correct the clock and try again.",
  auth_domain: 'This site is not allowed to unlock books. Open Alexandria from its official address.',
  auth_wallet_mismatch: 'The signature does not match the connected wallet. Reconnect and try again.',
  auth_session_key: 'The server changed its key while you were signing. Open the book again.',
  auth_stale: 'The server restarted while you were signing. Open the book again.',
  session_key_not_allowed: "The server's key is not the one the decryption Action trusts. The operator must register the current Action.",
  bad_signature: 'The wallet signature could not be verified. Smart-contract wallets are not supported yet.',
  nonce_used: 'That signature was already used. Open the book again to sign a new one.',
  clock_unavailable: 'The chain could not be reached to check the time. Try again in a minute.',
  rpc_disagree: 'The two Base Sepolia providers gave different answers, so access was refused. Try again shortly.',
  rate_limited: 'Too many attempts to open books. Wait a few minutes and try again.',
  server_busy: 'Too many books are being opened right now. Try again in a moment.',
  not_registered: 'This book is not registered on-chain yet. It can be opened once storage and registration finish.',
  not_stored: 'This book is not stored on Arweave, so it cannot be opened.',
  stake_required: 'Stake this book to open it. Archivists can read their own uploads once they have staked them.',
  arweave_unavailable: 'The book could not be read from Arweave right now. Try again shortly.',
  decrypt_failed: 'The book could not be decrypted. Please report this book.',
  watermark_failed: 'This book could not be prepared for reading. Please report this book.',
  unlock_budget_low: 'Opening books is paused while the service tops up its credit. Try again later.',
  unlock_not_configured: 'Opening books is not set up on this server yet.',
  action_not_permitted: 'This app version is out of date with the server. Reload the page.',
};

function readableError(code, fallback) {
  return ERROR_TEXT[code] || (code ? `Could not open the book: ${code}` : fallback || 'Could not open the book.');
}

/**
 * Sign for one book and receive this reader's watermarked copy.
 *
 * @param {object} p
 * @param {string} p.arweaveHash     the book
 * @param {string} p.sealedKey       litEncryptedKeyId from decrypt-params
 * @param {string} p.sessionKeyHash  the server's session key hash, from decrypt-params
 * @param {import('ethers').Signer} p.signer   the connected wallet
 * @param {string} p.address         the connected wallet's address
 * @param {(stage: 'signing'|'opening'|'downloading') => void} [p.onStage]  progress for the UI
 * @param {(fraction: number) => void} [p.onProgress]  download progress, 0 to 1
 * @returns {Promise<{ pdfBytes: Uint8Array, grantedVia: 'rental'|'uploader'|'librarian_review' }>}
 *   grantedVia — the door the Action opened, which decided the watermark the
 *                server stamped (a review copy says so on every page)
 */
export async function openSignedBook({ arweaveHash, sealedKey, sessionKeyHash, signer, address, onStage = () => {}, onProgress }) {
  if (!sealedKey) throw new Error('Missing sealed key.');
  if (typeof sessionKeyHash !== 'string' || !/^[0-9a-f]{64}$/.test(sessionKeyHash)) {
    throw new Error('The server did not say which key to sign for. Reload the page.');
  }
  if (!signer || !address) throw new Error('Connect your wallet to open this book.');

  // 1. The message: this wallet, this book, the server's key, the next few
  //    minutes, and a fresh nonce: the server accepts each message once.
  const issued = Math.floor(Date.now() / 1000);
  const authMessage = buildUnlockMessage({
    domain: window.location.host,
    uri: window.location.origin,
    address: getAddress(address),
    nonce: randomNonce(),
    issuedAt: toIsoSeconds(issued),
    expirationTime: toIsoSeconds(issued + UNLOCK_WINDOW_SECONDS),
    sealedKeyHash: await sha256Hex(new TextEncoder().encode(sealedKey)),
    sessionKeyHash,
  });

  // 2. The reader signs it.
  onStage('signing');
  let authSignature;
  try {
    authSignature = await signer.signMessage(authMessage);
  } catch (err) {
    if (isUserRejection(err)) throw new Error('You declined the signature, so the book stays locked.');
    throw new Error(`Your wallet could not sign: ${err?.shortMessage || err?.message || 'unknown error'}`);
  }

  // 3. The server has Lit check the chain, then decrypts and watermarks the book.
  onStage('opening');
  let result;
  let downloading = false;
  try {
    result = await openBook(
      arweaveHash,
      { code: LIT_DECRYPT_ACTION_CODE, authMessage, authSignature },
      {
        onProgress: (fraction) => {
          if (!downloading) {
            downloading = true;
            onStage('downloading');
          }
          onProgress?.(fraction);
        },
      }
    );
  } catch (err) {
    throw new Error(readableError(err?.data?.error, err?.message));
  }

  if (!result?.pdfBytes?.length || !GRANTS.has(result.grantedVia)) {
    throw new Error('The server returned an incomplete answer.');
  }
  return { pdfBytes: result.pdfBytes, grantedVia: result.grantedVia };
}
