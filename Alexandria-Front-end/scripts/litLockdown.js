// Lock the Lit account down to what Alexandria needs (KEY-BINDING.md step D, R10).
// The logic, kept apart from the terminal so it can be tested against a fake
// account (tests/litLockdown.test.js). The command is scripts/lit-lockdown.js.
//
// What it removes, in every group:
//   • the action "Any": with it, every CID may use our PKP, so code that skips
//     every check can call Decrypt (F3), or export the PKP itself (R9)
//   • the 0x000… wallet
//   • retired decryption Actions that wrap a book key to ANY key a signed message
//     names (they predate the pinned server key, R10)
// In the decrypt group, with --keep <CID>: every action but that one.
//
// What it only reports: usage keys with more rights than one execute group.
// Changing a key's rights needs that key's secret (Lit's update_usage_api_key),
// so it is done only for keys named with --fix-key name=<groupId>, typed at a
// hidden prompt.
//
// It never adds anything, and never removes our PKP or the kept CID.

import { keccak256, toUtf8Bytes } from 'ethers';

const ZERO_WALLET = /^0x0{40}$/i;

// Decryption Actions that released a book key to whatever session key the
// message named: a reader's own client could take the key (check C3). Removed
// wherever found. (QmQ7zq… was never registered on this account.)
export const RETIRED_DECRYPT_CIDS = [
  'QmQovTCV2yj4zYmXZsApfhp1pw4yZ4p4HbFRJ3xsEBKSBy',
  'QmbyEYPoVPekP7CwYUo28gGJocbDi1YwHLep55beuUqjwi',
  'QmWDjCWdssuZkzTWz1rTTNzW8PmV6EdXoZFS8MVpwRnHRE',
];

export const hashCid = (cid) => keccak256(toUtf8Bytes(cid)).toLowerCase();

/** Lit lists ids as decimal or hex strings; compare them as 32-byte hex. */
export function idHex(id) {
  try {
    return '0x' + BigInt(id).toString(16).padStart(64, '0');
  } catch {
    return String(id).toLowerCase();
  }
}

const isAny = (action) =>
  String(action.name || '').trim().toLowerCase() === 'any' || /^any action/i.test(String(action.description || ''));

/**
 * @param {{ groups: { id: string, name: string, actions: object[], wallets: object[] }[], keys: object[] }} state
 * @param {{ decryptGroupId: number, keepCid?: string|null, pkpId: string, fixKeys?: Record<string, number> }} o
 * @returns {{ ops: { endpoint: string, body: object, why: string, needsSecretFor?: string }[],
 *   warnings: string[], refusals: string[] }}
 */
export function planLockdown(state, { decryptGroupId, keepCid = null, pkpId, fixKeys = {} }) {
  const ops = [];
  const warnings = [];
  const refusals = [];
  const retired = new Map(RETIRED_DECRYPT_CIDS.map((cid) => [hashCid(cid), cid]));
  const keepHash = keepCid ? hashCid(keepCid) : null;
  if (keepCid && retired.has(keepHash)) {
    refusals.push(`--keep ${keepCid} is a retired decryption Action that wraps to any key. Keep the current one.`);
  }

  const decryptGroup = state.groups.find((g) => BigInt(g.id) === BigInt(decryptGroupId));
  if (!decryptGroup) refusals.push(`The account has no group ${decryptGroupId} (LIT_GROUP_ID): a different account?`);

  for (const group of state.groups) {
    const groupId = Number(BigInt(group.id));
    const label = `group ${groupId} "${group.name}"`;
    const isDecrypt = decryptGroup && group === decryptGroup;
    const removing = new Set();
    const remove = (action, why) => {
      const hashed = idHex(action.id);
      if (removing.has(hashed)) return;
      removing.add(hashed);
      ops.push({ endpoint: '/remove_action_from_group', body: { group_id: groupId, hashed_cid: hashed }, why: `${label}: ${why}` });
    };

    for (const action of group.actions) {
      const hashed = idHex(action.id);
      if (isAny(action)) remove(action, 'the action "Any" lets every CID use our PKP (F3, R9)');
      else if (retired.has(hashed)) remove(action, `retired decryption Action ${retired.get(hashed)} wraps a book key to any key (R10)`);
    }

    if (isDecrypt && keepHash) {
      if (!group.actions.some((a) => idHex(a.id) === keepHash)) {
        refusals.push(`${label} does not permit --keep ${keepCid}. Register it first (npm run lit:register -- --register).`);
      } else {
        for (const action of group.actions) {
          if (idHex(action.id) !== keepHash) remove(action, `only ${keepCid} may run in the decrypt group`);
        }
      }
    } else if (isDecrypt) {
      const others = group.actions.filter((a) => !isAny(a) && !retired.has(idHex(a.id)));
      if (others.length > 1) {
        warnings.push(`${label} permits ${others.length} actions. Pass --keep <CID> to remove all but the current one.`);
      }
    }

    // A group left with no action at all breaks whatever runs in it (for the
    // encrypt group: every upload). Refuse, and say what to add first.
    if (group.actions.length > 0 && group.actions.every((a) => removing.has(idHex(a.id)))) {
      refusals.push(`${label} would be left with no action. Add the Action it needs before removing the rest.`);
    }

    for (const wallet of group.wallets) {
      const address = String(wallet.wallet_address || wallet.id || '');
      if (ZERO_WALLET.test(address)) {
        ops.push({ endpoint: '/remove_pkp_from_group', body: { group_id: groupId, pkp_id: address }, why: `${label}: the 0x000… wallet` });
      }
    }
    if (!group.wallets.some((w) => String(w.wallet_address || '').toLowerCase() === pkpId.toLowerCase())) {
      warnings.push(`${label} does not hold our PKP ${pkpId}.`);
    }
  }

  // Usage keys: one execute group each, nothing else. Report; fix only on request.
  for (const key of state.keys) {
    const rights = [];
    if (key.can_create_groups) rights.push('create groups');
    if (key.can_delete_groups) rights.push('delete groups');
    if (key.can_create_pkps) rights.push('create PKPs');
    for (const [field, what] of [
      ['can_manage_ipfs_ids_in_groups', 'manage actions in'],
      ['can_add_pkp_to_groups', 'add PKPs to'],
      ['can_remove_pkp_from_groups', 'remove PKPs from'],
    ]) {
      const groups = (key[field] || []).map(Number);
      if (groups.length) rights.push(`${what} ${groups.includes(0) ? 'EVERY group' : `groups ${groups.join(', ')}`}`);
    }
    const execute = (key.can_execute_in_groups || []).map(Number);
    if (execute.includes(0)) rights.push('execute in EVERY group');
    else if (execute.length > 1) rights.push(`execute in groups ${execute.join(', ')}`);

    const fix = fixKeys[key.name];
    if (fix !== undefined) {
      if (!state.groups.some((g) => BigInt(g.id) === BigInt(fix))) {
        refusals.push(`--fix-key ${key.name}=${fix}: the account has no group ${fix}.`);
        continue;
      }
      ops.push({
        endpoint: '/update_usage_api_key',
        body: {
          name: key.name,
          description: key.description || '',
          can_create_groups: false,
          can_delete_groups: false,
          can_create_pkps: false,
          manage_ipfs_ids_in_groups: [],
          add_pkp_to_groups: [],
          remove_pkp_from_groups: [],
          execute_in_groups: [Number(fix)],
        },
        why: `usage key "${key.name}": execute in group ${fix} only, nothing else`,
        needsSecretFor: key.name,
        apiKeyHash: String(key.api_key_hash || '').toLowerCase(),
      });
    } else if (rights.length) {
      warnings.push(`usage key "${key.name}" can ${rights.join('; ')}. Limit it with --fix-key "${key.name}=<group>".`);
    }
  }
  for (const name of Object.keys(fixKeys)) {
    if (!state.keys.some((k) => k.name === name)) refusals.push(`--fix-key ${name}: no usage key by that name.`);
  }

  return { ops, warnings, refusals };
}

const PAGE = 'page_number=0&page_size=100';

/** Read everything the plan needs, with free GETs. */
export async function readAccount(get) {
  const groups = await get(`/list_groups?${PAGE}`);
  const keys = await get(`/list_api_keys?${PAGE}`);
  if (!Array.isArray(groups) || !Array.isArray(keys)) throw new Error('could not list the groups or usage keys');
  const out = [];
  for (const g of groups) {
    const id = String(BigInt(g.id));
    const actions = await get(`/list_actions?group_id=${id}&${PAGE}`);
    const wallets = await get(`/list_wallets_in_group?group_id=${id}&${PAGE}`);
    if (!Array.isArray(actions) || !Array.isArray(wallets)) throw new Error(`could not list group ${id}`);
    // A full page may hide more: never plan from a partial picture.
    if (actions.length >= 100 || wallets.length >= 100) throw new Error(`group ${id} lists 100+ entries; check it by hand`);
    out.push({ ...g, actions, wallets });
  }
  if (groups.length >= 100 || keys.length >= 100) throw new Error('100+ groups or keys; check the account by hand');
  return { groups: out, keys };
}

export function describeAccount(state, log) {
  for (const g of state.groups) {
    log(`  group ${BigInt(g.id)} "${g.name}"`);
    for (const a of g.actions) log(`    action  ${idHex(a.id).slice(0, 12)}…  ${a.name}${a.description ? ` — ${a.description}` : ''}`);
    for (const w of g.wallets) log(`    wallet  ${w.wallet_address}${w.name ? `  ${w.name}` : ''}`);
  }
  for (const k of state.keys) {
    log(`  usage key "${k.name}": execute in [${(k.can_execute_in_groups || []).join(', ')}]`);
  }
}

/**
 * The whole run, with the terminal and the network passed in.
 * @param {{ args: string[], env: object, pkpId: string, get: (path: string) => Promise<any>,
 *   post: (path: string, body: object) => Promise<any>,
 *   promptSecret: (question: string) => Promise<string>, log: (s: string) => void }} io
 * @returns {Promise<number>} exit code
 */
export async function runLockdown({ args, env, pkpId, get, post, promptSecret, log }) {
  const decryptGroupId = Number(env.LIT_GROUP_ID);
  if (!Number.isInteger(decryptGroupId) || decryptGroupId < 1) {
    log('LIT_GROUP_ID is not set: set it to the "Alexandria decrypt" group id (as for lit:register).');
    return 1;
  }
  const keepAt = args.indexOf('--keep');
  const keepCid = keepAt !== -1 ? args[keepAt + 1] : null;
  if (keepAt !== -1 && !/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(keepCid || '')) {
    log('--keep needs the CID of the current decryption Action (npm run lit:register prints it).');
    return 1;
  }
  const fixKeys = {};
  args.forEach((arg, i) => {
    if (arg !== '--fix-key') return;
    const [name, group] = String(args[i + 1] || '').split('=');
    fixKeys[name] = Number(group);
  });
  if (Object.entries(fixKeys).some(([name, g]) => !name || !Number.isInteger(g) || g < 1)) {
    log('--fix-key takes "name=<groupId>", for example --fix-key "alex-reader=2".');
    return 1;
  }
  const apply = args.includes('--apply');

  log('1. Reading the account (free, nothing is changed)...');
  const state = await readAccount(get);
  describeAccount(state, log);

  const { ops, warnings, refusals } = planLockdown(state, { decryptGroupId, keepCid, pkpId, fixKeys });
  log('\n2. Changes:');
  if (!ops.length) log('  none');
  for (const op of ops) log(`  ${op.endpoint}  ${op.why}`);
  for (const w of warnings) log(`  ⚠️  ${w}`);
  if (refusals.length) {
    for (const r of refusals) log(`  ✗ ${r}`);
    log('\nNothing was changed.');
    return 1;
  }
  if (!apply) {
    log('\nDry run — nothing was changed. Re-run with --apply to make these changes.');
    return 0;
  }

  log('\n3. Applying...');
  for (const op of ops) {
    let secret;
    if (op.needsSecretFor) {
      // Lit changes a usage key's rights only when given the key itself.
      secret = await promptSecret(`Usage key "${op.needsSecretFor}" (hidden): `);
      if (keccak256(toUtf8Bytes(secret)).toLowerCase() !== op.apiKeyHash) {
        log(`  ✗ that is not the key "${op.needsSecretFor}"; skipped`);
        continue;
      }
    }
    await post(op.endpoint, secret ? { usage_api_key: secret, ...op.body } : op.body);
    log(`  ✓ ${op.why}`);
  }

  log('\n4. The account now:');
  describeAccount(await readAccount(get), log);
  log('\nNext (KEY-BINDING.md step D4/E5): in AlexNode run `node tests/encryption.manual.js` to prove');
  log('uploads can still seal keys, then open a book in the app to prove reading works.');
  return 0;
}
