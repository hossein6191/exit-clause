// Whole threads through the in-memory contract of mock mode, from node, with no browser:
//
//   node --test tests/unit/mock-flow.test.mjs
//
// A visitor joins each of the eight demo plans, sends a cancellation a minute in, the demo provider
// replies in its own habit and the stamp lands: Ironside, Brightline and Daily Brew honour it, Northwind,
// Lingo, PageTurn and CloudNest stall it, and FitPulse's reply is unclear. A settled stamp moves nothing
// until its appeal window closes; then anyone finalizes it: a stall sends the whole fee back, an honour
// the pro-rata unused part. The used part is collected for the gym once the period ends, a silent window
// lapses, the member appeals an honoured stamp with a bond, and every refusal a visitor can meet is
// walked with its way out. After every step no atto is created or lost.

import test from "node:test";
import assert from "node:assert/strict";

import * as mock from "../../lib/chain-mock.ts";
import { calls } from "../../lib/calls.ts";
import { DEMO_APPEAL, DEMO_PERIOD, DEMO_PLANS, DEMO_WINDOW } from "../../lib/demo-plans.ts";
import { prorata } from "../../lib/rules.ts";
import { MESSAGE_CHIPS, REPLY_CHIPS } from "../../lib/suggestions.ts";

const { VISITOR, DEMO_PROVIDER, PASSER_BY, EARLIER_MEMBER, OTHER_PROVIDER, MY_PROVIDER } = mock;

/** Every atto in the mock world: the accounts plus the contract's own balance. */
async function world() {
  let sum = mock.mockContractBalance();
  for (const a of mock.ACCOUNTS) sum += await mock.balanceOf(a);
  return sum;
}

/** The contract holds exactly what it says it holds, and nothing was created or lost. */
async function conserved(total, step) {
  const { held, balance } = mock.mockHeld();
  assert.equal(held, balance, `${step}: the contract's balance equals what it says it holds`);
  assert.equal(await world(), total, `${step}: no atto created or lost`);
}

async function finalOf(hash) {
  for (let i = 0; i < 40; i++) {
    const s = await mock.txStatus(hash);
    if (s.status === "FINALIZED") return s;
  }
  throw new Error("never finalized: " + hash);
}

async function send(as, call) {
  mock.setMockPersona(as);
  return finalOf(await mock.write(call));
}

const view = async (fn, args) => JSON.parse(await mock.view(fn, args));
const refusal = (s) => (s.exec === "ERROR" ? s.message : s.result?.ok === false ? s.result.reason : "");

async function demoPlanId(name) {
  const page = await view("plans", [0, 20]);
  const row = page.rows.find((r) => r.name === name && r.provider === DEMO_PROVIDER);
  assert.ok(row, `${name} is open on the demo provider`);
  return row.plan;
}

const memberships = {};
const requests = {};

test("each demo plan: join, cancel, the demo provider's reply, and the stamp the money follows", async () => {
  const total = await world();
  await conserved(total, "seeded");
  for (const p of DEMO_PLANS) {
    const plan = await demoPlanId(p.name);
    const fee = BigInt(p.feeAtto);
    const start = await mock.balanceOf(VISITOR);
    const j = await send(VISITOR, calls.join(plan, fee));
    assert.equal(j.result.ok, true, `${p.name}: joined`);
    const m = j.result.membership;
    memberships[p.key] = m;
    assert.equal(await mock.balanceOf(VISITOR), start - fee, "the fee left the visitor");
    assert.equal((await view("membership", [m])).held, p.feeAtto, "and the contract holds it");
    await conserved(total, `${p.key} join`);

    mock.advanceClock(60);
    const c = await send(VISITOR, calls.cancel(m, MESSAGE_CHIPS[0].value));
    assert.equal(c.result.ok, true);
    const req = c.result.request;
    requests[p.key] = req;
    const opened = await view("request", [req]);
    assert.equal(opened.phase, "reply");
    const back = prorata(fee, opened.start, opened.end, opened.sent_at);
    assert.equal(c.result.prorata_member, back.toString(), "the cancellation says what an honour would give back");
    assert.equal(BigInt(opened.prorata_member) + BigInt(opened.prorata_provider), fee, "the two parts sum to the fee");

    const asked = await mock.demoReply(req);
    assert.equal(asked.ok, true, `${p.name}: the demo provider replies`);
    const r = await finalOf(asked.hash);
    assert.equal(r.result.verdict, p.expect, `${p.name}: stamped ${p.expect}`);
    const thread = await view("request", [req]);
    assert.equal(thread.replies[0].text, p.reply, "the scripted reply is on the thread");
    let mem = await view("membership", [m]);
    if (p.expect !== "unclear") {
      assert.equal(thread.status, "judged", "a settled stamp waits for the appeal window");
      assert.equal(r.result.refunded, "0", "nothing moves in the reply's own transaction");
      assert.equal(mem.held, p.feeAtto);
      assert.equal(thread.can_appeal, p.expect === "honoured" ? "member" : "provider");
      assert.match(refusal(await send(PASSER_BY, calls.finalize(req))), new RegExp(`the appeal window of ${req} runs for another \\d+ seconds`));
      mock.advanceClock(DEMO_APPEAL);
      const f = await send(PASSER_BY, calls.finalize(req));
      assert.equal(f.result.ok, true, `${p.name}: anyone finalizes once the window closed`);
      mem = await view("membership", [m]);
    }
    if (p.expect === "stalled") {
      assert.equal((await view("request", [req])).status, "stalled");
      assert.equal(mem.refunded, p.feeAtto, "the whole month comes back");
      assert.equal(mem.status, "refunded");
      assert.equal(await mock.balanceOf(VISITOR), start, "the visitor has the fee back");
    } else if (p.expect === "unclear") {
      assert.equal(thread.status, "open", "an unclear reply moves nothing");
      assert.equal(r.result.refunded, "0");
      assert.equal(mem.status, "cancelling");
      assert.equal(mem.held, p.feeAtto, "the fee stays held while the request is open");
      assert.equal(await mock.balanceOf(VISITOR), start - fee);
    } else {
      assert.equal((await view("request", [req])).status, "honoured");
      assert.equal(mem.status, "cancelled");
      assert.equal(mem.refunded, back.toString(), "the unused part went back, rounded down");
      assert.equal(mem.held, (fee - back).toString(), "the used part stays held for the provider");
      assert.equal(await mock.balanceOf(VISITOR), start - fee + back);
    }
    const again = await mock.demoReply(req);
    assert.equal(again.ok, false, "the demo provider replies once");
    await conserved(total, `${p.key} stamped`);
  }
});

test("an honoured period: the used part is collected for the gym once it has ended, and not a second earlier", async () => {
  const total = await world();
  const gym = DEMO_PLANS[0];
  const plan = await demoPlanId(gym.name);
  const fee = BigInt(gym.feeAtto);
  const m = (await send(VISITOR, calls.join(plan, fee))).result.membership;
  mock.advanceClock(90);
  const req = (await send(VISITOR, calls.cancel(m, MESSAGE_CHIPS[0].value))).result.request;
  await finalOf((await mock.demoReply(req)).hash);
  assert.match(refusal(await send(PASSER_BY, calls.collect(m))), new RegExp(`the cancellation ${req} of ${m} is not settled yet`));
  mock.advanceClock(DEMO_APPEAL);
  await send(PASSER_BY, calls.finalize(req));
  const early = await send(PASSER_BY, calls.collect(m));
  assert.match(refusal(early), new RegExp(`the period of ${m} runs for another \\d+ seconds; its fee is held until it ends`));
  mock.advanceClock(DEMO_PERIOD);
  const used = BigInt((await view("membership", [m])).held);
  assert.equal(used, fee - (fee * BigInt(DEMO_PERIOD - 90)) / BigInt(DEMO_PERIOD), "only the used part is held");
  const before = await mock.balanceOf(DEMO_PROVIDER);
  const s = await send(PASSER_BY, calls.collect(m));
  assert.equal(s.result.ok, true);
  assert.equal(s.result.status, "served");
  assert.equal(await mock.balanceOf(DEMO_PROVIDER), before + used, "the gym receives the used part, whoever sends it");
  assert.match(refusal(await send(VISITOR, calls.collect(m))), /was already collected/);
  await conserved(total, "collected");
});

test("silence: the window closes, the demo provider no longer answers, and anyone lapses it", async () => {
  const total = await world();
  const p = DEMO_PLANS[1];
  const plan = await demoPlanId(p.name);
  const start = await mock.balanceOf(VISITOR);
  const j = await send(VISITOR, calls.join(plan, BigInt(p.feeAtto)));
  assert.equal(j.result.ok, true, "a refunded membership is over, so the visitor may join again");
  const c = await send(VISITOR, calls.cancel(j.result.membership, MESSAGE_CHIPS[5].value));
  const req = c.result.request;
  assert.match(refusal(await send(PASSER_BY, calls.lapse(req))), new RegExp(`the provider of ${plan} may still reply to ${req}, for \\d+ seconds`));
  mock.advanceClock(DEMO_WINDOW);
  const late = await mock.demoReply(req);
  assert.equal(late.ok, false);
  assert.match(late.reason, /reply window of .* closed/);
  const s = await send(PASSER_BY, calls.lapse(req));
  assert.equal(s.result.status, "lapsed");
  assert.equal(s.result.refunded, p.feeAtto);
  assert.equal(await mock.balanceOf(VISITOR), start, "the fee came back by rule");
  assert.equal((await view("request", [req])).closed_by, PASSER_BY);
  await conserved(total, "lapsed");
});

test("the refusals a visitor can meet, each with its way out", async () => {
  const total = await world();
  const p = DEMO_PLANS[2];
  const plan = await demoPlanId(p.name);
  const fee = BigInt(p.feeAtto);
  // A join with the wrong fee is refused and everything sent comes back in the same transaction.
  const start = await mock.balanceOf(VISITOR);
  const wrong = await send(VISITOR, calls.join(plan, fee + 1n));
  assert.equal(wrong.result.ok, false);
  assert.equal(wrong.result.returned, String(fee + 1n));
  assert.match(wrong.result.reason, /send exactly the fee of \d+ atto to join P\d+; this one sent \d+/);
  assert.equal(await mock.balanceOf(VISITOR), start);
  // The way out: the exact fee.
  const ok = await send(VISITOR, calls.join(plan, fee));
  assert.equal(ok.result.ok, true);
  const m = ok.result.membership;
  // One live membership per plan.
  const twice = await send(VISITOR, calls.join(plan, fee));
  assert.match(twice.result.reason, new RegExp(`this address already holds ${m} in ${plan}; it may join again once ${m} ends`));
  // The provider may not join its own plan.
  const own = await send(DEMO_PROVIDER, calls.join(plan, fee));
  assert.match(own.result.reason, /may not join it/);
  // Only the member may cancel; a message too short is refused before anything is stored.
  assert.match(refusal(await send(PASSER_BY, calls.cancel(m, MESSAGE_CHIPS[0].value))), new RegExp(`only the member who holds ${m} may cancel it`));
  assert.match(refusal(await send(VISITOR, calls.cancel(m, "bye"))), /the message is 20 to 400 characters; this one is 3/);
  const c = await send(VISITOR, calls.cancel(m, MESSAGE_CHIPS[3].value));
  const req = c.result.request;
  assert.match(refusal(await send(VISITOR, calls.cancel(m, MESSAGE_CHIPS[3].value))), /already has its cancellation/);
  // Only the provider may reply.
  assert.match(refusal(await send(VISITOR, calls.reply(req, REPLY_CHIPS[0].value))), new RegExp(`only the provider of ${plan} may reply to ${req}`));
  const stalled = await finalOf((await mock.demoReply(req)).hash);
  assert.equal(stalled.result.verdict, "stalled");
  assert.match(refusal(await send(DEMO_PROVIDER, calls.reply(req, REPLY_CHIPS[0].value))), new RegExp(`${req} is judged; a reply is taken while the request is open`));
  // Stalled went against the provider: the member may not appeal it, and a refused appeal returns the bond.
  const bond = BigInt(p.bondAtto);
  const before = await mock.balanceOf(VISITOR);
  const wrongSide = await send(VISITOR, calls.appeal(req, "I think this reading was wrong somehow.", bond));
  assert.equal(wrongSide.result.ok, false);
  assert.match(wrongSide.result.reason, /the verdict stalled went against the provider; only the provider may appeal it/);
  assert.equal(wrongSide.result.returned, bond.toString());
  assert.equal(await mock.balanceOf(VISITOR), before, "the bond came back in the same transaction");
  // The demo provider never answers for another provider's plan.
  const foreign = await mock.demoReply("R6");
  assert.equal(foreign.ok, false);
  assert.match(foreign.reason, /not on one of the demo provider's plans/);
  await conserved(total, "refusals");
});

test("the provider desk: replying to its own thread, collecting a served week, and closing a plan", async () => {
  const total = await world();
  const reply = await send(MY_PROVIDER, calls.reply("R6", REPLY_CHIPS[0].value));
  assert.equal(reply.result.verdict, "honoured");
  assert.equal(reply.result.status, "judged", "Stillwater takes appeals: the money waits a day");
  assert.equal(reply.result.membership_status, "cancelling");
  const m8 = await view("membership", ["M8"]);
  assert.equal(m8.collectable, true, "the earlier member's Paperleaf week is over with nothing open");
  const before = await mock.balanceOf(MY_PROVIDER);
  const s = await send(MY_PROVIDER, calls.collect("M8"));
  assert.equal(s.result.collected, m8.fee);
  assert.equal(await mock.balanceOf(MY_PROVIDER), before + BigInt(m8.fee));
  assert.match(refusal(await send(VISITOR, calls.closePlan("P4"))), /only the provider of P4 may close it/);
  const closed = await send(MY_PROVIDER, calls.closePlan("P4"));
  assert.equal(closed.result.status, "closed");
  const late = await send(PASSER_BY, calls.join("P4", (10n ** 18n * 4n) / 10n));
  assert.match(late.result.reason, /P4 is closed and takes no new members/);
  assert.match(refusal(await send(MY_PROVIDER, calls.closePlan("P4"))), /P4 is already closed/);
  const reopened = await send(MY_PROVIDER, calls.openPlan("Stillwater Yoga, unlimited", (10n ** 18n * 4n) / 10n, 30 * 86400, 2 * 86400, 86400, 10n ** 16n));
  assert.equal(reopened.result.ok, true, "a closed plan's name may be opened again");
  assert.match(refusal(await send(MY_PROVIDER, calls.openPlan("Bond too big", 10n ** 17n, 300, 300, 300, 10n ** 17n + 1n))), /the appeal bond is a whole number of atto from \d+ \(0\.01 GEN\) to the fee/);
  assert.match(refusal(await send(MY_PROVIDER, calls.openPlan("Window too short", 10n ** 17n, 300, 300, 299, 10n ** 16n))), /the appeal window is 0 \(no appeals\) or 300 to 604800 seconds/);
  const dup = await send(MY_PROVIDER, calls.openPlan("stillwater yoga, UNLIMITED", 10n ** 17n, 300, 300, 0, 10n ** 16n));
  assert.match(refusal(dup), /this address already runs an open plan named/);
  await conserved(total, "provider desk");
});

test("two unclear replies leave the provider no third, and the window's end gives the member the fee back", async () => {
  const total = await world();
  const before = await view("request", ["R5"]);
  assert.deepEqual(before.verdicts, ["unclear"], "the seeded Brightline thread has one unclear reply");
  const second = await send(OTHER_PROVIDER, calls.reply("R5", REPLY_CHIPS[3].value));
  assert.equal(second.result.verdict, "unclear");
  assert.equal(second.result.status, "open");
  assert.match(refusal(await send(OTHER_PROVIDER, calls.reply("R5", REPLY_CHIPS[0].value))), /R5 has had its 2 replies and neither settled it; once the window closes, lapse\(R5\) gives the member the fee back/);
  mock.advanceClock(3 * 86400);
  const start = await mock.balanceOf(EARLIER_MEMBER);
  const s = await send(EARLIER_MEMBER, calls.lapse("R5"));
  assert.equal(s.result.status, "lapsed");
  assert.equal(await mock.balanceOf(EARLIER_MEMBER), start + BigInt(before.fee));
  await conserved(total, "two unclear, then lapsed");
});

test("FitPulse: an unclear reply, no second one from the demo provider, and the fee back once the window closes", async () => {
  const total = await world();
  const p = DEMO_PLANS.find((x) => x.key === "fitpulse");
  const req = requests.fitpulse;
  assert.deepEqual((await view("request", [req])).verdicts, ["unclear"]);
  const again = await mock.demoReply(req);
  assert.equal(again.ok, false);
  assert.match(again.reason, new RegExp(`already replied to ${req}`));
  mock.advanceClock(DEMO_WINDOW);
  const start = await mock.balanceOf(VISITOR);
  const s = await send(VISITOR, calls.lapse(req));
  assert.equal(s.result.status, "lapsed");
  assert.equal(s.result.refunded, p.feeAtto);
  assert.equal(await mock.balanceOf(VISITOR), start + BigInt(p.feeAtto), "the member has the fee back");
  await conserved(total, "fitpulse lapsed");
});

test("an appeal: the member appeals an honoured stamp with the bond, it is read once, and nothing is appealed twice", async () => {
  const total = await world();
  const gym = DEMO_PLANS[0];
  const plan = await demoPlanId(gym.name);
  const fee = BigInt(gym.feeAtto);
  const bond = BigInt(gym.bondAtto);
  const j = await send(VISITOR, calls.join(plan, fee));
  const m = j.result.membership;
  mock.advanceClock(120);
  const req = (await send(VISITOR, calls.cancel(m, MESSAGE_CHIPS[0].value))).result.request;
  await finalOf((await mock.demoReply(req)).hash);
  const reason = "The reply keeps the membership active to the end of the month, so I still pay for it.";
  // The provider won: it may not appeal. A stranger may not either. A short reason and a wrong bond are refused.
  assert.match((await send(DEMO_PROVIDER, calls.appeal(req, reason, bond))).result.reason, /went against the member; only the member may appeal it/);
  assert.match((await send(PASSER_BY, calls.appeal(req, reason, bond))).result.reason, new RegExp(`only the member or the provider of ${req} may appeal it`));
  assert.match((await send(VISITOR, calls.appeal(req, "too short", bond))).result.reason, /the reason is 20 to 300 characters/);
  assert.match((await send(VISITOR, calls.appeal(req, reason, bond - 1n))).result.reason, /send exactly the bond of \d+ atto to appeal/);
  assert.match(refusal(await send(PASSER_BY, calls.decideAppeal(req))), new RegExp(`${req} is judged; only an appealed request is read again`));
  const before = await mock.balanceOf(VISITOR);
  const a = await send(VISITOR, calls.appeal(req, reason, bond));
  assert.equal(a.result.ok, true);
  assert.equal(a.result.appellant, "member");
  assert.equal(await mock.balanceOf(VISITOR), before - bond, "the bond is held");
  let row = await view("request", [req]);
  assert.equal(row.status, "appealed");
  assert.equal(row.phase, "decide");
  assert.equal(row.appeal.outcome, "pending");
  assert.match((await send(VISITOR, calls.appeal(req, reason, bond))).result.reason, /already appealed reply 1/);
  assert.match(refusal(await send(PASSER_BY, calls.finalize(req))), new RegExp(`${req} is appealed; only a judged request`));
  await conserved(total, "appeal held");
  // Anyone has it read. In the mock the second reading reads the same reply the same way: dismissed.
  const providerBefore = await mock.balanceOf(DEMO_PROVIDER);
  const d = await send(PASSER_BY, calls.decideAppeal(req));
  assert.equal(d.result.outcome, "dismissed");
  assert.equal(d.result.verdict, "honoured");
  assert.equal(d.result.bond_to, DEMO_PROVIDER, "a dismissed bond goes to the other side");
  assert.equal(await mock.balanceOf(DEMO_PROVIDER), providerBefore + bond);
  row = await view("request", [req]);
  assert.equal(row.status, "honoured");
  assert.equal(row.replies[0].appealed, "dismissed");
  assert.equal(row.refunded, row.prorata_member, "the honoured verdict settles at once, pro-rata");
  assert.equal(await mock.balanceOf(VISITOR), before - bond + BigInt(row.prorata_member));
  assert.match((await send(VISITOR, calls.appeal(req, reason, bond))).result.reason, new RegExp(`${req} is honoured and settled; there is no second appeal`));
  const stats = await view("stats", []);
  assert.equal(BigInt(stats.balance), mock.mockContractBalance(), "stats().balance is the contract's balance");
  await conserved(total, "appeal read");
});

test("a plan with no appeals settles in the reply's own transaction and refuses an appeal", async () => {
  const total = await world();
  const opened = await send(MY_PROVIDER, calls.openPlan("Quick box, no appeals", 10n ** 17n, 900, 600, 0, 10n ** 16n));
  const plan = opened.result.plan;
  const m = (await send(VISITOR, calls.join(plan, 10n ** 17n))).result.membership;
  const req = (await send(VISITOR, calls.cancel(m, MESSAGE_CHIPS[0].value))).result.request;
  const r = await send(MY_PROVIDER, calls.reply(req, REPLY_CHIPS[0].value));
  assert.equal(r.result.status, "honoured", "no window: the verdict settles at once");
  assert.equal(r.result.refunded, (10n ** 17n).toString(), "sent at the start: all of it back");
  const refused = await send(VISITOR, calls.appeal(req, "This should not be possible at all.", 10n ** 16n));
  assert.match(refused.result.reason, /is honoured and settled; there is no second appeal|takes no appeals/);
  await conserved(total, "no appeals");
});
