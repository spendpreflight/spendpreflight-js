import { describe, expect, it, vi } from "vitest";
import { createQuoteCheckHook, evaluateLocal, guard, type HookableClient } from "../src/index";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAYEE = "0x1111111111111111111111111111111111111111";
const offer = {
  scheme: "exact",
  network: "eip155:8453",
  asset: USDC,
  payTo: PAYEE,
  amount: "10000",
  maxAmountRequired: "10000",
};

const NON_INTEGERS = ["1.0", "01", "1e6", "1e4", "-1", "1.5", "NaN", "Infinity", " 10000"];
const HUGE = ["9007199254740992", "9".repeat(78), "9".repeat(79)];

function priced(fields: object, version?: number, rules: object = {}, spent = 0) {
  return evaluateLocal({ ...offer, ...fields } as never, "https://merchant.example/x", rules, spent, version);
}

function harness() {
  let hook!: (ctx: unknown) => Promise<undefined | { abort: true; reason: string }>;
  const client: HookableClient = { onBeforePaymentCreation: (next) => { hook = next; } };
  return { client, run: (ctx: unknown) => hook(ctx) };
}

function guardCtx(version: number, fields: object, paymentRequired: Record<string, unknown> = {}) {
  const selected = { ...offer, ...fields };
  return {
    selectedRequirements: selected,
    paymentRequired: { x402Version: version, resource: { url: "https://merchant.example/x" }, accepts: [selected], ...paymentRequired },
  };
}

async function quote(version: number, fields: object) {
  const fetch = vi.fn();
  const hook = createQuoteCheckHook({ fetch: fetch as never });
  const selected = { scheme: "exact", network: "eip155:8453", asset: USDC, payTo: PAYEE, url: "https://merchant.example.org/data", ...fields };
  const result = await hook({
    paymentRequired: { x402Version: version, resource: { url: "https://merchant.example.org/data" } },
    selectedRequirements: selected,
  });
  return { result, fetch };
}

describe("evaluateLocal money decisions", () => {
  it("prices a conflicting v1 offer at maxAmountRequired and a v2 offer at amount, then blocks", () => {
    const v1 = priced({ amount: "1", maxAmountRequired: "5000000" }, 1);
    expect(v1.decision).toBe("block");
    expect(v1.amountUsd).toBe(5);
    expect(v1.reasons.join(" ")).toMatch(/disagree/);
    expect(v1.reasons.join(" ")).toMatch(/exceeds max/);

    const v2 = priced({ amount: "5000000", maxAmountRequired: "1" }, 2);
    expect(v2.decision).toBe("block");
    expect(v2.amountUsd).toBe(5);
    expect(v2.reasons.join(" ")).toMatch(/disagree/);
    expect(v2.reasons.join(" ")).toMatch(/exceeds max/);

    const underCap = priced({ amount: "2", maxAmountRequired: "1" }, 1);
    expect(underCap.decision).toBe("block");
    expect(underCap.amountUsd).toBeCloseTo(0.000001);
    expect(underCap.reasons.join(" ")).toMatch(/disagree/);
  });

  it("blocks a missing signed field, an empty field, and a non-string amount", () => {
    expect(priced({ amount: "10000", maxAmountRequired: undefined }, 1).reasons.join(" ")).toMatch(/missing/);
    expect(priced({ amount: undefined, maxAmountRequired: "10000" }, 2).reasons.join(" ")).toMatch(/missing/);
    expect(priced({ amount: undefined, maxAmountRequired: undefined }, 2).decision).toBe("block");
    expect(priced({ amount: "", maxAmountRequired: "10000" }, 2).decision).toBe("block");
    expect(priced({ amount: null, maxAmountRequired: "10000" }, 2).decision).toBe("block");
    expect(priced({ amount: 10000, maxAmountRequired: "10000" }, 2).decision).toBe("block");
  });

  it("blocks huge values and non-integer strings on either field", () => {
    for (const amount of [...HUGE, ...NON_INTEGERS]) {
      expect(priced({ amount, maxAmountRequired: "10000" }, 2).decision).toBe("block");
      expect(priced({ amount: "10000", maxAmountRequired: amount }, 1).decision).toBe("block");
    }
  });

  it("blocks an unknown x402 version even when the two amounts match", () => {
    for (const version of [0, 3, 1.5, Number.NaN]) {
      expect(priced({}, version).decision).toBe("block");
      expect(priced({}, version).reasons.join(" ")).toMatch(/invalid/);
    }
  });

  it("allows a payment that lands exactly on the daily cap and blocks one atomic unit over", () => {
    const atCap = { maxPerPaymentUsd: 25, holdAboveUsd: 25, dailyCapUsd: 25 };
    expect(priced({ amount: "25000000", maxAmountRequired: "25000000" }, 2, atCap).decision).toBe("allow");
    const remainder = { maxPerPaymentUsd: 1, holdAboveUsd: 1, dailyCapUsd: 25 };
    expect(priced({ amount: "1000000", maxAmountRequired: "1000000" }, 2, remainder, 24).decision).toBe("allow");

    const over = { maxPerPaymentUsd: 26, holdAboveUsd: 26, dailyCapUsd: 25 };
    const oneOver = priced({ amount: "25000001", maxAmountRequired: "25000001" }, 2, over);
    expect(oneOver.decision).toBe("block");
    expect(oneOver.reasons.join(" ")).toMatch(/daily cap/);
    const remainderOver = priced({ amount: "1000001", maxAmountRequired: "1000001" }, 2, { maxPerPaymentUsd: 2, holdAboveUsd: 2, dailyCapUsd: 25 }, 24);
    expect(remainderOver.decision).toBe("block");
    expect(remainderOver.reasons.join(" ")).toMatch(/daily cap/);
  });
});

describe("guard approval money decisions", () => {
  it("aborts a conflicting offer before approval, priced at the field the client would sign", async () => {
    const { client, run } = harness();
    guard(client, { remote: false });
    const v1 = await run(guardCtx(1, { amount: "1", maxAmountRequired: "5000000" }));
    expect(v1).toMatchObject({ abort: true });
    expect(v1?.reason).toMatch(/disagree/);
    expect(v1?.reason).toMatch(/exceeds max/);

    const v2 = await run(guardCtx(2, { amount: "5000000", maxAmountRequired: "1" }));
    expect(v2?.reason).toMatch(/disagree/);
    expect(v2?.reason).toMatch(/\$5/);
  });

  it("aborts missing fields, huge numbers, non-integers, and unknown versions", async () => {
    const { client, run } = harness();
    guard(client, { remote: false });
    const missing = await run(guardCtx(2, { amount: undefined, maxAmountRequired: "10000" }));
    expect(missing?.reason).toMatch(/missing/);
    const huge = await run(guardCtx(2, { amount: "9007199254740992", maxAmountRequired: "9007199254740992" }));
    expect(huge?.reason).toMatch(/invalid/);
    const fraction = await run(guardCtx(1, { amount: "10000", maxAmountRequired: "1.0" }));
    expect(fraction?.reason).toMatch(/invalid/);
    const unknown = await run(guardCtx(3, {}));
    expect(unknown?.reason).toMatch(/invalid/);
    expect(huge).toMatchObject({ abort: true });
  });

  it("aborts when the signed amount or version changes while approval is in progress", async () => {
    const selected: Record<string, string> = { ...offer };
    const paymentRequired = { x402Version: 2, resource: { url: "https://merchant.example/x" }, accepts: [selected] };
    const changedAmount = harness();
    guard(changedAmount.client, { remote: false, onDecision: () => { selected.amount = "10001"; } });
    expect((await changedAmount.run({ selectedRequirements: selected, paymentRequired }))?.reason).toMatch(/changed during approval/);

    const held: Record<string, string> = { ...offer, amount: "500000", maxAmountRequired: "500000" };
    const changedHold = harness();
    guard(changedHold.client, {
      remote: false,
      onHold: async () => { held.maxAmountRequired = "500001"; return true; },
    });
    const heldCtx = {
      selectedRequirements: held,
      paymentRequired: { x402Version: 1, resource: { url: "https://merchant.example/x" }, accepts: [held] },
    };
    expect((await changedHold.run(heldCtx))?.reason).toMatch(/changed during approval/);

    const flipped = { ...paymentRequired, x402Version: 2 };
    const selectedAgain = { ...offer };
    const changedVersion = harness();
    guard(changedVersion.client, { remote: false, onDecision: () => { flipped.x402Version = 1; } });
    expect((await changedVersion.run({ selectedRequirements: selectedAgain, paymentRequired: flipped }))?.reason).toMatch(/changed during approval/);
  });

  it("reserves a payment that lands exactly on the daily cap and blocks the next atomic unit", async () => {
    const { client, run } = harness();
    guard(client, { remote: false, rules: { dailyCapUsd: 1, maxPerPaymentUsd: 1, holdAboveUsd: 1 } });
    const half = { amount: "500000", maxAmountRequired: "500000" };
    expect(await run(guardCtx(2, half))).toBeUndefined();
    expect(await run(guardCtx(2, half))).toBeUndefined();
    const over = await run(guardCtx(2, { amount: "1", maxAmountRequired: "1" }));
    expect(over).toMatchObject({ abort: true });
    expect(over?.reason).toMatch(/daily cap/);
  });
});

describe("quote-check money decisions", () => {
  it("blocks conflicting, missing, huge, non-integer, and unknown-version offers before any comparison request", async () => {
    const cases: Array<[number, object, RegExp]> = [
      [1, { amount: "1", maxAmountRequired: "5000000" }, /disagree/],
      [2, { amount: "5000000", maxAmountRequired: "1" }, /disagree/],
      [1, { amount: "10000", maxAmountRequired: undefined }, /missing/],
      [2, { amount: undefined, maxAmountRequired: "10000" }, /missing/],
      [2, { amount: "9007199254740992", maxAmountRequired: "9007199254740992" }, /invalid/],
      [2, { amount: "1.0", maxAmountRequired: "1.0" }, /invalid/],
      [2, { amount: "01", maxAmountRequired: "01" }, /invalid/],
      [0, { amount: "10000", maxAmountRequired: "10000" }, /invalid/],
      [3, { amount: "10000", maxAmountRequired: "10000" }, /invalid/],
    ];
    for (const [version, fields, pattern] of cases) {
      const { result, fetch } = await quote(version, fields);
      expect(result).toMatchObject({ abort: true });
      expect(result && "reason" in result ? result.reason : "").toMatch(pattern);
      expect(fetch).not.toHaveBeenCalled();
    }
  });
});
