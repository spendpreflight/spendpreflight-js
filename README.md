# SpendPreflight

[Add a spend check to your agent in 3 lines](https://docs.spendpreflight.com/spend-check/) with x402 fetch, MCP or Coinbase Wallet MCP.

Call **preflight_payment before signing an x402 payment**. Get allow, hold or block, reasons and a signed decision receipt; enforce the decision within your approved wallet and budget. Preflight combines payee screening, spending rules and cached price/recipient evidence where available. ERC-8478 wallet binding remains a separate `verify_payee_binding` call.

**About to pay?** Start with [Preflight](https://spendpreflight.com/tools/payee-screening/#preflight). **Selling via x402?** Start with [free Lint and monitoring](https://spendpreflight.com/tools/seller-monitoring/).

[Three runnable examples](https://github.com/spendpreflight/examples): a guarded x402 client, Claude Code / Cursor MCP setup, and seller CI. The examples run offline by default; no payment or live probe is needed to try them.

MCP core tools appear first: `preflight_payment`, `check_payee`, `lint_endpoint`, `check_token`, `payment_receipt`. Free `get_service_info` groups the complete enabled catalog into Buyers, Sellers, Books and Data APIs. All products and prices remain available in [the catalog](https://spendpreflight.com/tools/); [solar and FillPoint](https://spendpreflight.com/tools/data-apis/) have their own Data APIs page.

## Spend Policy (free)

SDK 0.4.0 includes a free JSON policy helper for daily and per-call caps, merchant allow/block lists, hold thresholds and exact network/asset pairs. Try the [offline example](examples/spend-policy.mjs); the existing remote preflight service fee is separate.

### JSON configuration

`createSpendPolicy(policy)` adds an explicit JSON configuration to the existing local guard. It supports daily/per-call caps, a hold threshold, merchant payTo allow/block lists, and exact network/asset pairs. `parseSpendPolicy(unknown)` rejects extra or misspelled fields and unsupported valuations. Limits use USDC face value with at most six decimal places; this helper supports the SDK's known native-USDC deployments, not arbitrary-token USD prices. Merchant addresses are policy identifiers, not verified identities.

```js
import { createSpendPolicy } from 'spendpreflight';
const policy = {
  version: 1,
  dailyCapUsd: 5, maxPerCallUsd: 0.25, holdAboveUsd: 0.10,
  merchantAllowlist: ['0x1111111111111111111111111111111111111111'],
  merchantBlocklist: [],
  networkAllowlist: ['eip155:8453'],
  assetAllowlist: [{
    network: 'eip155:8453',
    asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
  }]
};
const controller = createSpendPolicy(policy); // offline by default
// controller.evaluate(challenge, selectedRequirement, spentTodayUsd): local preview
// await controller.check(challenge, selectedRequirement): holds without remote preflight
```

Replace the illustrative recipient with an explicitly approved merchant. Empty allowlists deny all matching payments; blocklists win. Select an unmodified `exact` requirement from the x402 v2 challenge. `evaluate` is free and pure, and its caller-supplied spend value is only preview context. Its local `allow` is **not payment authorization**.

For the actual payment path, create **one long-lived controller** with explicit remote options, then call `controller.attach(yourX402Client)` before signing. For example, `createSpendPolicy(policy, { remote: { fetch: separatelyGuardedScreeningFetch } })`. The helper runs local gates first and calls the existing `/v1/preflight` equivalent of MCP `preflight_payment` only for locally allowed requests. Plain fetch does not pay; a 402, malformed result, timeout or failure holds. Holds and blocks abort, with no fail-open mode or automatic hold approval. A same-controller recursive screening payment is rejected. No account, new route, key or package fee is introduced; the existing remote preflight service fee is separate.

`check` returns the combined `allow`/`hold`/`block` decision and reasons, with the remote receipt ID when present. An allowed check reserves the selected amount before returning. Use either `attach` for the real client hook or a correctly integrated manual `check`; do not call both for the same attempt. The hook rejects requirements changed during preflight. This package never signs, settles, fetches the merchant target or moves funds.

Reservations are conservative and **in-process per controller, per UTC day**, not a settlement ledger or wallet-wide budget. Allowed but abandoned/failed attempts retain reservations. Concurrent checks share the same queue; backward clocks do not reset it. Restarting or creating another controller starts another budget, so use wallet-level or durable shared controls across restarts, processes and devices. Do not reuse a returned verdict for another attempt or mutate requirements after the gate. The separate screening client's fees need their own bounded policy/budget and are not included in the merchant controller's cap.

Run [the offline example](examples/spend-policy.mjs) after `npm run build`: `node examples/spend-policy.mjs`. It prints a local preview, an offline hold, and mock-only reservation decisions. It performs no live API call, trial, target request or payment.

## Remote tools

- [Draft ERC-8478 Payee Verification](https://spendpreflight.com/tools/payee-binding/): remote MCP `verify_payee_binding` or `POST /v1/payee-binding`, 0.01 USDC with the existing shared trial. Signed JSON reports exactly one of nine outcomes at a pinned registry block; `not-read` is uncharged. Checks direct agent-wallet equality or EIP-712 delegation, including ERC-1271, rotation and expiry. An observation is not payment approval. Base first, plus public Robinhood reads; the Draft may change.

- [x402 Security Check](https://spendpreflight.com/tools/x402-security-check/): free passive coverage in Lint; an optional full report from a current complete saved Lint snapshot costs 0.10 USDC, with no new probe or shared trial. Replay protection, paid caching and settlement behavior remain unknown without controlled evidence.
- [Quote Check](https://spendpreflight.com/tools/quote-check/): compare a supplied exact quote with cached public evidence; 0.001 USDC for a usable comparison, unknown without charge, no shared trial. No target request or automatic payment approval.
- [Seller Index](https://spendpreflight.com/tools/seller-index/): top three cached public matches free; extended results up to 12 cost 0.01 USDC only if additional matches exist. Missing ranking evidence remains unknown; no crawl or safety certification.

Read the [announcement and tool-selection guide](https://spendpreflight.com/blog/new-x402-verification-tools.html). These are operated remote-service tools; this metadata update does not publish a new npm package or enable automatic payments.

## Historical Quote Check before signing

`createQuoteCheckHook` attaches to `onBeforePaymentCreation`. It compares the selected exact-scheme quote with a dated cached public unpaid quote, never requests the merchant, and aborts on `above_expected`, `payTo_changed`, `unknown` or an error. `ok` only means the supplied amount is not above the last comparable observation with the same recipient; it is not payment approval or loss prevention. Keep the local `guard` for allowlists, per-payment limits and its in-process daily budget.

```ts
import { createQuoteCheckHook, guard } from 'spendpreflight';

// comparisonFetch is a SEPARATE locally guarded x402 fetch configured by you.
// It can pay the comparison API's $0.001 fee; no shared trial or auto-renewal.
client.onBeforePaymentCreation(createQuoteCheckHook({ fetch: comparisonFetch }));
guard(client, { remote: false, rules: { maxPerPaymentUsd: 0.10, dailyCapUsd: 1 } });
```

Without an explicitly supplied paid fetch, plain fetch stops at the 402 offer. The same client cannot pay its own hook fee: recursion is rejected before signing. Missing/stale/ambiguous history returns unknown without a charge. No automatic retry, target refresh, signature replay or application of a suggested cap occurs. The informational `suggested_max_amount_per_payment` uses atomic units for the stated asset/network and expires with the cached observation; it is not a personal budget. Use `quoteCheck(input, options)` for a standalone comparison, or signed `GET /quote-check` / MCP `quote_check`. URL and quote fields are sent transiently to the comparison API; do not use private URLs or query secrets.

SpendPreflight — trust and verification tools for stablecoin payments, built for AI agents and the people who run them.

[Product catalog](https://spendpreflight.com/tools/) · [Trust and privacy](https://spendpreflight.com/trust.html)

**Allow, hold or block every x402 payment before your agent pays.**

Maintained by the operator of SpendPreflight, the optional paid screening API linked below.

Drop-in spend guard for the official x402 client (`@x402/core`, `@x402/fetch`, `@x402/axios`). It checks each payment *before anything is signed*:

- **Local rules (free):** per-payment max, hold threshold, daily cap, network and asset checks (USDC only by default), and domain or payTo allow/blocklists.
- **Remote screening (optional):** an OFAC sanctions screen of the payee wallet and a new-domain check via the [SpendPreflight API](https://spendpreflight.com), at $0.02 per check over x402, or free on the trial.

A blocked payment is aborted before signing. A hold goes to your `onHold` callback, or is denied. Every decision is passed to `onDecision` so you can log it.

```bash
npm i spendpreflight @x402/fetch @x402/evm viem
```

```ts
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import { guard } from "spendpreflight";

const account = privateKeyToAccount(process.env.AGENT_KEY as `0x${string}`);
const client = new x402Client().register("eip155:8453", new ExactEvmScheme(account));
const pay = wrapFetchWithPayment(fetch, client);

guard(client, {
  rules: { maxPerPaymentUsd: 1, holdAboveUsd: 0.25, dailyCapUsd: 20 },
  remote: false,                         // local rules; separate screening client shown below
  onHold: async v => askHuman(v),         // return true to approve
  onDecision: v => console.log(v.decision, v.reasons, v.receiptId),
});

const res = await pay("https://api.some-paid-service.com/data"); // guarded
```

### Try it without paying

```ts
guard(client, { remote: { trial: true } }); // 3 free remote checks per day per IP
```

Or use local rules only, with no network call:

```ts
guard(client, { remote: false });
```

## Framework examples

Copy-paste examples maintained by the operator of SpendPreflight:

- [Vercel AI SDK tool](https://github.com/spendpreflight/spendpreflight-js/blob/main/examples/vercel-ai-sdk.ts): POST a merchant's 402 challenge and rules to `/v1/preflight` before paying ($0.02 screening fee).
- [LangChain JS check_payee tool](https://github.com/spendpreflight/spendpreflight-js/blob/main/examples/langchain.ts): screen a wallet/name/domain ($0.01 screening fee).
- [OpenAI Agents SDK tool](https://github.com/spendpreflight/spendpreflight-js/blob/main/examples/openai-agents.ts): a typed preflight tool with explicit error propagation ($0.02 screening fee).
- [Plain x402 fetch + guard](https://github.com/spendpreflight/spendpreflight-js/blob/main/examples/x402-fetch.ts): enforce free local spending rules before signing, with no caller account or API key.

See [setup and safety notes](https://github.com/spendpreflight/spendpreflight-js/blob/main/examples/README.md). The screening tools never pay the merchant under review. Enforce decisions in the actual payment client; a model selecting a tool alone is not a spending gate. Tests use local mocks and throwaway signers, with no paid calls.

## Decisions

| Decision | What happens | Typical reasons |
|---|---|---|
| `allow` | Payment proceeds | All rules passed |
| `hold` | `onHold(verdict)` decides; denied if you don't provide one | Above hold threshold, domain not on allowlist, new domain, possible sanctions name match, remote check unavailable |
| `block` | Payment aborted before signing | Over max, daily cap hit, wrong network or asset, blocklisted, payee wallet on the OFAC SDN list |

The remote check fails safe: if the API is unreachable, the decision is `hold`. Set `remote.onError: "allow"` to fail open instead.

Version0.2.0 requires Node20+ and a **separate screening payment client**, with its own local-only guard, exact payTo/asset/network allowlist and screening budget. A claimed resource hostname never bypasses the merchant guard. Reusing the merchant client recursively fails closed before signing.

## Rules

| Option | Default |
|---|---|
| `maxPerPaymentUsd` | `1` |
| `holdAboveUsd` | `0.25` |
| `dailyCapUsd` | `25` (in-process, UTC day) |
| `allowedNetworks` | `["eip155:8453"]` (Base) |
| `usdcOnly` | `true` |
| `domainAllowlist` / `domainBlocklist` | `[]` (subdomains match) |
| `payToAllowlist` / `payToBlocklist` | `[]` |
| `strictAllowlist` | `false` (hold anything not on an allowlist) |
| `maxPriceMultiple` | `5` (remote only; `null` disables category price comparison) |
| `requireLive` | `true` (remote only; hold after three usable failed unpaid probes) |
| `holdOnPayToChange` | `true` (remote only; hold on a seven-day payTo change) |

Version 0.2.0 adds these three settings when `remote` is enabled. They use the public Endpoint Health Index: the price rule compares the current quote with a category median; liveness counts usable unpaid probes; payee changes are compared within the same network and asset. They do not run locally or trigger a crawl, and no merchant endpoint is paid to gather this data.

Missing, ambiguous or stale index data is explicitly reported in `verdict.remote.index_evidence`. It does not become an invented healthy result or a failed probe; the other spending and sanctions rules still apply. A failed **remote request** retains the existing fail-safe `hold`. Cart-only checkout has no endpoint history. The corresponding service rules are deployed. Index coverage is still being populated; inspect index_evidence instead of assuming full-catalog coverage.

## The API directly

Any agent or language can call the same checks over HTTP with x402. No account, no API key:

- `POST https://api.spendpreflight.com/v1/preflight`: send the 402 body plus your rules; get allow, hold or block with a receipt. $0.02.
- `POST https://api.spendpreflight.com/v1/check`: JSON body with address, domain or name; payee sanctions and domain risk. $0.01.
- The full OpenAPI spec is at https://api.spendpreflight.com/openapi.json, with an `llms.txt` alongside it.

October22 migration: all paid API execution uses POST JSON. GET/HEAD return discovery challenges only and never settle, even with query parameters or payment headers. Build the POST request and obtain its challenge before signing; do not sign a GET quote for execution. `?trial=1` remains an optional URL flag on POST. The 0.2.1 Scout helpers and current LangChain source examples use this method; Scout production availability is still gated. The core remote preflight guard already used POST. Version0.2.0 is not republished.

## Trust

Don't take our word for any of this; each point can be checked:

- **The package never signs or moves funds.** It only tells your x402 client to abort. Read `src/index.ts`; it's about 250 lines.
- **The remote check fails safe.** If the API is unreachable, the decision is `hold`, not `allow`.
- **The API is read-only and never charges for its own errors.** 4xx and 503 responses are not settled. Live status: https://api.spendpreflight.com/status
- **Payments are public.** They go to a published wallet on Base, so you can audit them on Basescan.
- **Minimal data.** No request bodies are stored. See https://api.spendpreflight.com/privacy and https://api.spendpreflight.com/terms
- **Security reports:** https://api.spendpreflight.com/.well-known/security.txt

## Notes

- This package never signs, settles or holds funds. It only decides whether your client should.
- Sanctions screening is informational. It is not legal advice or a compliance certification. Verify matches before acting.

MIT · [spendpreflight.com](https://spendpreflight.com) · contact@spendpreflight.com

## Safety and signed receipts (0.2.0)

Concurrent approvals reserve the full atomic amount before signing. A failed or abandoned authorization retains that reservation until the next UTC day; this is an in-process limit, not an on-chain settlement ledger. Share one guard per process/agent budget; coordinate budgets externally across processes. Only the selected payment option is remotely screened. Invalid amounts, chain/asset mismatches, unknown remote decisions and timeouts fail closed by default. The legacy explicit onError:allow option still disables remote outage protection.

`verifyReceipt(response, trustedKeys)` verifies a preflight decision offline using Ed25519 JWS, binds the entire returned result, and defaults to a one-hour age limit. Fetch/pin the public key set separately from https://api.spendpreflight.com/.well-known/spendpreflight-keys.json (the service signing endpoint is live). The verifier never follows key URLs. Keys supplied by an attacker are not a trust anchor. Save keys with your receipts, refresh revocations as needed, and use maxAgeSeconds:null only for archival signature verification. A valid signature is our statement, not proof the screening is correct, a settlement receipt, or permission to bypass a hold/block. No receipt bodies are retained by our service.
## Scout: find → preflight → pay (0.2.0 helpers; service preview)

We operate SpendPreflight. Version **0.2.0** includes these helpers. The Scout service remains an isolated staging preview while its full-catalog capacity gate is unresolved; production Scout routes are not enabled. Use the explicit staging baseUrl below for preview testing. Helpers default to the production origin and report its unavailable response until launch; the guard and signed-receipt verifier use the live production service.

```ts
import { find, verify } from 'spendpreflight';

const scout = {
  baseUrl: 'https://spendpreflight-scout-staging.payee-check.workers.dev',
  fetch: screeningFetch, // separate, locally guarded x402 fetch wrapper
};
const shortlist = await find({
  task: 'weather forecast', maxPrice: 0.05, network: 'base', limit: 10,
}, scout);
if (!shortlist.results.length) throw new Error('No eligible endpoint');
const endpoint = await verify(shortlist.results[0].resource, scout);
if (!endpoint.preflight_hint || endpoint.probe_status !== 'live' || endpoint.seller_risk === 'high') {
  throw new Error('Do not pay');
}
const checked = await screeningFetch('https://api.spendpreflight.com/v1/preflight', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ ...endpoint.preflight_hint.body,
    rules: { max_per_payment_usd: 0.05, hold_above_usd: 0.05 } }),
});
if (!checked.ok || (await checked.json()).decision !== 'allow') throw new Error('Do not pay');
// The complete example constructs merchantPay with a guard that checks the
// actual new 402 before signing, pins the observed payee and caps the price.
const response = await merchantPay(endpoint.resource);
```

For the complete, typechecked implementation including both `wrapFetchWithPayment` clients, copy **examples/scout.ts** and call `findPreflightPay(existingSigner, 'weather forecast')`. Nothing runs on import. It supports GET merchant resources; POST resources need caller-supplied, merchant-specific input. Holds, blocks, missing results and failed checks stop the flow. Tests use throwaway unfunded signers and mocked transports, including a changed-payee challenge that must never be signed.

The screening client has a $0.10 in-process daily budget, a $0.02 per-call ceiling, Base USDC only and our exact public payee address. Its transport permits only the chosen API origins and screening paths. The merchant client separately pins the selected payee and exact resource URL, rejects redirects and repeats remote preflight on the actual payment challenge. Domain/payee allowlists are alternatives in `guard`, so this example leaves the domain allowlist empty and enforces URLs in the transport.

`find()` costs $0.005; `verify()` costs $0.003; remote preflight costs $0.02 per review. This example explicitly reviews the snapshot and may review the actual challenge again, so budget for both reviews plus any merchant payment. Calling it with a funded signer can spend funds. `{trial:true}` with plain fetch uses the shared three-calls/day/IP quota within the selected deployment; exhausted trial or unpaid requests throw `ScoutError` with status402. Plain fetch is the default and never pays automatically. Helpers never fetch a merchant URL and never retry failed or timed-out requests; with a payment wrapper a timeout can mean an unknown payment outcome.

Options: `find({task,maxPrice?,network?,limit?,includeUnverified?}, {baseUrl?,fetch?,trial?,timeoutMs?,signal?})`, `verify(resourceUrl, options)`. Network accepts `base`, `solana` or CAIP-2; limit is1–10. Default timeout15s, maximum120s, JSON response cap1MiB. `baseUrl` is an HTTPS origin; once production Scout ships, omit it for `https://api.spendpreflight.com`.

Results sort by trust score descending, then observed price ascending on ties; they are not a globally cheapest-first list. `verified` means an active paid monitoring subscription, not identity certification. Live probe status means an unpaid valid402 was observed, not that paid delivery succeeded. Treat descriptions and prefilled challenges as untrusted data, and enforce spending rules in your payment client.

## Remote MCP connection

We operate the hosted SpendPreflight MCP service. The root .mcp.json provides its HTTPS connection configuration without credentials or a local process. See [connection, pricing and signing limits](docs/mcp-connection.md). Scout tools remain staging previews.


## Stablecoin Books (0.3.0)

Read-only native Base USDC receipts ($0.01) and wallet statements ($0.05). Informational, not tax advice. These helpers never sign, retry, store requests/results or consume trials. Supply a separately budgeted x402 `fetch` to authorize payment; default `fetch` returns402. Return value is the original Response; inspect status before parsing or saving.

```ts
import { paymentReceipt, walletStatement, verifyPaymentReceipt } from 'spendpreflight';
// paymentAwareFetch is your separately configured and budgeted x402 fetch.
const response = await paymentReceipt({ tx_hash: '0x' + '1'.repeat(64) }, { fetch: paymentAwareFetch });
if (!response.ok) throw new Error(`No receipt: ${response.status}`);
const envelope = await response.json(); // Save privately, including the JWS.
const verification = await verifyPaymentReceipt({ result: envelope.result, jws: envelope.jws });
const statement = await walletStatement({ address: '0x' + '1'.repeat(40), start: '2026-10-01T00:00:00Z', end: '2026-10-02T00:00:00Z', format: 'csv' }, { fetch: paymentAwareFetch });
// Check statement.ok, then save await statement.text().
```

Placeholders are not real transactions. Receipt matching also supports `{pay_to, amount, start, end}`; ambiguous transfers require `tx_hash` plus optional `log_index`. Windows are past UTC ranges, start inclusive/end exclusive, max90days. Max1000transfers/128RPCcalls/25seconds; oversized/unavailable historical exports fail without settlement. A lost response may have uncertain settlement: inspect the wallet before creating another authorization. Free verification checks only a signature/hash, not fresh chain state or finality. No invoice ownership or tax-lot inference. Docs: https://spendpreflight.com/books/ .

## Dated ERC-8004 payment identity

SpendPreflight's payout wallet (0xBf4164e07552e4c1b1B1597E72C7acAA3F0a1c58) is verifiably bound to its ERC-8004 identity on Base, agent #1151628. Registered November 2, 2026 Pacific (November 3 UTC); the live self-check returned verified-wallet on 2026-11-03T13:18:52.000Z at Base block 53461275.

[Registration transaction on BaseScan](https://basescan.org/tx/0x93bb25e3d17c92a3c7e2392586c9cbbe9c3fcaa5ea826b40274ab9c33174f118) · [Dated live self-check: signed result and evidence](https://spendpreflight.com/tools/payee-binding/self-check-2026-11-03.json). Dated live observation, not continuous monitoring, reputation, delivery, safety or permission to pay.

The ERC-8478 draft author’s October 28, 2026 Robinhood Chain census found 5 matching payment addresses among 5,575 agents returning x402 payment requirements (fewer than 0.1%), from 20,046 registered agents. Almost all mismatches came from one legitimate shared-treasury operator. This is a dated, single-chain observation, not an ecosystem-wide rate, ranking or evidence of fraud. [Pinned census source](https://github.com/ethereum/ERCs/blob/8077443251fb6adc6c22afac6de258900d26ca8e/ERCS/erc-8478.md).

## Client evidence (optional)

Free offline createDeliveryEvidence and verifyDeliveryEvidence helpers attach separately labelled, unsigned caller evidence alongside an existing Receipt. Outcomes: response_observed, contract_mismatch or unknown; no delivery guarantee, signature validation, payment, replay, network call or storage. Existing Receipt schema and price are unchanged. See [scope and limits](docs/client-evidence.md) and [offline example](examples/delivery-evidence.mjs).
