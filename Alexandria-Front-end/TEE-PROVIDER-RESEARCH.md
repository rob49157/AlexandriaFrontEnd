# TEE Provider Research — Marlin Oyster and Akash

> **The question:** where can the transcryptor or renderer from `PAGE-RENDERING-PLAN.md` run, so that a book's key `k` lives only inside hardware that we, the host and the reader cannot read, and so that our Lit Action can **prove** it before releasing `k`?

Researched 2026-10-27. Every claim cites a source listed at the end. "Live" means read that day from a public API or chain. Nothing was deployed and nothing was paid.

---

## 1. Verdict

| | Marlin Oyster | Akash |
|---|---|---|
| Can it run our code where the host can't read `k`? | **Yes**, on AWS Nitro Enclaves [M3][M7] | Not proven: see "Proves *which* code runs?" |
| Proves *which* code runs? | **Yes.** The attestation's PCRs identify the enclave image, and the image id covers the base image, our docker-compose file and init parameters [M13][M23] | **No evidence it does.** Neither the docs nor the provider code show our image, or a policy restricting the host, in the measurement [A1][A3][A4] |
| Can our code bind *its own* key into the proof? | **Yes**, through an attestation server that only code inside the enclave can reach [M25] | **No.** The sidecar signs any 64-byte nonce, and the provider reaches it through the Kubernetes API [A4] |
| Maturity | Mainnet on Arbitrum One. 9,243 open jobs from 126 owners (live) [M28] | Confidential compute is **experimental**, launched 2026-07-28 [A1][A7] |
| Hosts available for our case | 8 active operators (live) [M28] | **2 TEE providers listed, 1 online, both GPU-only**; none offers CPU-only TEE (live) [A5] |

**Decision (2026-10-27): the proof of concept runs on AWS Nitro Enclaves directly, on our own EC2 instance; decentralized options come later** (plan D1). Marlin is AWS Nitro underneath (§2.1), so the Lit Action check written for our own enclave also works for Oyster enclaves later; only the allowlist of measurements grows. Oyster identifies an image by PCRs 0, 1, 2 **and 16** (§2.2), so those entries need PCR16 too.

**Recommendation among the two researched: Marlin Oyster, with conditions (§4). Akash isn't usable for this today.** Akash's own CLI "does not currently validate the evidence signature, endorsement chain, or measurement policy" [A3], and nothing shows its attestation can tie a key to our code.

---

## 2. Marlin Oyster

### 2.1 What it is
- **Hardware:** "The TEE platform that Oyster uses, AWS Nitro Enclaves" [M3]. Confidentiality rests on "the underlying TEE hardware manufacturer (AWS Nitro Enclaves)" [M7].
- **Marketplace:** operators register instance types and per-second prices on-chain. Users create jobs with an escrow, and the lowest-priced matching operator runs the enclave image [M6][M9].
- **Becoming an operator** is "permissionless": an operator runs a control plane and registers it [M17][M30].
- **Payment:** USDC on Arbitrum One, plus ETH for gas [M11][M12]. Market contract `0x9d95D61eA056721E358BC49fE995caBF3B86A34B`, USDC `0xaf88d065e77c8cC2239327C5EDb3A432268e5831` [M23].
- **Deploying:** `oyster-cvm deploy --docker-compose docker-compose.yml`, on amd64 or arm64 [M11][M13]. Compose requires `network_mode: host`, and production should "pin the image version using a sha256 hash" [M13].
- **Updates:** in place, keeping the same IP and job id [M16].

### 2.2 The proof Lit would check
- **Format:** standard AWS Nitro attestations with `timestamp`, `pcrs`, `certificate`, `cabundle` and `public_key`. Verify recency, PCRs, signature, and a certificate chain ending at the AWS Nitro root [M1].
- **Image id** = SHA-256 over a bitflag, PCR0, PCR1, PCR2 and PCR16, where PCR16 = SHA-384(48 zero bytes ‖ digest of the init parameters) [M23 `image_id.rs:42-68`]. Our Lit Action can recompute this from the attested PCRs and compare it with an allowlist.
- **Binding our key:** the "custom" attestation server takes `public_key`, `user_data` and `nonce` from its caller. Marlin warns: "DO NOT expose this server to external access… attestations can potentially be generated with public keys corresponding to private keys external to the enclave" [M25]. Kept internal, it lets the renderer put its own key in the attestation. That is exactly what our Lit Action needs.
- **Debug mode:** `oyster-cvm update --debug true` makes "the PCRs… all zero" [M16], matching AWS [N3 in the plan]. The Action must refuse zero PCRs.
- **Reproducible builds:** with Nix, so anyone can rebuild the same image and check the PCRs [M5].

**Three ways to verify, and who you trust in each:**

| Way | Trust | Notes |
|---|---|---|
| **A. The Lit Action verifies the Nitro attestation itself** | AWS + our image | No Marlin contract or KMS involved. The Action needs CBOR/COSE (ES384) and X.509 chain checks. Whether Lit's runtime supports ECDSA P-384 is unverified (new U10) |
| B. Marlin's attestation-verifier enclave signs an EIP-712 receipt; the Action checks it with an `eth_call` to `AttestationVerifier.verify()` (a `view` function) [M26] | AWS + the verifier enclave image + whoever holds the contract's **approver role**, which approves image ids [M26] | The repo's `address.json` lists a deployment only on chain **421614 (Arbitrum Sepolia, a testnet)** [M26]. We could deploy our own copy with our own roles |
| C. Pin a persistent key from Marlin's **Nautilus KMS** as a constant in the Action | + Threshold Network / TACo + KmsRoot governance | Nautilus's own security analysis lists "Threshold Network and TACo is secure" as an axiom. KmsRoot lets "privileged users (e.g. governance processes)" add new versions [M19]. The KmsRoot contract is `0xABdB…7D6a`; its decryption condition names chain 1 [M20] |

**Use A.** It keeps Marlin out of the trust chain for `k`. Marlin then only supplies Nitro hosts.

### 2.3 Networking
- **Inside the enclave:** it has only a vsock channel; Oyster hides this behind a normal IP interface [M3]. The current "Tuna" networking exposes a whole public interface [M3].
- **The host is untrusted:** "the proxy components running on the host instance are untrusted… any HTTPS or TLS based connections that terminate inside the enclave Just Work" [M3][M4]. For ordinary browsers, Marlin describes CAA records with RFC 8657 so that only the enclave can get a certificate for a domain [M4]. Our design already encrypts pages and grants end to end (plan §5), so the host sees only ciphertext either way.

### 2.4 Price (live, the CLI's default operator, 2026-10-27)
Read the same way `oyster-cvm deploy` reads it: the contract's `providers(operator)` gives the control-plane URL, then `GET /spec` and `/bandwidth` [M23][M27]. CPU and memory are the enclave's share of the machine.

| Region | Instance | Arch | Enclave | USDC/hour | ≈ USDC/month (730 h) |
|---|---|---|---|---|---|
| us-east-1 | c6g.large | arm64 | 1 vCPU, 2 GiB | 0.0757 | 55.26 |
| us-east-1 | c6a.xlarge | amd64 | 2 vCPU, 4 GiB | 0.1767 | 129.00 |
| us-east-1 | m6a.xlarge | amd64 | 2 vCPU, 8 GiB | 0.1996 | 145.70 |
| eu-west-1 | c6g.large | arm64 | 1 vCPU, 2 GiB | 0.0815 | 59.48 |
| eu-west-1 | c6a.xlarge | amd64 | 2 vCPU, 4 GiB | 0.1896 | 138.41 |
| ap-south-1 | c6g.large | arm64 | 1 vCPU, 2 GiB | 0.0475 | 34.65 |
| ap-south-1 | c6a.xlarge | amd64 | 2 vCPU, 4 GiB | 0.1080 | 78.83 |

**Bandwidth is a speed cap, billed whether used or not.** It's enforced with `tc qdisc … tbf rate {bandwidth}kbit burst 4000Mb` on the host [M24 `aws.rs:436`] and paid as part of the job's rate [M24 `market.rs:856`]. Computed with the CLI's own formula [M23 `bandwidth.rs`]:

| Cap | us-east-1 | ap-south-1 |
|---|---|---|
| 10 KBps (the CLI default) | 2.26 USDC/month | 2.74 USDC/month |
| 100 KBps | 22.56 | 27.39 |
| 1 MBps | 230.98 | 280.51 |

The large `burst` setting may let short bursts above the cap through; that wasn't tested. **The default 10 KBps would take about 20 s to send one 200 KB page image**, so plan on paying for a higher cap.

### 2.5 How decentralized it really is (live, 2026-10-27)
- **Operators:** 9 registered, **8 active** [M28].
- **Concentration:** of the **9,243 open jobs**, the CLI's default operator `0xe10f…D642` holds **8,354 (about 90%)**. The next largest holds 537 [M28]. "Open" means not closed in the indexer, which isn't necessarily running.
- **Shared infrastructure:** two operator addresses share one control-plane IP [M28]. All **7 distinct control-plane IPs are AWS EC2 in `ap-south-1`** per AWS's published ranges [M29]. That is where the control planes run; enclaves can run in 25 regions [M27].
- **One hardware provider:** every operator runs on AWS [M3][M30]. AWS is both the root of trust and a dependency shared by all of them.

### 2.6 Liveness and protocol maturity
- **Monitoring and slashing parameters are all "TBD":** stake per job, epochs, auditors per enclave, slashing period [M8].
- **Reassignment depends on that monitoring.** If an instance becomes unavailable, auditors "attempt to re-assign the Job to another Provider" [M7]. State can't be carried across, so liveness is "most useful to stateless applications" [M7]. Our transcryptor or renderer is stateless.
- **Audits:** the listed audits are dated 2020–2022 [M18]. The page doesn't say whether they cover Oyster or Nautilus.

---

## 3. Akash

### 3.1 What it is
- **Status:** confidential compute is "**Experimental**… Its SDL syntax, attestation API, and runtime behavior may change without notice" [A1][A2][A3]. It launched 2026-07-28 [A7].
- **Hardware:** containers run in Kata VMs on **AMD SEV-SNP** (EPYC Milan or later) or **Intel TDX** (Xeon Sapphire Rapids or later) [A1][A2]. Tenants set `params.tee: cpu | cpu-gpu` [A1].
- **Image limits:** public registries only, no distroless or scratch images, a numeric user, and the image is unpacked into guest RAM [A1].
- **Payment:** ACT (`uact`), minted by burning AKT; gas is paid in AKT [A6].

### 3.2 Attestation, as built
- **Flow:** the tenant sends a 64-byte nonce. The provider forwards it to an injected sidecar, which returns an SNP report or TDX quote with `report_data` set to that nonce, or to `SHA-512(tls_pubkey ‖ nonce)` when `bind_tls` is on [A1][A4 `server.go:16-22, 93-108`].
- **The provider can ask for any `report_data`.** It reaches the sidecar via "provider → K8s API server → kubelet → pod:8790/quote" [A4 `client_attestation.go:29-52`]. So `report_data` can't show that a key belongs to our code: the provider can request a genuine quote naming *its own* key.
- **Our image isn't shown in the measurement.** The webhook injects the sidecar and sets no Kata agent policy or initdata annotation [A4 `webhook/sidecar.go`]. The docs never say our image digest is measured [A1][A3]. Akash keeps a fork of Kata Containers (branch `akash`) [A8]; I didn't check whether it restricts host access by default.
- **Akash's own CLI doesn't verify the evidence:** "akt does not currently validate the evidence signature, endorsement chain, or measurement policy, so treat the response as evidence to pass to a TEE verifier" [A3].

### 3.3 Availability (live, 2026-10-27, Akash console API)
- **The whole network:** 1,870 providers listed, **57 online**, of which 30 are audited [A5].
- **TEE providers: 2 listed, 1 online.** Both are `tee/type: cpu-gpu, tee/platform: sev-snp` in Houston, US. The online one is **not audited** [A5].
- **No provider advertises `tee/type: cpu`.** The docs don't say whether a `cpu-gpu` provider bids on CPU-only TEE jobs [A1].

---

## 4. Later, if we add Marlin Oyster: conditions

1. **The Lit Action verifies the raw Nitro attestation** (way A in §2.2): AWS root fingerprint, ES384 signature, certificate validity on the chain clock, freshness, **refuse all-zero PCRs**, recompute the image id from PCRs 0, 1, 2 and 16 and match it against a constant allowlist, then wrap `k` to the key in `public_key`. No Marlin contract or KMS in the path.
2. **Pin every image in `docker-compose.yml` by `sha256`**, so the image id identifies exact code [M13]. Build reproducibly [M5].
3. **The renderer creates its key at boot** and requests its attestation from the **internal** custom attestation server, which is never exposed [M25].
4. **Run on at least two operators** for availability [M17]. Expect them to share AWS and probably a region (§2.5).
5. **Size the bandwidth cap** for page images (§2.4). It's the larger cost for the renderer; the transcryptor sends one copy per open.
6. **Stateless by design.** Any restart or failover needs a new attestation and a new Lit grant (plan §5.5).

**New unknowns, to measure before building.** These are tracked in `PAGE-RENDERING-PLAN.md` §15, which uses the same numbers; the Marlin-specific parts are here.

| | Question | How |
|---|---|---|
| U10 | Does the Lit runtime's `crypto.subtle` verify ECDSA P-384 / SHA-384, and does a CBOR + X.509 parser fit in the Action? | A throwaway probe Action, like T5 |
| U11 | A real Nitro attestation, verified with the exact code planned for the Action, in Node. First from our own enclave (D1); for Oyster later, from a 15-minute test deploy (~1 USDC [M11]) | Spike |
| U12 | Throughput and latency of page images or transcryption through vsock on our own EC2. For Oyster, also under a 100 KBps and a 1 MBps cap, including the burst behavior | Spike |
| U13 | arm64 is cheaper (§2.4), and our own `c6g`/`m6g` are arm64 too. Does the renderer's `@napi-rs/canvas` ship for linux-arm64? The transcryptor needs no native code | Check the package, or build |

---

## 5. Sources

**Marlin** (docs read 2026-10-27; GitHub `marlinprotocol/oyster-monorepo`, branch `master`)
- [M1] Remote Attestations — https://docs.marlin.org/oyster/core-concepts/remote-attestations
- [M2] Key Management Systems — https://docs.marlin.org/oyster/core-concepts/kms
- [M3] Basic Networking — https://docs.marlin.org/oyster/core-concepts/networking
- [M4] Secure Networking — https://docs.marlin.org/oyster/core-concepts/secure-networking
- [M5] Reproducible Builds — https://docs.marlin.org/oyster/core-concepts/repro-builds
- [M6] Protocol, Actors — https://docs.marlin.org/oyster/protocol/cvm/actors
- [M7] Protocol, Security Guarantees — https://docs.marlin.org/oyster/protocol/cvm/guarantees
- [M8] Protocol, Parameters — https://docs.marlin.org/oyster/protocol/cvm/parameters
- [M9] Provisioning an instance — https://docs.marlin.org/oyster/protocol/cvm/workflow/provisioning-an-instance
- [M10] Deploying enclaves on instances — https://docs.marlin.org/oyster/protocol/cvm/workflow/deploying-enclaves-on-instances
- [M11] Quickstart — https://docs.marlin.org/oyster/build-cvm/quickstart
- [M12] Deposit and withdraw — https://docs.marlin.org/oyster/build-cvm/tutorials/deposit
- [M13] Deploy on Oyster — https://docs.marlin.org/oyster/build-cvm/tutorials/deploy
- [M14] Persistent keys — https://docs.marlin.org/oyster/build-cvm/tutorials/persistent-keys
- [M15] Contract-based KMS — https://docs.marlin.org/oyster/build-cvm/tutorials/contract-kms
- [M16] Update deployments — https://docs.marlin.org/oyster/build-cvm/tutorials/update
- [M17] User Interface — https://docs.marlin.org/user-guides/oyster/ui
- [M18] Audits — https://docs.marlin.org/risks-and-security/audits
- [M19] Nautilus security analysis — https://docs.marlin.org/oyster/nautilus/security
- [M20] Nautilus deployments — https://docs.marlin.org/oyster/nautilus/deployments
- [M21] Attestation verifier example — https://docs.marlin.org/oyster/build-cvm/examples/attestation-verifier
- [M22] Verify attestations using oyster-cvm — https://docs.marlin.org/oyster/build-cvm/guides/verify-attestations-oyster-cvm
- [M23] CLI source: `cli/oyster-cvm/src/configs/arb.rs`, `commands/deploy.rs`, `utils/bandwidth.rs`, `commands/image_id.rs`
- [M24] Control plane source: `operator/control-plane/src/aws.rs`, `market.rs`
- [M25] `attestation/server-custom/README.md`, `attestation/verifier/README.md`
- [M26] `contracts/contracts-foundry/src/attestation/{AttestationVerifier,AttestationAuther,VerifiedKeys,IAttestationVerifier}.sol`; `contracts/contracts/address.json`
- [M27] Live: Arbitrum One `providers()` / `EXTRA_DECIMALS()` on the market contract, and the default operator's `/spec` and `/bandwidth`
- [M28] Live: `https://indexer.oyster.marlin.org/graphql`, `allProviders` and `allJobs`
- [M29] Live: `https://ip-ranges.amazonaws.com/ip-ranges.json` (createDate 2026-10-27-10-07-05)
- [M30] Join the network (AWS, registration) — https://docs.marlin.org/oyster/join/cvm/aws, https://docs.marlin.org/oyster/join/cvm/registration

**Akash** (docs read 2026-10-27; GitHub `akash-network/provider`, branch `main`)
- [A1] Confidential Compute (TEE) — https://akash.network/docs/learn/core-concepts/confidential-compute/
- [A2] CC Hardware Compatibility — https://akash.network/docs/providers/operations/confidential-compute-hardware/
- [A3] Provider CC setup — https://akash.network/docs/providers/setup-and-installation/kubespray/confidential-compute/
- [A4] Provider source: `sidecar/attestation/server.go`, `cluster/kube/webhook/sidecar.go`, `cluster/kube/client_attestation.go`, `_docs/kustomize/confidential-compute/runtime-classes.yaml`
- [A5] Live: `https://console-api.akash.network/v1/providers`
- [A6] ACT mint and burn — https://akash.network/docs/developers/deployment/cli/act-mint-burn/
- [A7] "Confidential Compute Comes to Akash", 2026-07-28 — https://akash.network/blog/confidential-compute-comes-to-akash/
- [A8] `akash-network/kata-containers`, a fork of `kata-containers/kata-containers`, default branch `akash`

The scripts behind the live reads were kept outside the repo, like T1–T5 in KEY-BINDING.md.
