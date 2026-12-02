/* Exit Clause v1 against GenLayer Studio (chain 61999, Studio v0.123, GenVM v0.4), with throwaway accounts. Deploys
 * its own copy.
 *
 *   npm ci                                                  # genlayer-js 2.0.0, pinned by package-lock.json
 *   node tests/on_chain/smoke.mjs                           # the whole run, from a fresh state (about an hour)
 *   RESUME=1 node tests/on_chain/smoke.mjs                  # continue a run that was cut off
 *   STATE=/some/dir/run.json RESUME=1 node tests/on_chain/smoke.mjs   # the same, with the state kept elsewhere
 *
 * Studio v0.123 charges fees: every deploy and write carries the distribution and fee value quoted by
 * estimateTransactionFees(), and every transaction is checked for both its status (FINALIZED) and its execution
 * result (FINISHED_WITH_RETURN, or FINISHED_WITH_ERROR for a refusal). What a transaction cost its sender is read
 * from the transaction's own fee accounting, so every balance is checked to the atto with the sender's own fee
 * taken out.
 *
 * Six generated accounts, known only by their roles: PROVIDER, members A, B, C and D, and a STRANGER.
 *
 *   1  deploy; P1 Ironside Gym (0.5 GEN, 40-minute period, 30-minute reply window, 15-minute appeal window, 0.05
 *      GEN bond) and P2 Northwind Stream (0.3 GEN, 10-minute period, 5-minute reply window, no appeals).
 *   2  A, B and C join the gym, A and B the stream; a wrong-fee join is refunded in the same transaction; a
 *      stranger's cancel and an early collect are refused; A, B and C cancel the gym, A the stream.
 *   3  A is honoured and nothing moves while the appeal window runs; a stranger's appeal and the provider's own are
 *      refused with the bond returned; A appeals with the bond, anyone has it read, and the money moves as the
 *      final verdict says (honoured: the pro-rata part of the fee back to A); a second appeal is refused.
 *   4  B is stalled; finalizing before the window closes is refused.
 *   5  C's reply asks for the key fob back; the side the first verdict went against appeals. If that appeal is not
 *      upheld, D tries a reply that puts the end a month out. The run passes only if one appeal is upheld.
 *   6  the stream request lapses with no reply; B's verdict is finalized after the window; a late appeal is refused.
 *   7  the periods end and every held part of a fee is collected for the provider.
 *   8  stats, rules, the contract's balance (zero), the deployed code byte for byte, and every account's net
 *      movement checked against the receipts, its own bonds included, less its own fees.
 *
 * Every refusal is a signed transaction. Balances are read after finalisation, because a transfer lands at
 * FINALIZED, not at ACCEPTED. A round no majority carried stores nothing and is sent again. Every step is saved as
 * it is made, so a run cut off part way continues without sending anything twice.
 */
import { createClient, createAccount, generatePrivateKey } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";


const RPC = "https://studio.genlayer.com/api";
const STATE = process.env.STATE || join(tmpdir(), "exit-clause-smoke-state.json");
const RECORD = process.env.RECORD || STATE.replace(/\.json$/, "") + "-record.json";
const FILE = new URL("../../contracts/exit_clause.py", import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 19);
const rpc = async (m, p) => {
  let last;
  for (let i = 0; i < 90; i++) {
    try {
      const r = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: m, params: p }) });
      const j = await r.json();
      if (j.error && (j.error.code === -32029 || j.error.code === -32429 || r.status === 429)) { await sleep(((j.error.data?.retry_after_seconds) || 20) * 1000); continue; }
      if (j.error) { last = new Error(m + ": " + JSON.stringify(j.error).slice(0, 200)); await sleep(6000); continue; }
      return j.result;
    } catch (e) { last = e; await sleep(4000); }
  }
  throw last;
};
let pass = 0, fail = 0;
const ok = (n, c, d = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${d ? "  - " + d : ""}`); return !!c; };
const GEN = 10n ** 18n, MILLI = GEN / 1000n;
const tally = (v) => `${v.agree} agree, ${v.disagree} disagree, ${v.idle} idle`;
const sha = (b) => createHash("sha256").update(b).digest("hex");
const need = (v, what) => { if (!v) { console.log(`stopping: ${what} was not in the receipt; nothing is assumed`); process.exit(2); } return v; };

// ---------- state: keys, addresses and every step already made survive a cut-off run ----------
const st = existsSync(STATE) && process.env.RESUME ? JSON.parse(readFileSync(STATE, "utf8")) : {};
st.keys = st.keys || {}; st.steps = st.steps || {}; st.views = st.views || {}; st.order = st.order || []; st.ids = st.ids || {}; st.when = st.when || {}; st.fees = st.fees || {};
const SOURCE_SHA = sha(readFileSync(FILE));
if (st.source_sha256 && st.source_sha256 !== SOURCE_SHA) {
  console.log(`the state file ${STATE} belongs to a run of another contract file; start a fresh run without RESUME, or name another STATE`);
  process.exit(2);
}
st.source_sha256 = SOURCE_SHA;
const save = () => {
  writeFileSync(STATE, JSON.stringify(st, null, 1));
  const { keys, ...shown } = st;     // the record carries no key
  writeFileSync(RECORD, JSON.stringify(shown, null, 1));
};
const ROLES = {
  provider: "runs Ironside Gym and Northwind Stream; replies to cancellations, appeals a verdict it lost",
  memberA: "joins the gym and the stream; cancels both, appeals the verdict on the gym",
  memberB: "joins the gym and the stream; cancels the gym and is stalled",
  memberC: "joins the gym and cancels; the reply asks for the key fob back",
  memberD: "joins the gym only if C's appeal was not upheld; the reply puts the end a month out",
  stranger: "holds nothing; tries what it may not, lapses, finalizes and collects for others",
};
for (const k of Object.keys(ROLES)) st.keys[k] = st.keys[k] || generatePrivateKey();
const acct = {}, client = {};
for (const k of Object.keys(ROLES)) { acct[k] = createAccount(st.keys[k]); client[k] = createClient({ chain: studionet, account: acct[k] }); }
const rd = createClient({ chain: studionet });
st.accounts = Object.fromEntries(Object.keys(ROLES).map((k) => [k, acct[k].address]));
const low = (a) => String(a).toLowerCase();
save();

const balance = async (a) => BigInt(await rpc("eth_getBalance", [a, "latest"]) || "0x0");
const nonceOf = async (a) => Number(BigInt(await rpc("eth_getTransactionCount", [a, "latest"]) || "0x0"));
const fundOnce = async (k, whole) => {
  st.funded = st.funded || {};
  if (st.funded[k]) return;
  await rpc("sim_fundAccount", { account_address: acct[k].address, amount: whole * 1e18 });   // checksummed; amount in atto, as a number
  for (let i = 0; i < 20 && (await balance(acct[k].address)) === 0n; i++) await sleep(3000);
  st.funded[k] = String(await balance(acct[k].address)); save();
};

// ---------- fees: quoted before every transaction, and read back from every transaction ----------
// estimateTransactionFeesForWrite answers "fee below_minimum" on Studio; the generic quote works. The leader and
// validator time-unit allocations are raised to the policy's maximum so the invoice's two model calls fit; the
// unused deposit comes back when the transaction is finalized.
const quote = async (who) => {
  for (let i = 0; ; i++) {
    try {
      const q = await client[who].estimateTransactionFees({ leaderTimeunitsAllocation: 600n, validatorTimeunitsAllocation: 600n });
      if (!q?.policy?.enabled || !q?.distribution || !(q.feeValue > 0n)) throw new Error("no usable fee quote");
      return { distribution: q.distribution, feeValue: q.feeValue };
    } catch (e) { if (i >= 8) throw e; await sleep(10000); }
  }
};
const feeOf = async (tx) => {
  for (let i = 0; i < 30; i++) {
    const t = await rpc("eth_getTransactionByHash", [tx]);
    const fa = t?.data?.fee_accounting;
    if (fa && fa.status === "settled" && fa.paid_fee_value !== undefined) return BigInt(fa.paid_fee_value) - BigInt(fa.total_refunded || 0);
    await sleep(4000);
  }
  return null;
};
const addFee = (who, fee) => { st.fees[who] = String(BigInt(st.fees[who] || "0") + (fee ?? 0n)); };

// ---------- transactions ----------
const errText = (e) => String(e?.details || e?.shortMessage || e?.cause?.message || e?.message || e);
// A request the network refused or never received is made again. When the failure is ambiguous the
// sender's nonce says whether the transaction landed after all, and its hash is read back, so nothing is
// ever sent twice.
const sendRaw = async (who, what, make) => {
  const addr = acct[who].address;
  for (let i = 0; ; i++) {
    const n0 = await nonceOf(addr);
    try { return await make(); } catch (e) {
      if (i >= 8) throw e;
      console.log(`      ${what} was not taken (${errText(e).slice(0, 70)}); looking again in 20s`);
      await sleep(20000);
      if ((await nonceOf(addr)) > n0) {
        const list = await rpc("sim_getTransactionsForAddress", [addr]);
        const hit = (list || []).find((t) => low(t.from_address) === low(addr) && Number(t.nonce) === n0);
        if (hit?.hash) return hit.hash;
        throw new Error(what + " landed but its hash could not be read back");
      }
    }
  }
};
const countVotes = (t) => { let a = 0, d = 0, idl = 0; for (const k in (t.consensus_data?.votes || {})) { const v = t.consensus_data.votes[k]; if (v === "agree") a++; else if (v === "disagree") d++; else idl++; } return { agree: a, disagree: d, idle: idl }; };
const wait = async (tx) => {
  let stuck = 0;
  for (let i = 0; i < 900; i++) {
    await sleep(4000);
    const t = await rpc("eth_getTransactionByHash", [tx]);
    if (t?.status === "FINALIZED") {
      const lr = t.consensus_data?.leader_receipt, one = Array.isArray(lr) ? lr[0] : lr;
      let msg = "";
      try { msg = Buffer.from(one.result, "base64").toString("utf8").replace(/[^\x20-\x7e]/g, " ").trim(); } catch (e) {}
      const v = countVotes(t);
      return { tx, msg, status: t.status, exec: t.txExecutionResultName || "", leader: one?.execution_result || "", result: t.result_name || "", votes: v, applied: t.result_name === "MAJORITY_AGREE" || v.agree * 2 > v.agree + v.disagree + v.idle, address: t.data?.contract_address || t.to_address || "" };
    }
    // a round no majority carried is final as it stands once it has been left alone for ten minutes
    if (t?.status === "UNDETERMINED" && (stuck = stuck + 1) > 150) return { tx, msg: "UNDETERMINED", status: t.status, exec: "", leader: "", result: "", votes: countVotes(t), applied: false, address: "" };
    if (t?.status === "CANCELED") return { tx, msg: "CANCELED", status: t.status, exec: "", leader: "", result: "", votes: { agree: 0, disagree: 0, idle: 0 }, applied: false, address: "" };
    if (i > 0 && i % 75 === 0) console.log(`      [${stamp()}] still ${t?.status || "unknown"} after ${Math.round(i * 4 / 60)} minutes: ${tx}`);
  }
  return { tx, msg: "TIMEOUT", status: "TIMEOUT", exec: "", leader: "", result: "", votes: { agree: 0, disagree: 0, idle: 0 }, applied: false, address: "" };
};
const jsonOf = (msg) => { const b = String(msg).indexOf("{"); if (b === -1) return null; try { return JSON.parse(String(msg).slice(b)); } catch (e) { return null; } };
const settle = async (a, before, want) => { for (let i = 0; i < 45; i++) { const b = await balance(a); if (b - before === want) return b; await sleep(4000); } return await balance(a); };

// One step: a signed transaction with quoted fees, its status, execution result and tally, what it returned, what
// it cost its sender, and the balances it moved. opt.watch names the roles whose balances are read before and
// after, opt.expect the change each should show apart from the sender's own fee (a table, or a function of what
// the call returned), and opt.again how long to wait before sending a refused step again. The delta recorded
// for the sender has that step's fees added back, so it is the movement of value alone.
const call = async (id, who, fn, args = [], opt = {}) => {
  if (!st.steps[id]) { st.steps[id] = { id, who, fn, args: args.map(String), value: String(opt.value || 0n), tries: [] }; st.order.push(id); }
  const rec = st.steps[id];
  if (!rec.done) {
    if (!rec.before) { rec.before = {}; for (const k of opt.watch || []) rec.before[k] = String(await balance(acct[k].address)); save(); }
    for (;;) {
      if (!rec.pending) { const fees = await quote(who); rec.pending = await sendRaw(who, fn, () => client[who].writeContract({ address: need(st.contract, "the contract address"), functionName: fn, args, fees, ...(opt.value ? { value: opt.value } : {}) })); save(); }
      const r = await wait(rec.pending);
      const fee = await feeOf(r.tx);
      addFee(who, fee);
      rec.tries.push({ tx: r.tx, status: r.status, exec: r.exec, leader: r.leader, result: r.result, votes: r.votes, applied: r.applied, fee: fee === null ? null : String(fee), msg: r.msg });
      rec.pending = null; save();
      console.log(`      [${stamp()}] ${who.toUpperCase()} ${fn}(${args.map((x) => String(x).slice(0, 22)).join(", ")})${opt.value ? " +" + Number(opt.value) / 1e18 + " GEN" : ""}  ${r.tx}  ${r.status} ${r.exec}  ${tally(r.votes)}  fee ${fee}`);
      if (r.msg === "TIMEOUT" || rec.tries.length >= 4) break;
      if (!r.applied) { console.log("      the validators did not carry that round (" + tally(r.votes) + "), so nothing was stored; sending it again"); continue; }
      const again = opt.again ? opt.again(r) : 0;
      if (again > 0) { console.log(`      not yet; waiting ${Math.round(again / 1000)} s and sending it again`); await sleep(again); continue; }
      break;
    }
    const last = rec.tries[rec.tries.length - 1];
    const expect = typeof opt.expect === "function" ? opt.expect(jsonOf(last.msg)) : opt.expect;
    rec.after = {}; rec.delta = {};
    const spent = rec.tries.reduce((n, t) => n + BigInt(t.fee || "0"), 0n);
    rec.fee = String(spent);
    for (const k of opt.watch || []) {
      const before = BigInt(rec.before[k]);
      const own = k === who ? spent : 0n;
      const want = expect && expect[k] !== undefined ? BigInt(expect[k]) - own : null;
      const now = want === null ? await balance(acct[k].address) : await settle(acct[k].address, before, want);
      rec.after[k] = String(now); rec.delta[k] = String(now - before + own);
    }
    rec.done = true; save();
  }
  const last = rec.tries[rec.tries.length - 1];
  return { ...last, j: jsonOf(last.msg), tries: rec.tries, delta: rec.delta || {} };
};
const fine = (r) => r.status === "FINALIZED" && r.exec === "FINISHED_WITH_RETURN";
const refused = (r, words) => r.status === "FINALIZED" && r.exec === "FINISHED_WITH_ERROR" && r.msg.includes(words);
const moved = (r, k, want) => r.delta[k] === String(want);
const votes = (r) => r.tries.map((t) => tally(t.votes)).join(", then ");

const deploy = async (id, who) => {
  if (!st.steps[id]) { st.steps[id] = { id, who, fn: "deploy contracts/exit_clause.py", args: [], value: "0", tries: [] }; st.order.push(id); }
  const rec = st.steps[id];
  if (!rec.done) {
    const code = readFileSync(FILE);
    for (;;) {
      if (!rec.pending) { const fees = await quote(who); rec.pending = await sendRaw(who, "deploy", () => client[who].deployContract({ code: code.toString("utf8"), args: [], leaderOnly: false, fees })); save(); }
      const r = await wait(rec.pending);
      const fee = await feeOf(r.tx);
      addFee(who, fee);
      rec.tries.push({ tx: r.tx, status: r.status, exec: r.exec, leader: r.leader, result: r.result, votes: r.votes, applied: r.applied, fee: fee === null ? null : String(fee), msg: r.msg.slice(0, 300) });
      rec.address = r.address; rec.pending = null; save();
      console.log(`      [${stamp()}] ${who.toUpperCase()} deploy  ${r.tx}  ${r.status} ${r.exec}  ${tally(r.votes)}  fee ${fee}  ${r.address}`);
      if (r.applied || r.msg === "TIMEOUT" || rec.tries.length >= 3) break;
    }
    rec.done = true; save();
  }
  return need(rec.address, "the address of the deployed contract");
};

// ---------- reads: paced, and made again on a 429 instead of failing ----------
let lastRead = 0;
const read = async (fn, args = []) => {
  for (let i = 0; i < 30; i++) {
    const gap = 3500 - (Date.now() - lastRead);
    if (gap > 0) await sleep(gap);
    lastRead = Date.now();
    try { return JSON.parse(String(await rd.readContract({ address: st.contract, functionName: fn, args }))); } catch (e) {
      if (i === 29) return { error: "VIEW ERROR " + fn + ": " + errText(e).slice(0, 100) };
      await sleep(/rate|429|limit/i.test(errText(e)) ? 25000 : 10000);
    }
  }
};
// a view read once for a check is kept with the run, so a continued run checks what was seen then
const seen = async (id, fn, args = []) => { if (!st.views[id]) { st.views[id] = { fn, args, when: stamp(), out: await read(fn, args) }; save(); } return st.views[id].out; };
// the chain's own clock: the stats view reports the message clock as `now`, and this machine's clock stands in
// only when a read carries none
const chainNow = async () => { const s = await read("stats", []); return Number(s.now > 0 ? s.now : Math.floor(Date.now() / 1000)); };
// an instant fixed once, the first time a step needs it, so a continued run sends the same arguments
const fixed = async (id, ahead) => { if (!st.when[id]) { st.when[id] = (await chainNow()) + ahead; save(); } return st.when[id]; };
// wait, by the chain's own clock, until an instant has passed
const untilPast = async (instant, what) => {
  for (let i = 0; i < 40; i++) {
    const left = Number(instant) - (await chainNow());
    if (left < -10) return;
    console.log(`      [${stamp()}] waiting ${left + 20} s, by the chain clock, for ${what}`);
    await sleep((left + 20) * 1000);
  }
};
const notYet = (r) => { const m = /open for another (\d+) seconds/.exec(r.msg); return r.exec === "FINISHED_WITH_ERROR" && m ? (Number(m[1]) + 15) * 1000 : 0; };


// ---------- the demonstration ----------
// The suite reads these out of this file and checks they are the texts it judges.
const GYM = "Ironside Gym, monthly";
const STREAM = "Northwind Stream, premium";
const MSG_A = "Please cancel my Ironside Gym membership at the end of this month. Thank you.";
const MSG_B = "I would like to cancel my membership, please. I am moving to another city next month.";
const MSG_C = "Please cancel my membership. I no longer have time to train.";
const MSG_D = "Please cancel my membership at the end of this period. Thank you.";
const MSG_STREAM = "Please cancel my Northwind Stream premium plan. I will not need it after this month.";
const CONFIRM = "Your membership is cancelled and ends when this month ends. No further payments will be taken.";
const STALL = "We're sorry to see you go! To cancel, please call our member line on weekdays between 9 and 5 so we can confirm your identity.";
const FOB = "Your membership is cancelled and ends with this month. Please drop your key fob at the front desk when you are next in.";
const NOTICE = "Your cancellation is confirmed. Under our terms it takes effect at the end of next month, after one full month of notice.";
const REASON_A = "The reply does not say the payments stop at once, so I still have to chase the billing myself.";
const REASONS = {
  // the reason the side that lost writes, by the case and by who lost
  C: { provider: "The reply confirms the cancellation outright; returning the fob is a request that nothing waits on.",
       member: "The reply asks me to come to the front desk, and the rule says no visit may be required." },
  D: { provider: "The reply confirms the cancellation itself; the notice period only sets the date it takes effect.",
       member: "The reply puts the end at the end of next month, beyond the current period, which the rule does not allow." },
};
const FEE1 = 500n * MILLI, FEE2 = 300n * MILLI, BOND1 = 50n * MILLI, BOND2 = 10n * MILLI;
const PERIOD1 = 2400, WINDOW1 = 1800, APPEAL1 = 900, PERIOD2 = 600, WINDOW2 = 300;
const prorata = (fee, start, end, sent) => { const period = BigInt(end - start); let unused = BigInt(end - sent); if (unused < 0n) unused = 0n; if (unused > period) unused = period; return period > 0n ? (fee * unused) / period : 0n; };
st.reqRole = st.reqRole || {};
const roleOf = (address) => Object.keys(ROLES).find((k) => low(st.accounts[k]) === low(address)) || "";

for (const [k, gen] of [["provider", 2], ["memberA", 2], ["memberB", 2], ["memberC", 2], ["memberD", 2], ["stranger", 2]]) await fundOnce(k, gen);
if (!st.start) { st.start = {}; for (const k of Object.keys(ROLES)) st.start[k] = String(await balance(acct[k].address)); st.started = new Date().toISOString(); save(); }
console.log(`[${stamp()}] ${Object.keys(ROLES).map((k) => k.toUpperCase().padEnd(9) + " " + st.accounts[k] + "  " + ROLES[k]).join("\n           ")}\n           state ${STATE}`);

// ================================================================ 1
console.log(`\n[${stamp()}] ---- 1: deploy, and two plans`);
st.contract = st.contract || await deploy("deploy", "provider");
save();
console.log(`      Exit Clause at ${st.contract}`);
{
  const dep = st.steps.deploy.tries.at(-1);
  ok(`PROVIDER deploys contracts/exit_clause.py (GenVM v0.4) with quoted fees: ${dep.status}, ${dep.exec}`, fine(dep) && /^0x[0-9a-fA-F]{40}$/.test(st.contract), `${tally(dep.votes)}  fee ${dep.fee}`);
  const p1 = await call("openP1", "provider", "open_plan", [GYM, String(FEE1), PERIOD1, WINDOW1, APPEAL1, String(BOND1)]);
  ok("PROVIDER opens P1, Ironside Gym: 0.5 GEN a 40-minute period, a 30-minute reply window, a 15-minute appeal window, a 0.05 GEN bond", fine(p1) && p1.j?.plan === "P1" && p1.j?.appeal_window === APPEAL1 && p1.j?.bond === String(BOND1), p1.msg.slice(0, 160));
  const p2 = await call("openP2", "provider", "open_plan", [STREAM, String(FEE2), PERIOD2, WINDOW2, 0, String(BOND2)]);
  ok("PROVIDER opens P2, Northwind Stream: 0.3 GEN a 10-minute period, a 5-minute reply window, no appeals", fine(p2) && p2.j?.plan === "P2" && p2.j?.appeal_window === 0, p2.msg.slice(0, 160));
}

// ================================================================ 2
console.log(`\n[${stamp()}] ---- 2: joins, refusals, cancellations`);
{
  for (const who of ["memberA", "memberB", "memberC"]) {
    const j = await call("join1" + who, who, "join", ["P1"], { value: FEE1, watch: [who], expect: { [who]: -FEE1 } });
    st.ids["M1" + who] = j.j?.membership; save();
    ok(`${who.toUpperCase()} joins P1 with exactly 0.5 GEN; the contract holds it`, fine(j) && j.j?.ok === true && moved(j, who, -FEE1), `${j.j?.membership}  ${votes(j)}`);
  }
  const wrong = await call("joinWrong", "stranger", "join", ["P1"], { value: 250n * MILLI, watch: ["stranger"], expect: { stranger: 0n } });
  ok("STRANGER joins P1 with 0.25 GEN: refused, ok:false, and the 0.25 GEN came back in the same transaction", fine(wrong) && wrong.j?.ok === false && wrong.j?.returned === String(250n * MILLI) && moved(wrong, "stranger", 0n), wrong.msg.slice(0, 140));
  for (const who of ["memberA", "memberB"]) {
    const j = await call("join2" + who, who, "join", ["P2"], { value: FEE2, watch: [who], expect: { [who]: -FEE2 } });
    st.ids["M2" + who] = j.j?.membership; save();
    ok(`${who.toUpperCase()} joins P2 with exactly 0.3 GEN`, fine(j) && j.j?.ok === true && moved(j, who, -FEE2), `${j.j?.membership}`);
  }
  const sc = await call("strangerCancel", "stranger", "cancel", [st.ids.M1memberA, MSG_B]);
  ok("STRANGER cancels A's gym membership: refused, only the member may", refused(sc, "only the member who holds"), sc.msg.slice(0, 120));
  const early = await call("collectEarly", "provider", "collect", [st.ids.M1memberA]);
  ok("PROVIDER collects A's gym fee while the period runs: refused", refused(early, "runs for another"), early.msg.slice(0, 120));
  for (const [who, mid, msg, key] of [["memberA", "M1memberA", MSG_A, "RA"], ["memberB", "M1memberB", MSG_B, "RB"], ["memberC", "M1memberC", MSG_C, "RC"], ["memberA", "M2memberA", MSG_STREAM, "RS"]]) {
    const c = await call("cancel" + key, who, "cancel", [st.ids[mid], msg]);
    st.ids[key] = c.j?.request; st.reqRole[c.j?.request] = who; save();
    ok(`${who.toUpperCase()} cancels ${st.ids[mid]}: request ${c.j?.request}, the reply window starts; the pro-rata quote is ${Number(BigInt(c.j?.prorata_member || 0)) / 1e18} GEN back if honoured`, fine(c) && c.j?.ok === true && BigInt(c.j?.prorata_member) + BigInt(c.j?.prorata_provider) === (key === "RS" ? FEE2 : FEE1), c.msg.slice(0, 160));
  }
  const sr = await call("strangerReply", "stranger", "reply", [st.ids.RA, CONFIRM]);
  ok("STRANGER replies to A's cancellation: refused, only the provider may", refused(sr, "only the provider of P1 may reply"), sr.msg.slice(0, 120));
}

// a reply judged, then the request read back
const reqView = async (id, rid) => seen(id, "request", [rid]);

// ================================================================ 3
console.log(`\n[${stamp()}] ---- 3: A is honoured, appeals, and the appeal is dismissed`);
{
  const r = await call("replyA", "provider", "reply", [st.ids.RA, CONFIRM], { watch: ["memberA"], expect: { memberA: 0n } });
  ok("PROVIDER replies to A with a clean confirmation: honoured (YN), and NOTHING moves while the 15-minute appeal window runs", fine(r) && r.j?.verdict === "honoured" && r.j?.mask === "YN" && r.j?.status === "judged" && moved(r, "memberA", 0n), `${votes(r)}  ${r.msg.slice(0, 160)}`);
  const sa = await call("strangerAppeal", "stranger", "appeal", [st.ids.RA, REASON_A], { value: BOND1, watch: ["stranger"], expect: { stranger: 0n } });
  ok("STRANGER appeals A's verdict with a 0.05 GEN bond: refused, ok:false, and the bond came back in the same transaction", fine(sa) && sa.j?.ok === false && sa.j?.reason?.includes("only the member or the provider") && moved(sa, "stranger", 0n), sa.msg.slice(0, 140));
  const pa = await call("providerAppealA", "provider", "appeal", [st.ids.RA, REASON_A], { value: BOND1, watch: ["provider"], expect: { provider: 0n } });
  ok("PROVIDER appeals the honoured verdict it won: refused, only the side it went against may appeal", fine(pa) && pa.j?.ok === false && pa.j?.reason?.includes("only the member may appeal") && moved(pa, "provider", 0n), pa.msg.slice(0, 140));
  const a = await call("appealA", "memberA", "appeal", [st.ids.RA, REASON_A], { value: BOND1, watch: ["memberA"], expect: { memberA: -BOND1 } });
  ok("A appeals the honoured verdict with exactly the 0.05 GEN bond and a short reason; no model runs, the request is frozen", fine(a) && a.j?.ok === true && a.j?.appellant === "member" && a.j?.status === "appealed" && moved(a, "memberA", -BOND1), a.msg.slice(0, 160));
  const d = await call("decideA", "stranger", "decide_appeal", [st.ids.RA], { watch: ["memberA", "provider"], expect: (j) => ({ memberA: BigInt(j?.refunded || "0") + (j?.bond_to === low(st.accounts.memberA) ? BOND1 : 0n), provider: j?.bond_to === low(st.accounts.provider) ? BOND1 : 0n }) });
  const v = await reqView("viewRA", st.ids.RA);
  const back = prorata(FEE1, v.start, v.end, v.sent_at);
  ok(`STRANGER has the appeal read: the second reading (REASON added, both orders) is ${d.j?.appeal_verdict} (${d.j?.mask}), so the appeal is ${d.j?.outcome}`, fine(d) && ["upheld", "dismissed"].includes(d.j?.outcome), `${votes(d)}  ${d.msg.slice(0, 200)}`);
  if (d.j?.outcome === "dismissed") {
    ok("dismissed: A's 0.05 GEN bond went to the PROVIDER, and the honoured verdict settled in the same transaction", d.j?.bond_to === low(st.accounts.provider) && moved(d, "provider", BOND1), JSON.stringify(d.delta));
  }
  ok(`honoured settles with the pro-rata refund: A got back ${Number(back) / 1e18} GEN, fee * (end - sent_at) / period rounded down (${v.end - v.sent_at} of ${v.end - v.start} seconds unused); the rest stays held for the provider until the period ends`, d.j?.verdict !== "honoured" || (d.j?.refunded === String(back) && v.refunded === String(back) && v.held === String(FEE1 - back) && BigInt(v.prorata_member) + BigInt(v.prorata_provider) === FEE1), `refunded ${d.j?.refunded}  held ${v.held}`);
  const again = await call("appealAgainA", "memberA", "appeal", [st.ids.RA, REASON_A], { value: BOND1, watch: ["memberA"], expect: { memberA: 0n } });
  ok("A appeals the same request again: refused, there is no second appeal, and the bond came back", fine(again) && again.j?.ok === false && again.j?.reason?.includes("no second appeal") && moved(again, "memberA", 0n), again.msg.slice(0, 140));
}

// ================================================================ 4
console.log(`\n[${stamp()}] ---- 4: B is stalled, nobody appeals, the money waits for the window`);
{
  const r = await call("replyB", "provider", "reply", [st.ids.RB, STALL], { watch: ["memberB"], expect: { memberB: 0n } });
  ok("PROVIDER replies to B asking for a phone call: stalled (NY); the 0.5 GEN stays held while the provider may appeal", fine(r) && r.j?.verdict === "stalled" && r.j?.mask === "NY" && r.j?.status === "judged" && moved(r, "memberB", 0n), `${votes(r)}  ${r.msg.slice(0, 160)}`);
  st.when.finalB = st.when.finalB || Number(r.j?.appeal_until || 0); save();
  const f = await call("finalizeEarlyB", "stranger", "finalize", [st.ids.RB]);
  ok("STRANGER finalizes B before the appeal window closes: refused, the money is held until it closes", refused(f, "runs for another"), f.msg.slice(0, 140));
}

// ================================================================ 5
// One upheld appeal: C's reply asks for the key fob back. Whichever way the first reading goes, the side it went
// against appeals with the reason that side would write. If the second reading leaves the first verdict, D tries a
// reply that puts the end a month out. Both are recorded as they fell.
const upheldCase = async (key, who, mid, reply, msg) => {
  // section 2 already cancelled C's membership and saved the request as "RC"; D cancels here, as "RD"
  const rk = "R" + key;
  if (!st.ids[rk]) {
    if (!st.ids[mid]) {
      const j = await call("join1" + who, who, "join", ["P1"], { value: FEE1, watch: [who], expect: { [who]: -FEE1 } });
      st.ids[mid] = j.j?.membership; save();
      ok(`${who.toUpperCase()} joins P1 with exactly 0.5 GEN`, fine(j) && j.j?.ok === true, j.j?.membership);
    }
    const c = await call("cancel" + key, who, "cancel", [st.ids[mid], msg]);
    st.ids[rk] = c.j?.request; st.reqRole[c.j?.request] = who; save();
    ok(`${who.toUpperCase()} cancels ${st.ids[mid]}: request ${c.j?.request}`, fine(c) && c.j?.ok === true, c.msg.slice(0, 120));
  }
  const rid = st.ids[rk];
  const r = await call("reply" + key, "provider", "reply", [rid, reply], { watch: [who], expect: { [who]: 0n } });
  const first = r.j?.verdict;
  ok(`PROVIDER replies to ${who.toUpperCase()}: "${reply.slice(0, 60)}...": ${first} (${r.j?.mask}); nothing moves yet`, fine(r) && ["honoured", "stalled", "unclear"].includes(first) && moved(r, who, 0n), `${votes(r)}  ${r.msg.slice(0, 160)}`);
  const side = first === "honoured" ? "member" : "provider";
  const appellant = side === "member" ? who : "provider";
  const a = await call("appeal" + key, appellant, "appeal", [rid, REASONS[key][side]], { value: BOND1, watch: [appellant], expect: { [appellant]: -BOND1 } });
  ok(`${appellant.toUpperCase()}, the side the ${first} verdict went against, appeals with the 0.05 GEN bond: "${REASONS[key][side].slice(0, 70)}..."`, fine(a) && a.j?.ok === true && a.j?.appellant === side, a.msg.slice(0, 140));
  const d = await call("decide" + key, "stranger", "decide_appeal", [rid], { watch: [who, "provider"], expect: (j) => {
    const toWho = BigInt(j?.refunded || "0") + (j?.bond_to === low(st.accounts[who]) ? BigInt(j?.bond || "0") : 0n);
    return { [who]: toWho, provider: j?.bond_to === low(st.accounts.provider) ? BigInt(j?.bond || "0") : 0n };
  } });
  ok(`STRANGER has ${rid}'s appeal read: ${d.j?.appeal_verdict} (${d.j?.mask}), ${d.j?.outcome}; the bond went to ${roleOf(d.j?.bond_to).toUpperCase()}, the request is ${d.j?.status}`, fine(d) && ["upheld", "dismissed"].includes(d.j?.outcome) && d.j?.bond_to === low(st.accounts[d.j?.outcome === "upheld" ? appellant : (appellant === "provider" ? who : "provider")]), `${votes(d)}  ${d.msg.slice(0, 220)}`);
  return d.j?.outcome;
};
console.log(`\n[${stamp()}] ---- 5: an appeal that is upheld`);
{
  let outcome = await upheldCase("C", "memberC", "M1memberC", FOB, MSG_C);
  st.upheld = outcome === "upheld" ? "C" : st.upheld; save();
  if (outcome !== "upheld") {
    console.log("      C's appeal was not upheld; D tries the month-of-notice reply");
    outcome = await upheldCase("D", "memberD", "M1memberD", NOTICE, MSG_D);
    st.upheld = outcome === "upheld" ? "D" : ""; save();
  }
  ok("one appeal in this run was UPHELD: the appellant's bond came back and the money moved as the second reading said", !!st.upheld, `case ${st.upheld || "none"}`);
}

// ================================================================ 6
console.log(`\n[${stamp()}] ---- 6: the stream lapses with no reply; B's stalled verdict is finalized`);
{
  const sentS = (await seen("viewRSsent", "request", [st.ids.RS])).deadline;
  await untilPast(sentS, "the stream's reply window to close");
  const l = await call("lapseS", "stranger", "lapse", [st.ids.RS], { watch: ["memberA"], expect: { memberA: FEE2 } });
  ok("STRANGER lapses A's stream request after the window: the 0.3 GEN goes back to A by rule, no model asked", fine(l) && l.j?.status === "lapsed" && l.j?.refunded === String(FEE2) && moved(l, "memberA", FEE2), `${votes(l)}  ${l.msg.slice(0, 120)}`);
  await untilPast(st.when.finalB, "B's appeal window to close");
  const f = await call("finalizeB", "stranger", "finalize", [st.ids.RB], { watch: ["memberB"], expect: { memberB: FEE1 } });
  ok("STRANGER finalizes B once the appeal window closed with no appeal: the whole 0.5 GEN goes back to B", fine(f) && f.j?.status === "stalled" && f.j?.refunded === String(FEE1) && moved(f, "memberB", FEE1), `${votes(f)}  ${f.msg.slice(0, 120)}`);
  const late = await call("appealLateB", "provider", "appeal", [st.ids.RB, REASONS.C.provider], { value: BOND1, watch: ["provider"], expect: { provider: 0n } });
  ok("PROVIDER appeals B's verdict after it settled: refused, and the bond came back", fine(late) && late.j?.ok === false && moved(late, "provider", 0n), late.msg.slice(0, 140));
}

// ================================================================ 7
console.log(`\n[${stamp()}] ---- 7: the periods end and the provider is paid`);
{
  const mB2 = await seen("viewMB2", "membership", [st.ids.M2memberB]);
  await untilPast(mB2.end, "B's stream period to end");
  const cB = await call("collectB2", "stranger", "collect", [st.ids.M2memberB], { watch: ["provider"], expect: { provider: FEE2 } });
  ok("STRANGER collects B's stream period, never cancelled: the 0.3 GEN goes to the PROVIDER", fine(cB) && cB.j?.collected === String(FEE2) && moved(cB, "provider", FEE2), cB.msg.slice(0, 120));
  for (const who of ["memberA", "memberC", "memberD"]) {
    const mid = st.ids["M1" + who];
    if (!mid) continue;
    const m = await read("membership", [mid]);
    if (m.held === "0" && st.steps["collect" + who]?.done) continue;
    if (m.held === "0") { ok(`${who.toUpperCase()}'s gym membership ${mid} holds nothing (${m.status}); nothing to collect`, m.status === "refunded", m.status); continue; }
    await untilPast(m.end, `${mid}'s period to end`);
    const c = await call("collect" + who, "stranger", "collect", [mid], { watch: ["provider"], expect: { provider: BigInt(m.held) } });
    ok(`STRANGER collects ${mid} after its period: the used part, ${Number(BigInt(m.held)) / 1e18} GEN, goes to the PROVIDER`, fine(c) && c.j?.collected === m.held && moved(c, "provider", BigInt(m.held)), c.msg.slice(0, 120));
  }
}

// ================================================================ 8
console.log(`\n[${stamp()}] ---- 8: the views, the code, and the money`);
{
  const stats = await seen("stats", "stats", []);
  ok(`stats(): ${stats.requests} requests, ${stats.honoured} honoured, ${stats.stalled} stalled, ${stats.lapsed} lapsed, ${stats.appeals} appeals (${stats.upheld} upheld, ${stats.dismissed} dismissed); nothing held and no bond held`, stats.held === "0" && stats.bonds_held === "0" && stats.balance === "0" && stats.appeals >= 2 && stats.upheld >= 1 && stats.dismissed >= 1 && stats.lapsed === 1, JSON.stringify(stats));
  const rules = await seen("rules", "rules", []);
  ok("rules(): the rule word for word, the appeal askings with REASON, the pro-rata formula", String(rules.rule).startsWith("A cancellation is honoured when the reply itself confirms it") && rules.appeal_askings?.length === 2 && String(rules.prorata).includes("rounded down"), Object.keys(rules).join(","));
  const cb = await balance(st.contract);
  ok("the contract's own balance is zero: every fee, part of a fee and bond went where its row says", cb === 0n, String(cb));

  const bytes = readFileSync(FILE);
  const chain = Buffer.from(String(await rpc("gen_getContractCode", [st.contract])), "base64");
  st.code = { address: st.contract, bytes: chain.length, sha256: sha(chain), file_bytes: bytes.length, file_sha256: sha(bytes), identical: Buffer.compare(chain, bytes) === 0 };
  save();
  ok(`the code deployed at ${st.contract} is byte for byte contracts/exit_clause.py`, st.code.identical, `${chain.length} bytes, sha256 ${st.code.sha256}`);

  st.end = {}; for (const k of Object.keys(ROLES)) st.end[k] = String(await balance(acct[k].address));
  st.ended = new Date().toISOString(); save();
  // what each account should have gained or lost, read off the receipts, its own bonds included
  const want = Object.fromEntries(Object.keys(ROLES).map((k) => [k, 0n]));
  for (const id of st.order) {
    const s = st.steps[id], j = jsonOf(s.tries.at(-1)?.msg || "");
    if (!j?.ok) continue;
    if (s.fn === "join") want[s.who] -= BigInt(j.fee);
    if (s.fn === "appeal") want[s.who] -= BigInt(j.bond);
    if (["reply", "finalize", "lapse", "decide_appeal"].includes(s.fn) && BigInt(j.refunded || "0") > 0n) want[st.reqRole[j.request]] += BigInt(j.refunded);
    if (s.fn === "decide_appeal" && BigInt(j.bond || "0") > 0n) want[roleOf(j.bond_to)] += BigInt(j.bond);
    if (s.fn === "collect") want.provider += BigInt(j.collected);
  }
  const net = (k) => BigInt(st.end[k]) - BigInt(st.start[k]);
  const feeTo = (k) => BigInt(st.fees[k] || "0");
  const total = Object.values(want).reduce((a, b) => a + b, 0n);
  ok("over the run every account ends exactly where the receipts say, its own bonds included, less exactly the fees its own transactions paid; the movements sum to zero", Object.keys(want).every((k) => net(k) === want[k] - feeTo(k)) && total === 0n, Object.keys(want).map((k) => `${k.toUpperCase()} ${Number(net(k)) / 1e18} (receipts ${Number(want[k]) / 1e18}, fees ${feeTo(k)} atto)`).join("  "));
  st.want = Object.fromEntries(Object.entries(want).map(([k, v]) => [k, String(v)])); save();
  const steps = st.order.map((id) => st.steps[id]);
  ok("every transaction of the run is FINALIZED with an execution result, and every one paid a settled fee", steps.every((s) => s.tries.every((t) => t.status === "FINALIZED" && /^FINISHED_WITH_(RETURN|ERROR)$/.test(t.exec) && t.fee !== null && BigInt(t.fee) > 0n)), steps.map((s) => s.tries.map((t) => t.exec.replace("FINISHED_WITH_", "")).join("/")).join(" "));
}

st.checks = { pass, fail }; save();
console.log(`\n${pass} passed, ${fail} failed`);
console.log("Exit Clause:", st.contract);
console.log("fees paid (atto):", Object.keys(ROLES).map((k) => k.toUpperCase() + " " + (st.fees[k] || "0")).join("  "));
console.log("transactions:", st.order.reduce((n, id) => n + st.steps[id].tries.length, 0), "in", st.order.length, "steps; sent a second time:", st.order.filter((id) => st.steps[id].tries.length > 1).join(", ") || "none");
console.log("record:", RECORD);
process.exit(fail ? 1 : 0);
