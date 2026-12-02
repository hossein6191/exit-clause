// Seeded random journeys through the in-memory contract: anyone does anything, in any order, and the
// clock jumps. After every step no atto is created or lost, the contract's balance is exactly the
// fees and bonds it says it holds, and every membership's fee is split between held, refunded to the
// member and collected for the provider, summing to the fee exactly.

import test from "node:test";
import assert from "node:assert/strict";

import * as mock from "../../lib/chain-mock.ts";
import { calls } from "../../lib/calls.ts";
import { SAMPLE_PLANS } from "../../lib/demo-plans.ts";
import { FEE_CHIPS, MESSAGE_CHIPS, NAME_CHIPS, PERIOD_CHIPS, REPLY_CHIPS, WINDOW_CHIPS } from "../../lib/suggestions.ts";

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const view = async (fn, args) => JSON.parse(await mock.view(fn, args));

async function finalOf(hash) {
  for (let i = 0; i < 40; i++) {
    const s = await mock.txStatus(hash);
    if (s.status === "FINALIZED") return s;
  }
  throw new Error("never finalized");
}

async function check(total, step) {
  let sum = mock.mockContractBalance();
  for (const a of mock.ACCOUNTS) sum += await mock.balanceOf(a);
  assert.equal(sum, total, `${step}: no atto created or lost`);
  const stats = await view("stats", []);
  let held = 0n;
  let paid = 0n;
  for (let k = 1; k <= stats.memberships; k++) {
    const m = await view("membership", ["M" + k]);
    const fee = BigInt(m.fee);
    paid += fee;
    const parts = [BigInt(m.held), BigInt(m.refunded), BigInt(m.collected)];
    assert.equal(parts[0] + parts[1] + parts[2], fee, `${step}: M${k}'s fee sums exactly`);
    if (m.status === "live" || m.status === "cancelling") assert.equal(parts[0], fee, `${step}: M${k} (${m.status}) is held`);
    if (m.status === "cancelled") assert.equal(parts[2], 0n, `${step}: M${k} honoured, nothing collected yet`);
    if (m.status === "refunded") assert.equal(parts[1], fee, `${step}: M${k} went back to the member`);
    if (m.status === "served") assert.equal(parts[0], 0n, `${step}: M${k} served, nothing held`);
    if (m.request) {
      const q = await view("request", [m.request]);
      if (q.status === "honoured") assert.equal(q.refunded, q.prorata_member, `${step}: ${m.request} gave back exactly the pro-rata part`);
    }
    held += parts[0];
  }
  assert.equal(BigInt(stats.held), held, `${step}: stats().held is the sum of the held fees`);
  const { held: said, balance } = mock.mockHeld();
  assert.equal(said, held + BigInt(stats.bonds_held), `${step}: the held total is the held fees plus the bonds`);
  assert.equal(balance, said, `${step}: the contract's balance is what it holds`);
  assert.equal(BigInt(stats.balance), balance, `${step}: stats().balance is the contract's balance`);
  assert.equal(BigInt(stats.refunded) + BigInt(stats.collected) + held, paid, `${step}: every fee ever paid is held, refunded or collected`);
}

/** The newest request that matches, or "". */
async function newest(count, match) {
  for (let k = count; k > 0; k--) {
    const q = await view("request", ["R" + k]);
    if (!q.error && match(q)) return "R" + k;
  }
  return "";
}

test("four hundred random steps keep every atto accounted for", async () => {
  const r = rng(20261011);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  let total = mock.mockContractBalance();
  for (const a of mock.ACCOUNTS) total += await mock.balanceOf(a);
  await check(total, "start");
  const kinds = new Map();
  for (let step = 0; step < 400; step++) {
    const who = pick(mock.ACCOUNTS);
    mock.setMockPersona(who);
    const stats = await view("stats", []);
    const plan = "P" + (1 + Math.floor(r() * stats.plans));
    const membership = "M" + (1 + Math.floor(r() * Math.max(1, stats.memberships)));
    const request = "R" + (1 + Math.floor(r() * Math.max(1, stats.requests)));
    const roll = r();
    let hash = "";
    let kind = "";
    if (roll < 0.06) {
      mock.advanceClock(pick([60, 300, 600, 900, 3600, 86400, 3 * 86400]));
      continue;
    } else if (roll < 0.12) {
      kind = "open_plan";
      const s =
        r() < 0.5
          ? pick(SAMPLE_PLANS)
          : { name: pick(NAME_CHIPS), feeAtto: String(pick(FEE_CHIPS).value), period: pick(PERIOD_CHIPS).value, window: pick(WINDOW_CHIPS).value, appeal: pick([0, 300, 900, 3600]), bondAtto: String(10n ** 16n) };
      hash = await mock.write(calls.openPlan(s.name, BigInt(s.feeAtto), s.period, s.window, s.appeal, BigInt(s.bondAtto)));
    } else if (roll < 0.15) {
      kind = "close_plan";
      hash = await mock.write(calls.closePlan(plan));
    } else if (roll < 0.42) {
      kind = "join";
      const p = await view("plan", [plan]);
      const fee = BigInt(p.fee);
      // A drained account asks the faucet first; the faucet's 10 GEN joins the world's total.
      if ((await mock.balanceOf(who)) < fee) {
        await mock.faucet(who);
        total += 10n ** 19n;
      }
      hash = await mock.write(calls.join(plan, r() < 0.25 ? fee / 2n + 1n : fee));
    } else if (roll < 0.6) {
      kind = "cancel";
      let target = membership;
      if (r() < 0.6)
        for (let k = stats.memberships; k > 0; k--) {
          const x = await view("membership", ["M" + k]);
          if (x.phase === "running") {
            target = "M" + k;
            break;
          }
        }
      const m = await view("membership", [target]);
      if (!m.error && r() < 0.7) mock.setMockPersona(m.member);
      hash = await mock.write(calls.cancel(target, r() < 0.1 ? "too short" : pick(MESSAGE_CHIPS).value));
    } else if (roll < 0.72) {
      kind = "reply";
      const target = (r() < 0.6 ? await newest(stats.requests, (x) => x.phase === "reply") : "") || request;
      const q = await view("request", [target]);
      if (!q.error && r() < 0.8) mock.setMockPersona(q.provider);
      hash = await mock.write(calls.reply(target, pick(REPLY_CHIPS).value));
    } else if (roll < 0.8) {
      kind = "demo reply";
      // The newest request is the one most likely to be a fresh cancellation on a demo plan.
      const answer = await mock.demoReply("R" + Math.max(1, stats.requests));
      if (!answer.ok) continue;
      hash = answer.hash;
    } else if (roll < 0.86) {
      kind = "appeal";
      const target = r() < 0.8 ? await newest(stats.requests, (q) => q.can_appeal !== "") : "";
      const q = await view("request", [target || request]);
      if (!q.error && r() < 0.8) mock.setMockPersona(q.can_appeal === "member" ? q.member : q.provider);
      const p = q.error ? null : await view("plan", [q.plan]);
      const bond = p ? BigInt(p.bond) : 10n ** 16n;
      const as = mock.mockAddress();
      if ((await mock.balanceOf(as)) < bond) {
        await mock.faucet(as);
        total += 10n ** 19n;
      }
      hash = await mock.write(calls.appeal(target || request, "The reading missed what the reply actually says.", r() < 0.2 ? bond + 1n : bond));
    } else if (roll < 0.89) {
      kind = "decide_appeal";
      hash = await mock.write(calls.decideAppeal((r() < 0.8 ? await newest(stats.requests, (q) => q.status === "appealed") : "") || request));
    } else if (roll < 0.92) {
      kind = "finalize";
      // Time passes on a judged request now and then, so its window closes and it can be finalized.
      const judged = await newest(stats.requests, (q) => q.status === "judged");
      if (judged && r() < 0.6) {
        const q = await view("request", [judged]);
        if (q.appeal_until > q.now) mock.advanceClock(q.appeal_until - q.now);
      }
      hash = await mock.write(calls.finalize((r() < 0.8 ? judged : "") || request));
    } else if (roll < 0.96) {
      kind = "lapse";
      hash = await mock.write(calls.lapse(request));
    } else {
      kind = "collect";
      hash = await mock.write(calls.collect(membership));
    }
    const s = await finalOf(hash);
    const done = s.exec === "SUCCESS" && s.result?.ok === true;
    kinds.set(kind + (done ? "" : " refused"), (kinds.get(kind + (done ? "" : " refused")) ?? 0) + 1);
    await check(total, `step ${step} (${kind})`);
    // As the request page does: right after a cancellation lands, the demo provider is asked to reply.
    if (kind === "cancel" && done && r() < 0.6) {
      const answer = await mock.demoReply(String(s.result.request));
      if (answer.ok) {
        await finalOf(answer.hash);
        kinds.set("demo reply", (kinds.get("demo reply") ?? 0) + 1);
        await check(total, `step ${step} (demo reply)`);
      }
    }
  }
  // The walk did reach every kind of call, both taken and refused.
  for (const k of ["open_plan", "join", "join refused", "cancel", "reply", "appeal", "appeal refused", "decide_appeal", "finalize", "lapse", "collect", "collect refused", "demo reply"])
    assert.ok((kinds.get(k) ?? 0) > 0, `the walk did ${k}`);
});
