// Lock the Lit account down (KEY-BINDING.md step D, R10). See scripts/litLockdown.js
// for exactly what it removes and why.
//
//   npm run lit:lockdown                                   show the account and the changes, change nothing
//   npm run lit:lockdown -- --keep <CID>                   also plan: the decrypt group keeps only <CID>
//   npm run lit:lockdown -- --keep <CID> --apply           make the changes
//   npm run lit:lockdown -- --fix-key "alex-reader=2" ...  also limit a usage key (asks for that key)
//
// Order (V1-CUTOVER-PLAN.md): register the current Action first, switch
// LIT_DECRYPT_ACTION_CID, open a book, THEN run this with --keep and --apply.
//
// The account key is typed at a hidden prompt and held only in memory, as in
// lit-register-decrypt-action.js. Every read here is free; --apply makes metered
// writes (one per change).

import { LIT_PKP_ID } from '../src/services/litAction.js';
import { runLockdown } from './litLockdown.js';

const LIT_API_URL =
  process.env.LIT_API_URL || process.env.VITE_LIT_API_URL || 'https://api.chipotle.litprotocol.com/core/v1';

let apiKey = '';
const secrets = [];
const redact = (text) => secrets.reduce((t, s) => (s ? t.split(s).join('<REDACTED>') : t), String(text));

function promptHidden(question) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      console.error('No interactive terminal: run this in your own terminal so the key can be typed.');
      process.exit(1);
    }
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          resolve(value.trim());
          return;
        }
        if (c === '\u0003') process.exit(130);
        if (c === '\u007f' || c === '\b') value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on('data', onData);
  });
}

async function call(method, path, body) {
  const res = await fetch(LIT_API_URL + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${redact(text).slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function main() {
  if (process.env.LIT_API_KEY) {
    console.error('LIT_API_KEY is set, probably in .env. Remove it: this script asks for the key at a');
    console.error('hidden prompt, so a key that can manage Lit groups is never written to a file.');
    process.exit(1);
  }
  apiKey = await promptHidden('Lit account key (hidden): ');
  if (!apiKey) {
    console.error('No key entered.');
    process.exit(1);
  }
  secrets.push(apiKey);
  if ((await call('GET', '/account_exists')) !== true) {
    console.error('Lit does not recognise that key. Nothing was changed.');
    process.exit(1);
  }

  const code = await runLockdown({
    args: process.argv.slice(2),
    env: process.env,
    pkpId: LIT_PKP_ID,
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body),
    promptSecret: async (question) => {
      const secret = await promptHidden(question);
      secrets.push(secret);
      return secret;
    },
    log: (line) => console.log(redact(line)),
  });
  process.exit(code);
}

main().catch((err) => {
  console.error('FAILED:', redact(err.message));
  process.exit(1);
});
