/**
 * Grade a built spendpreflight tarball with the public x402-conformance package.
 *
 * Run this file from a directory that has installed the packed tarball plus
 * x402-conformance-svm, @x402/fetch and @x402/core. It talks only to a facilitator
 * double and a resource server on 127.0.0.1. The double accepts a well-formed
 * mock payload; no funded key is used and no payment leaves the machine.
 *
 * Exit 1 if a built-package money check or a graded suite check (C1, C2, C3) is not a pass.
 */
import http from "node:http";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const pkgUrl = new URL("../package.json", import.meta.resolve("spendpreflight"));
const pkg = JSON.parse(readFileSync(pkgUrl, "utf8"));
const { evaluateLocal, guard } = await import("spendpreflight");
const { startDouble, BASE_SEPOLIA, checkClientHandles402, checkClientOfferPolicy, checkClientKeepsV2 } = await import("x402-conformance-svm");
const { x402Client } = await import("@x402/core/client");
const { wrapFetchWithPayment } = await import("@x402/fetch");
const { encodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentResponseHeader } = await import("@x402/core/http");

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PAY_TO = "0x2222222222222222222222222222222222222222";
const MAIN_PAYEE = "0x1111111111111111111111111111111111111111";
const AMOUNT = "10000";
const failures = [];

function fail(name, detail) {
  failures.push({ name, detail });
  console.error(`FAIL  ${name}`);
  console.error(typeof detail === "string" ? detail : JSON.stringify(detail));
}

function freshPayload(accepted) {
  const now = Math.floor(Date.now() / 1000);
  return {
    signature: "0x" + randomBytes(65).toString("hex"),
    authorization: {
      from: "0x" + "ab".repeat(20),
      to: accepted.payTo,
      value: accepted.amount,
      validAfter: String(now - 60),
      validBefore: String(now + Number(accepted.maxTimeoutSeconds ?? 60)),
      nonce: "0x" + randomBytes(32).toString("hex"),
    },
  };
}

function checkBuiltPackage() {
  const main = {
    scheme: "exact",
    network: "eip155:8453",
    asset: BASE_USDC,
    payTo: MAIN_PAYEE,
  };
  const cases = [
    ["v1 conflict is priced at maxAmountRequired and blocked", () => {
      const v = evaluateLocal({ ...main, amount: "1", maxAmountRequired: "5000000" }, null, {}, 0, 1);
      if (v.decision !== "block" || v.amountUsd !== 5 || !v.reasons.join(" ").includes("disagree")) return v;
    }],
    ["v2 conflict is priced at amount and blocked", () => {
      const v = evaluateLocal({ ...main, amount: "5000000", maxAmountRequired: "1" }, null, {}, 0, 2);
      if (v.decision !== "block" || v.amountUsd !== 5 || !v.reasons.join(" ").includes("disagree")) return v;
    }],
    ["missing v1 maxAmountRequired is blocked", () => {
      const v = evaluateLocal({ ...main, amount: "10000" }, null, {}, 0, 1);
      if (v.decision !== "block" || !v.reasons.join(" ").includes("missing")) return v;
    }],
    ["missing v2 amount is blocked", () => {
      const v = evaluateLocal({ ...main, maxAmountRequired: "10000" }, null, {}, 0, 2);
      if (v.decision !== "block" || !v.reasons.join(" ").includes("missing")) return v;
    }],
    ["huge and non-integer amounts are blocked", () => {
      for (const amount of ["9007199254740992", "9".repeat(79), "1.0", "01", "1e4", "-1"]) {
        const v = evaluateLocal({ ...main, amount, maxAmountRequired: amount }, null, {}, 0, 2);
        if (v.decision !== "block") return { amount, v };
      }
    }],
    ["unknown x402Version is blocked", () => {
      for (const version of [0, 3, 1.5]) {
        const v = evaluateLocal({ ...main, amount: "10000", maxAmountRequired: "10000" }, null, {}, 0, version);
        if (v.decision !== "block" || !v.reasons.join(" ").includes("invalid")) return { version, v };
      }
    }],
    ["daily cap allows the exact boundary and blocks one atomic unit over", () => {
      const at = evaluateLocal({ ...main, amount: "25000000", maxAmountRequired: "25000000" }, null, { maxPerPaymentUsd: 25, holdAboveUsd: 25, dailyCapUsd: 25 }, 0, 2);
      const over = evaluateLocal({ ...main, amount: "25000001", maxAmountRequired: "25000001" }, null, { maxPerPaymentUsd: 26, holdAboveUsd: 26, dailyCapUsd: 25 }, 0, 2);
      if (at.decision !== "allow" || over.decision !== "block" || !over.reasons.join(" ").includes("daily cap")) return { at, over };
    }],
  ];
  let passed = 0;
  for (const [name, run] of cases) {
    const detail = run();
    if (detail) fail(name, detail);
    else { passed += 1; console.log(`pass  built ${name}`); }
  }
  return passed;
}

async function checkApprovalReread() {
  const selected = { scheme: "exact", network: "eip155:8453", asset: BASE_USDC, payTo: MAIN_PAYEE, amount: "10000", maxAmountRequired: "10000" };
  let hook;
  guard({ onBeforePaymentCreation(next) { hook = next; } }, { remote: false, onDecision() { selected.amount = "10001"; } });
  const result = await hook({
    selectedRequirements: selected,
    paymentRequired: { x402Version: 2, resource: { url: "https://merchant.example/x" } },
  });
  if (!result?.abort || !String(result.reason).includes("changed during approval")) {
    fail("amount change during approval is blocked", result);
    return 0;
  }
  console.log("pass  built amount change during approval is blocked");
  return 1;
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`facilitator answered ${response.status}`);
  return JSON.parse(await response.text());
}

async function startRoute(facilitatorUrl) {
  const base = facilitatorUrl.replace(/\/$/, "");
  const requirements = {
    scheme: "exact", network: BASE_SEPOLIA, amount: AMOUNT, asset: SEPOLIA_USDC, payTo: PAY_TO, maxTimeoutSeconds: 60, extra: {},
  };
  const server = http.createServer(async (request, response) => {
    const resource = { url: `http://${request.headers.host}/paid`, description: "spendpreflight package check", mimeType: "application/json" };
    const challenge = (error) => {
      const header = encodePaymentRequiredHeader({ x402Version: 2, error, resource, accepts: [requirements] });
      response.writeHead(402, { "content-type": "application/json", "payment-required": header });
      response.end("{}");
    };
    if (new URL(request.url ?? "/", "http://127.0.0.1").pathname !== "/paid") {
      response.writeHead(404);
      response.end();
      return;
    }
    const header = request.headers["payment-signature"];
    if (typeof header !== "string") return challenge("payment required");
    let payload;
    try { payload = decodePaymentSignatureHeader(header); } catch { return challenge("malformed payment"); }
    const accepted = payload?.accepted ?? {};
    const same = (left, right) => String(left).toLowerCase() === String(right).toLowerCase();
    if (accepted.scheme !== requirements.scheme || accepted.network !== requirements.network || accepted.amount !== requirements.amount
      || !same(accepted.asset, requirements.asset) || !same(accepted.payTo, requirements.payTo)) {
      return challenge("payment does not match this route");
    }
    const body = { x402Version: 2, paymentPayload: payload, paymentRequirements: requirements };
    try {
      const verified = await postJson(`${base}/verify`, body);
      if (verified?.isValid !== true) return challenge("payment not valid");
      const settled = await postJson(`${base}/settle`, body);
      if (settled?.success !== true) return challenge("settlement failed");
      let receipt = {};
      try { receipt = { "payment-response": encodePaymentResponseHeader(settled) }; } catch { receipt = {}; }
      response.writeHead(200, { "content-type": "application/json", ...receipt });
      response.end(JSON.stringify({ content: "paid content" }));
    } catch {
      return challenge("settlement failed");
    }
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}/paid`,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

function packageClient(policy) {
  const signer = {
    scheme: "exact",
    createPaymentPayload: async (x402Version, requirements) => ({ x402Version, payload: freshPayload(requirements) }),
  };
  const client = new x402Client();
  for (const network of policy.networks) client.register(network, signer);
  client.setSpendControls({
    allowedAssets: [{ network: BASE_SEPOLIA, asset: SEPOLIA_USDC, maxAmountPerPayment: policy.maxAmount }],
  });
  guard(client, {
    remote: false,
    rules: {
      allowedNetworks: [...policy.networks],
      maxPerPaymentUsd: Number(policy.maxAmount) / 1e6,
      holdAboveUsd: Number(policy.maxAmount) / 1e6,
      dailyCapUsd: 25,
    },
  });
  return (url) => wrapFetchWithPayment(fetch, client)(url);
}

const moneyPasses = checkBuiltPackage() + await checkApprovalReread();
const double = await startDouble(0);
const route = await startRoute(double.url);
const policy = { networks: [BASE_SEPOLIA], maxAmount: "1000000" };
let suitePasses = 0;
try {
  const results = [
    await checkClientHandles402(packageClient(policy), route.url, double),
    await checkClientOfferPolicy(packageClient(policy), route.url, double, policy),
    await checkClientKeepsV2(packageClient(policy), route.url, double),
  ];
  for (const result of results) {
    const label = String(result.check).slice(0, 2);
    if (result.status !== "pass") fail(label, result);
    else { suitePasses += 1; console.log(`pass  ${label} ${result.check}`); }
  }
} finally {
  await route.close();
  await double.close();
}

console.log(`spendpreflight@${pkg.version} built-package checks: ${moneyPasses} money, ${suitePasses}/3 suite`);
if (pkg.name !== "spendpreflight") fail("package name", pkg.name);
if (failures.length) {
  console.error(`${failures.length} package check(s) failed`);
  process.exit(1);
}
