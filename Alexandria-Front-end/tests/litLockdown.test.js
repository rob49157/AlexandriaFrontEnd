// npm run lit:lockdown, against a fake Lit account (scripts/litLockdown.js).
// It must remove exactly the dangerous entries, never add anything, never touch
// our PKP or the kept Action, and change nothing at all when in doubt.
//
//   npm run test:lit-lockdown

import assert from 'node:assert/strict'
import { keccak256, toUtf8Bytes } from 'ethers'
import { runLockdown, planLockdown, hashCid, idHex, RETIRED_DECRYPT_CIDS } from '../scripts/litLockdown.js'
import { LIT_PKP_ID } from '../src/services/litAction.js'

let passed = 0
async function test(name, fn) {
  await fn()
  passed++
  console.log(`  ok  ${name}`)
}

const NEW_CID = 'QmYZXYGmb9zmG8BRGfrqv4JwfY5j6EzFek35N1Z1kpbWdr'
const ENCRYPT_CID = 'QmEncryptActionV3xxxxxxxxxxxxxxxxxxxxxxxxxxxx'
const STRAY_CID = 'QmStrayTestActionxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
const ZERO = '0x' + '0'.repeat(40)
// Lit lists ids as strings; use decimal here, so the hex normalisation is exercised.
const dec = (hex) => BigInt(hex).toString(10)
const action = (cid, name) => ({ id: dec(hashCid(cid)), name, description: '' })
const ANY = { id: dec('0x' + 'ab'.repeat(32)), name: 'Any', description: 'Any action received.' }
const READER_SECRET = 'reader-usage-key-secret'
const ENCRYPT_SECRET = 'encrypt-usage-key-secret'

function liveLikeAccount() {
  return {
    groups: [
      {
        id: '1', name: 'Alexandria encrypt', description: '',
        actions: [ANY, action(ENCRYPT_CID, 'alexandria-encrypt-v3')],
        wallets: [{ id: '1', name: 'pkp', description: '', wallet_address: LIT_PKP_ID }, { id: '2', name: '', description: '', wallet_address: ZERO }],
      },
      {
        id: '2', name: 'Alexandria decrypt', description: '',
        actions: [
          action('QmbyEYPoVPekP7CwYUo28gGJocbDi1YwHLep55beuUqjwi', 'alexandria-decrypt'),
          action('QmWDjCWdssuZkzTWz1rTTNzW8PmV6EdXoZFS8MVpwRnHRE', 'alexandria-decrypt'),
          action(NEW_CID, 'alexandria-decrypt'),
        ],
        wallets: [{ id: '1', name: 'pkp', description: '', wallet_address: LIT_PKP_ID }],
      },
    ],
    keys: [
      {
        name: 'alex-encrypt', description: 'seals keys', api_key_hash: keccak256(toUtf8Bytes(ENCRYPT_SECRET)),
        can_create_groups: false, can_delete_groups: false, can_create_pkps: false,
        can_manage_ipfs_ids_in_groups: [], can_add_pkp_to_groups: [], can_remove_pkp_from_groups: [0],
        can_execute_in_groups: [0],
      },
      {
        name: 'alex-reader', description: 'opens books', api_key_hash: keccak256(toUtf8Bytes(READER_SECRET)),
        can_create_groups: false, can_delete_groups: false, can_create_pkps: false,
        can_manage_ipfs_ids_in_groups: [], can_add_pkp_to_groups: [], can_remove_pkp_from_groups: [],
        can_execute_in_groups: [2],
      },
    ],
  }
}

/** A fake Lit API over an account, recording every write and applying the removals. */
function fakeLit(account) {
  const posts = []
  const groupOf = (id) => account.groups.find((g) => BigInt(g.id) === BigInt(id))
  const get = async (path) => {
    const url = new URL('http://x' + path)
    if (url.pathname === '/list_groups') return account.groups.map(({ id, name, description }) => ({ id, name, description }))
    if (url.pathname === '/list_api_keys') return account.keys
    if (url.pathname === '/list_actions') return groupOf(url.searchParams.get('group_id')).actions
    if (url.pathname === '/list_wallets_in_group') return groupOf(url.searchParams.get('group_id')).wallets
    throw new Error(`unexpected GET ${path}`)
  }
  const post = async (path, body) => {
    posts.push({ path, body })
    if (path === '/remove_action_from_group') {
      const g = groupOf(body.group_id)
      g.actions = g.actions.filter((a) => idHex(a.id) !== body.hashed_cid)
    } else if (path === '/remove_pkp_from_group') {
      const g = groupOf(body.group_id)
      g.wallets = g.wallets.filter((w) => w.wallet_address.toLowerCase() !== body.pkp_id.toLowerCase())
    } else if (path === '/update_usage_api_key') {
      const k = account.keys.find((x) => x.name === body.name)
      k.can_execute_in_groups = body.execute_in_groups
      k.can_remove_pkp_from_groups = body.remove_pkp_from_groups
    } else {
      throw new Error(`unexpected POST ${path}`)
    }
    return { success: true }
  }
  return { get, post, posts }
}

async function run({ account = liveLikeAccount(), args = [], env = { LIT_GROUP_ID: '2' }, secrets = [] } = {}) {
  const lit = fakeLit(account)
  const lines = []
  const asked = [...secrets]
  const code = await runLockdown({
    args, env, pkpId: LIT_PKP_ID, get: lit.get, post: lit.post,
    promptSecret: async () => asked.shift(), log: (l) => lines.push(l),
  })
  return { code, posts: lit.posts, account, out: lines.join('\n') }
}

await test('a dry run plans removing "Any", the 0x000 wallet and the retired Actions, and changes nothing', async () => {
  const { code, posts, out } = await run()
  assert.equal(code, 0)
  assert.equal(posts.length, 0)
  assert.match(out, /group 1 "Alexandria encrypt": the action "Any"/)
  assert.match(out, /group 1 "Alexandria encrypt": the 0x000… wallet/)
  for (const cid of ['QmbyEYPoVPekP7CwYUo28gGJocbDi1YwHLep55beuUqjwi', 'QmWDjCWdssuZkzTWz1rTTNzW8PmV6EdXoZFS8MVpwRnHRE']) {
    assert.match(out, new RegExp(`retired decryption Action ${cid}`))
  }
  assert.match(out, /usage key "alex-encrypt" can remove PKPs from EVERY group; execute in EVERY group/)
  assert.doesNotMatch(out, /alex-reader" can/)
  assert.match(out, /Dry run/)
})

await test('--keep --apply leaves the decrypt group with only the current Action, and the encrypt group with its own', async () => {
  const account = liveLikeAccount()
  account.groups[1].actions.push(action(STRAY_CID, 'leftover test'))
  const { code, posts } = await run({ account, args: ['--keep', NEW_CID, '--apply'] })
  assert.equal(code, 0)
  assert.ok(posts.every((p) => p.path.startsWith('/remove_')), 'only removals')
  assert.deepEqual(account.groups[1].actions.map((a) => idHex(a.id)), [hashCid(NEW_CID)])
  assert.deepEqual(account.groups[0].actions.map((a) => idHex(a.id)), [hashCid(ENCRYPT_CID)])
  assert.deepEqual(account.groups[0].wallets.map((w) => w.wallet_address), [LIT_PKP_ID])
  assert.deepEqual(account.groups[1].wallets.map((w) => w.wallet_address), [LIT_PKP_ID])
  // Ids go to Lit as the 0x-hex form remove_action_from_group asks for.
  assert.ok(posts.filter((p) => p.path === '/remove_action_from_group').every((p) => /^0x[0-9a-f]{64}$/.test(p.body.hashed_cid)))
})

await test('a --keep CID the decrypt group does not permit: refused, nothing changed', async () => {
  const account = liveLikeAccount()
  account.groups[1].actions = account.groups[1].actions.filter((a) => idHex(a.id) !== hashCid(NEW_CID))
  const { code, posts, out } = await run({ account, args: ['--keep', NEW_CID, '--apply'] })
  assert.equal(code, 1)
  assert.equal(posts.length, 0)
  assert.match(out, /does not permit --keep .*Register it first/)
})

await test('--keep naming a retired Action is refused', async () => {
  const { code, posts } = await run({ args: ['--keep', RETIRED_DECRYPT_CIDS[2], '--apply'] })
  assert.equal(code, 1)
  assert.equal(posts.length, 0)
})

await test('a group that would be left with no action (only "Any" today) is refused: uploads would stop', async () => {
  const account = liveLikeAccount()
  account.groups[0].actions = [ANY]
  const { code, posts, out } = await run({ account, args: ['--keep', NEW_CID, '--apply'] })
  assert.equal(code, 1)
  assert.equal(posts.length, 0)
  assert.match(out, /group 1 "Alexandria encrypt" would be left with no action/)
})

await test('--fix-key limits a key only when its own secret is typed, to one execute group', async () => {
  const wrong = await run({ args: ['--keep', NEW_CID, '--apply', '--fix-key', 'alex-encrypt=1'], secrets: ['not-the-key'] })
  assert.equal(wrong.code, 0)
  assert.ok(!wrong.posts.some((p) => p.path === '/update_usage_api_key'), 'a wrong secret changes nothing')
  assert.match(wrong.out, /that is not the key "alex-encrypt"; skipped/)

  const right = await run({ args: ['--keep', NEW_CID, '--apply', '--fix-key', 'alex-encrypt=1'], secrets: [ENCRYPT_SECRET] })
  const update = right.posts.find((p) => p.path === '/update_usage_api_key')
  assert.deepEqual(update.body, {
    usage_api_key: ENCRYPT_SECRET, name: 'alex-encrypt', description: 'seals keys',
    can_create_groups: false, can_delete_groups: false, can_create_pkps: false,
    manage_ipfs_ids_in_groups: [], add_pkp_to_groups: [], remove_pkp_from_groups: [], execute_in_groups: [1],
  })
  assert.ok(!right.out.includes(ENCRYPT_SECRET), 'the secret is never printed')
})

await test('never plans to remove our PKP or the kept Action, whatever the account holds', () => {
  const account = liveLikeAccount()
  account.groups[1].actions.push(ANY)
  const { ops } = planLockdown(account, { decryptGroupId: 2, keepCid: NEW_CID, pkpId: LIT_PKP_ID })
  assert.ok(!ops.some((o) => o.body.pkp_id && o.body.pkp_id.toLowerCase() === LIT_PKP_ID.toLowerCase()))
  assert.ok(!ops.some((o) => o.body.hashed_cid === hashCid(NEW_CID)))
  assert.ok(ops.some((o) => o.body.group_id === 2 && o.body.hashed_cid === idHex(ANY.id)), '"Any" goes from the decrypt group too')
})

await test('a full page of 100 entries stops the run: never plan from a partial listing', async () => {
  const account = liveLikeAccount()
  account.groups[1].actions = Array.from({ length: 100 }, (_, i) => action(`Qm${String(i).padStart(44, 'x')}`, 'x'))
  await assert.rejects(run({ account, args: ['--keep', NEW_CID, '--apply'] }), /100\+ entries/)
})

await test('without LIT_GROUP_ID it stops before reading anything', async () => {
  const { code, posts } = await run({ env: {} })
  assert.equal(code, 1)
  assert.equal(posts.length, 0)
})

console.log(`\n${passed} passed`)
