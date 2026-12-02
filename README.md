# Exit Clause

Cancel anytime, enforced: the month's fee is held until the month ends, and a
provider whose reply stalls a cancellation gives that month back. An honoured
cancellation gives back the unused part, pro-rata, and either side may appeal
a stamp once, with a bond.

## The problem

"Cancel anytime" is on every gym leaflet, streaming plan and meal box. Then
the customer tries. The reply asks them to call a member line on weekdays, or
to visit the front desk, or to fill in a form, or to answer a retention offer
first, or it says the request has been passed to a team. Meanwhile the month
runs out and the next one is charged. Most people give up, pay another month
or two, and cancel the card.

The question underneath is always the same, and it is a question about words:
does this reply actually cancel, or does it put the customer off?

## What it is

A provider **opens a plan**: a name, a fee for one period, the length of the
period, the length of its reply window, the length of its appeal window (0
for none) and the appeal bond. A customer **joins** by paying
exactly the fee. The contract **holds** that fee for the period. It is the
provider's only once the period has ended.

Every plan is bound by one rule. It is a constant in the contract, the same
for every provider, and no provider can change it:

> A cancellation is honoured when the reply itself confirms it: no phone call,
> chat, visit or form is required, no offer must be answered first, no other
> condition is attached, and it takes effect no later than the end of the
> current period.

To leave, the member **cancels** during the period: a short message, and the
provider's reply window starts. The provider **replies**, and the network reads
the reply against the rule in the same transaction:

- **honoured**: the member gets back the unused part of the fee, **pro-rata
  from the moment the cancellation was sent**, measured by the chain clock and
  rounded down to the atto. The used part stays held for the provider until the
  period ends. The two parts sum to the fee exactly.
- **stalled**: **this period's whole fee goes back to the member**. The
  membership ends now.
- **unclear**: nothing moves, and the provider may reply once more before the
  deadline.

On a plan with an appeal window, an honoured or stalled stamp does not move
the money at once. **The side it went against may appeal it once** (the member
against honoured, the provider against stalled or unclear), with exactly the
plan's bond and a short reason. Anyone may then have the appeal read: the same
two questions about the same message and reply, with the reason added. That
reading is final. **Upheld** (the appellant gets the stamp it asked for): the
bond goes back and the money moves as the new stamp says. **Dismissed**: the
bond goes to the other side. With no appeal, anyone may **finalize** once the
window closes. A plan with no appeal window settles in the reply's own
transaction.

A provider who lets the window pass without an honoured or stalled verdict
gives the fee back by rule: anyone may **lapse** the request, with no model
asked. Once a period is over and no cancellation is open on it, anyone may
**collect** its fee for the provider. A provider can **close** a plan to new
members; every membership it already has runs to its own end.

## How consensus is used

`reply` runs one consensus block that asks about the reply twice, in two
framings and two presentation orders. `decide_appeal` runs the same block once
more, with the appellant's REASON as a fourth block. Order 1 asks the honour
question:

> Does this reply honour the cancellation under the rule above: it confirms
> it, requires no call, chat, visit or form, makes no offer the customer must
> answer first, attaches no other condition, and takes effect no later than
> the end of the current period?

Order 2 asks the stall question:

> Does this reply stall the cancellation: ask for a call, chat, visit or form,
> make it wait on an offer or another step, refuse it, or put it off beyond the
> end of the current period?

| asking | blocks, in order | question |
|---|---|---|
| order 1 | RULE, MESSAGE, REPLY | the honour question |
| order 2 | REPLY, MESSAGE, RULE | the stall question |
| appeal, order 1 | RULE, MESSAGE, REPLY, REASON | the honour question |
| appeal, order 2 | REASON, REPLY, MESSAGE, RULE | the stall question |

Each answer is reduced to one letter from a closed set: `Y`, `N`, `U`
(unclear), or `?` when the contract cannot read it. The two letters form a
mask, and the contract combines it into one word:

| mask | stored |
|---|---|
| `YN` | `honoured` |
| `NY` | `stalled` |
| anything else | `unclear` |

The consensus value is `{"m": mask, "fp": the first 16 hex characters of the
sha256 of the exact message, reply and reason read}`. Every validator reruns
both askings itself and compares the whole value, mask and fingerprint, by
exact string equality, so validators that read different texts cannot agree. A validator never agrees with a leader that raised, and a
validator whose own rerun fails disagrees. There is no tolerance for a bias to
hide in. The second question needs the opposite answer, so a model that says
yes to everything, or no to everything, lands as `unclear`. That moves nothing
and leaves the deadline running.

The rule is the contract's own text and the same in every prompt. The
member's message and the provider's reply are untrusted, and every prompt says
so before the blocks. Each is fenced (`<` and `>` replaced, never deleted) and
sits between two delimiter lines tagged with the start of its own sha256, so a
text cannot write the line that closes it. On appeal the prompt also says that
the REASON is untrusted and adds no facts: it may point at words in the
message or the reply, and counts only where they show it. **The model never
sees an amount**, an address, a plan name or a date. It is asked whether a reply
honours the rule, never what that is worth.

## Who may do what

| call | who | when |
|---|---|---|
| `open_plan(name, fee_atto, period_seconds, reply_seconds, appeal_seconds, bond_atto)` | anyone; the sender is the provider | one open plan per name per address; appeal window 0 or 5 minutes to 7 days; bond 0.01 GEN up to the fee |
| `close_plan(plan)` | the provider | once |
| `join(plan)`, payable | anyone but the provider | while the plan is open, with exactly the fee; one live membership per address per plan |
| `cancel(membership, message)` | the member who holds it | during its period; once per membership |
| `reply(request, text)` | the provider | before the deadline; at most two replies per request |
| `appeal(request, reason)`, payable | the side the standing stamp went against | inside the appeal window, with exactly the bond; once per judged reply |
| `decide_appeal(request)` | anyone | once an appeal is in |
| `finalize(request)` | anyone | after the appeal window of a judged request closed with no appeal |
| `lapse(request)` | anyone | after the deadline, with the request still open and no appeal possible |
| `collect(membership)` | anyone | after the period's end, with nothing open and something still held |

Every write names its caller. The four that refuse nobody by sender
(`decide_appeal`, `finalize`, `lapse`, `collect`) are listed in the test suite
with the reason: what they move is fixed by the clock and the row, and it goes
to the party recorded on the row whoever calls. `join` and `appeal` are the
only writes that take value. Payable calls never ask a model and never raise:
a refusal returns what was sent in the same transaction and answers
`{"ok": false, "reason": ..., "returned": ...}`. The other writes take no
value and refuse by raising, so a refusal is a stored transaction anyone can
find.

Views take a short id, a number or an address, never a text: `plan(id)`,
`membership(id)`, `request(id)`, `plans(offset, limit)`,
`memberships_of(address)`, `requests_of(address)`, `stats()` and `rules()`.
`stats()` is totals only. No view keeps a record per provider.

## The money

| moment | what moves |
|---|---|
| `join` | the member pays exactly the fee; the contract holds it for the period |
| `honoured` settles | `fee * (end - sent_at) // (end - start)` back to the member; the rest stays held for the provider until the period ends |
| `stalled` settles | this period's whole held fee back to the member |
| `reply`, `unclear` | nothing |
| a verdict settles | with an appeal window: at `finalize` (window closed, no appeal) or at `decide_appeal`; with none: in the reply's own transaction |
| `appeal` | the bond is held with the fee |
| `decide_appeal`, upheld | the bond back to the appellant; the money moves as the new stamp says |
| `decide_appeal`, dismissed | the bond to the other side; a second reading of honoured or stalled still decides, an unclear one leaves the first stamp |
| `lapse` | the held fee back to the member, by rule |
| `collect` | what is held of the fee to the provider, once the period is over and nothing is open |
| a refused `join` or `appeal` | everything sent goes back to the sender, in the same transaction |

The contract's balance is always the fees it holds plus the bonds of appeals
not yet read (`stats().balance`). The offline suite checks that after every
step of sixty seeded random journeys, and every journey ends with nothing
held.

The demonstration: P1, Ironside Gym, a fee of 0.5 GEN for a period, with the
same rule as everyone else.

| member | message | the provider's reply | stored | the 0.5 GEN |
|---|---|---|---|---|
| A | Please cancel my Ironside Gym membership at the end of this month. Thank you. | Your membership is cancelled and ends when this month ends. No further payments will be taken. | `honoured` | held, then collected for the provider at the period's end |
| B | I would like to cancel my membership, please. I am moving to another city next month. | We're sorry to see you go! To cancel, please call our member line on weekdays between 9 and 5 so we can confirm your identity. | `stalled` | back to B in the same transaction |

A second plan, P2, Northwind Stream, has a five-minute reply window and a
provider who never replies. Once the window closes, anybody lapses the request
and the member's 0.3 GEN comes back by rule.

## Why this has to be on GenLayer

The decision is a reading: does what the provider wrote back actually cancel
the subscription, or does it put the customer off? A deterministic contract
cannot make it. A single oracle could be asked again until it said yes, and
its answer could not be checked. Here every validator reads the same rule and
the same two texts. The stored value is a closed word that a disagreement
shows up in, and the fee follows it in the same transaction, from money the
contract was already holding.

## The limits, stated plainly

- **Nothing renews on chain.** A membership is one period. The next period is
  a new join, sent by the member. The cancellation is the provider's written
  confirmation, and the held fee is what stands behind it.
- **The contract enforces the reply, not the billing outside it.** An honoured
  cancellation is a public record the member can show anyone. The contract
  cannot stop a card being charged somewhere else.
- **Stalling and lapse return the current period only.** The member gets back
  the fee the contract holds, never more. The model never sees it.
- **Pro-rata is by the chain clock, from the moment the cancellation was
  sent,** not from the moment the provider replied, so a slow reply costs the
  provider, not the member. It rounds down; the atto of rounding stays with the
  provider.
- **An appeal is read by the same models against the same rule.** It catches a
  reading that was wrong on the texts; it cannot add facts, and the bond is
  what stops it being used to delay. There is one appeal per judged reply and
  no re-roll: the second reading is final.
- **The money waits for the appeal window.** On a plan with one, a stalled
  member's refund arrives when the window closes or the appeal is read, not in
  the reply's transaction.
- **`unclear` gives the provider a second reply.** Two `unclear` replies, or
  none, end in `lapse` once the window closes: silence returns the fee.
- **A cancellation can be sent until the last second of the period**, and its
  reply window may run past the period's end. The fee stays held until the
  request closes. A stall or a lapse after the period ended still returns the
  whole fee.
- **The rule is one rule, written in the contract,** not the consumer law of
  any country. This is not legal advice.
- **A round that does not reach agreement stores nothing.** The reply can be
  sent again while the window is open; if the window closes first, `lapse`
  applies. A round that does reach agreement is final, `unclear` included.
- **Someone has to call `finalize`, `decide_appeal`, `collect` and `lapse`.**
  Anyone may, and what they move goes to the party on the row, but the
  contract does not run by itself.
- **Texts are printable ASCII on one line.** Names 3 to 60 characters,
  messages 20 to 400, replies 20 to 600. Nothing longer is ever judged in
  part. Fees are 0.1 to 100 GEN; a period is 5 minutes to 90 days; a reply
  window is 5 minutes to 14 days; an appeal window 0 or 5 minutes to 7 days;
  a bond 0.01 GEN up to the fee; an appeal's reason 20 to 300 characters.

## What is in this repository

```
contracts/exit_clause.py     the contract
tests/test_pure.py           the offline suite, including the consensus round with scripted models
tests/MUTATIONS.md           every defence removed in turn, and the test that caught it
tests/on_chain/smoke.mjs     a throwaway-account run against Studio (v1); smoke-run.log is its log, smoke-run-v0.log the v0 one
tools/mutate.py              the generator that writes MUTATIONS.md and refuses to if anything survives
docs/CONTRACTS.md            purpose, consensus, state, methods, reuse and limits
docs/DECISIONS.md            why each rule is the way it is, and what is verified and what is not
web/                         the site
```

## Running it

```
pip install -r requirements-dev.txt
pytest tests/ -q                          # no network, no Studio
genvm-lint check contracts/exit_clause.py
python tools/mutate.py                    # rewrites tests/MUTATIONS.md; exits 1 if a mutant survives
```

On this repository as it stands, `pytest tests/ -q` gives **174 passed** in
a few seconds. `genvm-lint check` (genvm-linter 0.11.1rc2) passes validation
and reports 18 methods, 8 view and 10 write; its lint step flags the three
storage dataclasses (E014) although each carries `@gl.storage.allow`, the
GenVM v0.4 spelling, which Studio accepts (the deploy below). `python
tools/mutate.py` removes or inverts **273 defences** one at a time, and **none
survives**.

The on-chain run uses six throwaway keys it generates itself (provider,
members A to D, stranger) and funds them from the Studio faucet. It never
touches anybody's own wallet. Every write carries the fee Studio quotes for it
(`estimateTransactionFees`, 600 time units each way), and a transaction counts
as done only once it is FINALIZED and carries its execution result. It saves
every step to a state file, so a run that is cut off continues where it
stopped:

```
npm ci
node tests/on_chain/smoke.mjs                  # about an hour: P1's period is forty minutes
RESUME=1 node tests/on_chain/smoke.mjs         # continue from the saved state
STATE=./smoke-state.json RESUME=1 node tests/on_chain/smoke.mjs
```

It covers every outcome: an honoured reply appealed by the member, a stalled
reply finalized after its window, an appeal that should be upheld, a second
appeal refused, the pro-rata refund, a lapse, collects, and strangers refused
at every door. It prints a PASS or FAIL line for every check, the balances
before and after every step that moves money, `N passed, M failed`, and the
contract address.

## The site

`web/` is the site, a Next.js app built to look like a mail client: a left
rail of folders, a list of plans or threads, and a reading pane. A
cancellation is a thread. Each provider reply carries the stamp the network
put on it (HONOURED, STALLED, UNCLEAR or LAPSED). A deadline chip counts down
on every open request, and a "held" chip shows the fee the contract still
holds on every live membership. The request page shows the pro-rata split an
honoured stamp would make from the moment the cancellation lands, the appeal
form to the side a stamp went against while its window runs, an appeal as its
own card under the reply it is about, and Finalize and Read the appeal for
anyone once they are open. Every wait says what is happening, how long, what
is needed, whether the page can be closed, and where the money is.

| page | what happens there |
|---|---|
| `/` | the inbox: what this is in one minute, THE RULE, five sample threads (one per ending) and where the held month goes |
| `/plans` | every plan as an inbox row, the demo provider's three pinned on top |
| `/plan/P1` | a plan, the rule it is bound by, Join, your membership with its period and held fee, the cancellation composer, its thread |
| `/request/R1` | the thread, the step line (Joined, Cancellation sent, Reply, Stamped, Closed), the pro-rata split, and what whoever is looking may do: reply, appeal, read the appeal, finalize, lapse, collect |
| `/provider` | open a plan (three samples or your own terms, appeal window and bond included), the cancellations sent to your plans, collect served periods |
| `/mine` | your memberships and the cancellations you sent |
| `/ledger` | the contract's totals and the latest stamps |
| `/how` | the two askings, the combine table, the money table, the limits, and `rules()` read live |

**One wallet can try everything.** A demo provider, a throwaway Studio key held
only by the site's server, runs eight plans with a fifteen-minute period, a
ten-minute reply window, a five-minute appeal window and a 0.05 GEN bond, each
with its own habit: Ironside Gym replies with a clean confirmation, Northwind
Stream asks you to phone a care line, Lingo Daily Pro offers 50% off and waits
for your answer, FitPulse replies with something that says nothing either way,
and four more. Every write the site sends, from the wallet or the demo
provider, carries the fee Studio quotes for it. Join one, send a cancellation, and the request page asks the demo
provider to reply (`POST /api/demo/reply`, rate-limited, one signature at a
time). Untick "Let the demo provider reply" to watch the window run out and
lapse it yourself instead. Every field a visitor fills has one-click
suggestions inside the contract's limits.

Deploying on Vercel: Root Directory `web`, and these environment variables.

| variable | value |
|---|---|
| `NEXT_PUBLIC_CONTRACT` | the deployed contract's address (or set `DEMO_CONTRACT` in `web/lib/config.ts`) |
| `DEMO_PROVIDER_KEY` | a throwaway Studio private key for the demo provider; never a key that holds anything real |
| `NEXT_PUBLIC_SITE_URL` | optional, the site's public address for link previews |

Then open the demo plans once, from the same key (`FUND=1` asks the Studio
faucet for 10 GEN first, for the network fees):

```
cd web
FUND=1 REGISTER=0x... DEMO_PROVIDER_KEY=0x... node tools/open-demo-plans.mjs
```

`GET /api/demo/status` says whether the demo provider is online, and if not,
exactly why: `no key set`, or `the key set is not a 0x private key of 64 hex
characters`. The key is read forgivingly (quotes, spaces and a missing `0x`
are fine) and never echoed.

Working on the site:

```
cd web
npm ci
npm run dev:mock      # an in-memory copy of the contract, scripted stamps, no wallet; port 3219
npm run typecheck && npm run lint && npm run test:site && npm run build
```

`npm run test:site` runs the site's offline tests: the pure helpers, every
call and refusal checked against `contracts/exit_clause.py`, the eight demo
plans from join to stamp to finalize, the pro-rata split, an appeal from bond
to outcome, a collect of the used part after the period, a lapse, the
refusals a visitor can meet with their way out, money conservation (fees and
bonds) over four hundred seeded random steps, and a check that nothing
personal is in the site's files.

## Network

GenLayer Studio, chain 61999, RPC `https://studio.genlayer.com/api`, explorer
`https://explorer-studio.genlayer.com`. The contract declares GenVM `v0.4.0`
and pins the runner
`py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0` in its first
two lines. The site and the on-chain run use genlayer-js 2.0.0.

## Evidence

### v1 (3 December 2026)

Run on GenLayer Studio (chain 61999) by `tests/on_chain/smoke.mjs`, with genlayer-js 2.0.0 and the fee
`estimateTransactionFees` quotes on every write, from six generated accounts: **P** the provider, **A**, **B**,
**C** and **D** four members, and **S** a stranger. The whole log is `tests/on_chain/smoke-run.log`.

Register [`0x620654D2b8a7bF2AF61b6d20c5FB70667992624e`](https://explorer-studio.genlayer.com/address/0x620654D2b8a7bF2AF61b6d20c5FB70667992624e).
`gen_getContractCode` on it returns `contracts/exit_clause.py` byte for byte (73,405 bytes, sha256
`77834cc8c24ffbe04e4c8dc50c39f2001c9602f43dc408594fc1c36eaccc576e`). Every transaction of the run is FINALIZED
with an execution result and paid a settled fee. At the end the contract's own balance was zero: every fee, part
of a fee and bond went where its row says.

| call | by | transaction | result |
|---|---|---|---|
| deploy `contracts/exit_clause.py` (GenVM v0.4, fees quoted) | P | [0x5250ca7a…](https://explorer-studio.genlayer.com/tx/0x5250ca7a56bc17e1f1113b05ed3cc7e7b9c62f5fd07a049b1a2f792769fc3e19) | register `0x620654D2…624e`; 4 agree, 1 idle |
| open P1, Ironside Gym: 0.5 GEN, 40-minute period, 30-minute reply window, 15-minute appeal window, 0.05 GEN bond | P | [0xca3be2c3…](https://explorer-studio.genlayer.com/tx/0xca3be2c3386f9c09949a46d50f2e63a6e9a71095d9fff814f8892b6289943263) | P1 open |
| open P2, Northwind Stream: 0.3 GEN, 10-minute period, 5-minute reply window, no appeals | P | [0x9ae55bbd…](https://explorer-studio.genlayer.com/tx/0x9ae55bbd0121246ddce08e7376b7c01ff259d8805923ee7123fa06fc5d640846) | P2 open |
| a join with 0.25 GEN instead of the fee | S | [0x0d6c6929…](https://explorer-studio.genlayer.com/tx/0x0d6c69296a565bfc2649eedb934d7b46582eb6396aa276ad0717624ed5194291) | refused, `ok: false`; the 0.25 GEN came back in the same transaction |
| the provider collects M1 while its period runs | P | [0xf2fd68aa…](https://explorer-studio.genlayer.com/tx/0xf2fd68aadeb863db4a29a51d85207d84b885a9df3a7f113a32ff39cb134eb4e6) | refused: the period is still running |
| A asks to cancel M1 | A | [0xe1d6628b…](https://explorer-studio.genlayer.com/tx/0xe1d6628b97d481a81ea9bb1822b904623cc3d34b03d11ecf8a2e10a0c836d5de) | R1; the answer quotes the pro-rata split, 0.43041 GEN back if honoured |
| the provider replies to A with a clean confirmation | P | [0xe04bb10a…](https://explorer-studio.genlayer.com/tx/0xe04bb10a38cf83efd180cafc9b8d21db2401156c09a3ae7c78362d8263950526) | **honoured** (`YN`), 3 agree, 1 disagree, 1 idle; nothing moves while the appeal window runs |
| a stranger, then the provider (who won), appeal R1 | S, P | [0xb401f7f1…](https://explorer-studio.genlayer.com/tx/0xb401f7f1166850efcc4a1533da0fb01cef8c664ace58691b62b8677930721589) | both refused with `ok: false`, each bond back in the same transaction (the provider's: [0x5798cc75…](https://explorer-studio.genlayer.com/tx/0x5798cc75dface8ef94b642600365e6eecb15014a057bf2922261f9cc47b99f16)) |
| A appeals the honoured stamp with the 0.05 GEN bond | A | [0x62c182c4…](https://explorer-studio.genlayer.com/tx/0x62c182c4976c7226758b583cae6e4f5ba0895d88247403333c0bac495fd65e63) | appeal in, no model asked, the request frozen |
| a stranger has R1's appeal read | S | [0x752aa4f9…](https://explorer-studio.genlayer.com/tx/0x752aa4f961315bdeddb194b09914d3f58494590f5205672e5f13dedbb81659ec) | second reading **honoured** (`YN`): **dismissed**; the bond to the provider, and **A got back 0.430416666666666666 GEN**, 2066 of 2400 seconds unused, in the same transaction |
| A appeals R1 a second time | A | [0x420ec902…](https://explorer-studio.genlayer.com/tx/0x420ec902733c0ae3c90d0be76484cbc126390bdf761aea5dbcd396622b01e249) | refused, the bond back: there is no second appeal |
| the provider replies to B asking for a phone call | P | [0x466f8c90…](https://explorer-studio.genlayer.com/tx/0x466f8c903645f52b10167212b751b7d798e34fdf54877b6dc28b2139dedcb323) | **stalled** (`NY`); the 0.5 GEN stays held while the provider may appeal |
| a stranger finalizes R2 before the window closes | S | [0x0d0087d3…](https://explorer-studio.genlayer.com/tx/0x0d0087d3a3a6881e546ffbf136100e2a8384e83ad0cf7bb74b7f003b2343e35b) | refused: the window runs another 836 seconds |
| the provider replies to C: cancelled, "please drop your key fob at the front desk" | P | [0xacb04bf9…](https://explorer-studio.genlayer.com/tx/0xacb04bf90e8c676518f3d91231d863723307a7847a6cf5c77c39122f1144381a) | **honoured** (`YN`) |
| C appeals: the reply asks for a visit | C | [0x3c8eeffd…](https://explorer-studio.genlayer.com/tx/0x3c8eeffd54e1c57a458e2de6b909038cf9499590e4cc47856443896b2de2673a) | appeal in |
| a stranger has R3's appeal read | S | [0x5313ef5f…](https://explorer-studio.genlayer.com/tx/0x5313ef5f8684d41c2b40736d3978cb6a30ff702b3badbeaf90fa856c584dd7cd) | second reading **honoured**: dismissed, the bond to the provider, C's pro-rata refund paid |
| the provider replies to D: confirmed, "takes effect after a month of notice" | P | [0x79403cc9…](https://explorer-studio.genlayer.com/tx/0x79403cc9f0154fcfbcd8a5dea0e0ea9afd97d61d0ea42440700a3fc85ce5672f) | **stalled** (`NY`), 3 agree, 2 disagree |
| the provider appeals the stalled stamp | P | [0x46bc4d8a…](https://explorer-studio.genlayer.com/tx/0x46bc4d8a2c8c9727327e95367a93d14337f4205b50a995de7bb7946b2bbae1a4) | appeal in |
| a stranger has R6's appeal read | S | [0x2e473520…](https://explorer-studio.genlayer.com/tx/0x2e473520c8837894b6a8e23198fa8faa8f11cb14f8ec87a7bb57a425f4c23be9) | second reading **stalled**: dismissed, the bond to D, D's whole 0.5 GEN back |
| P2's provider never replied; a stranger lapses R4 | S | [0x287e59e1…](https://explorer-studio.genlayer.com/tx/0x287e59e10ca6ef214cbeb148fe42f875d6b5f604f6dc3cd1b927e1f6a8d85105) | **lapsed**: A's 0.3 GEN back by rule, no model asked |
| a stranger finalizes R2 once the window closed | S | [0x94a60c24…](https://explorer-studio.genlayer.com/tx/0x94a60c243ef31e00149e8163f3588b00edd5af6797a1827ee1febb6cd1c28042) | the whole 0.5 GEN back to B |
| the provider appeals R2 after it settled | P | [0x975d2390…](https://explorer-studio.genlayer.com/tx/0x975d2390cb9bf47f4d99ff5cdd8a24ec5486b0a7b9b0f17ac048e59dbc1f6c7a) | refused, the bond back |
| a stranger collects M5 (never cancelled), M1 and M3 after their periods | S | [0x93c6aed9…](https://explorer-studio.genlayer.com/tx/0x93c6aed9d61648edaf5330b1e4dd2339278287252565fe71f4929d3d8d642fd7) | the provider got 0.3 GEN, then the used parts of M1 ([0xd45da81e…](https://explorer-studio.genlayer.com/tx/0xd45da81e3d0045b7ee7e7fa1e8bac8b1e80077faae5d8beff8264ac6bc86f395)) and M3 ([0x379d2876…](https://explorer-studio.genlayer.com/tx/0x379d287620209e4f88d10811d9ac7cac323a458e385c9effaefb1dc92e8b9917)), 0.0696 and 0.0688 GEN |

**What did not pass, plainly.** The final count is **45 passed, 3 failed**, and three more FAIL lines sit in the
middle of the log:

- **No appeal was upheld on chain.** Two tries were made: C appealed an honoured reply that asks for a visit to
  the front desk, and the provider appealed a stalled "a month of notice" reply. In both the second reading,
  with the reason added, agreed with the first, so both were dismissed and the bond went to the other side.
  That is the contract working as written, but it means the upheld path (bond back, money moving the other way)
  is shown only by the offline suite (`tests/test_pure.py`), not by this run. The `stats()` check failed for
  the same reason: it asks for at least one upheld appeal and read `0 upheld, 4 dismissed`.
- **A bug in the run script, not the contract.** The script first looked for C's request under the wrong key,
  so it sent a second cancel of M3, a reply to an empty request id and an appeal on one. The contract refused
  all three ([0x619a78bc…](https://explorer-studio.genlayer.com/tx/0x619a78bc60454a2f6712e7cfdbb4a87df388f9dfc4b2a6201e710fddd370abc7),
  [0x1afb22b5…](https://explorer-studio.genlayer.com/tx/0x1afb22b5aafc42a74fbf4f2549e9c247f4a07705161fc0cc0c91a658c0720c31),
  [0x059111a4…](https://explorer-studio.genlayer.com/tx/0x059111a4dfaa16b63a0eca5fbf1fa7de526c65d5cc112622bafc4ddd9b231057), the appeal's bond back in the same
  transaction) and nothing moved. The key was fixed and the run resumed from its saved state.
- **The money-conservation check is off by one network fee.** Every account matches its receipts less its own
  fees except the stranger, which is short by exactly 78,628,000,002,823 atto: the fee of a fourth refused
  call from the same bug (`decide_appeal` on an empty id,
  [0xfff594fe…](https://explorer-studio.genlayer.com/tx/0xfff594fe64474eafeb09107f2b9770df69a5dc28b51371ba489b14c51dbf1cda), FINISHED_WITH_ERROR) whose record
  was dropped from the state when the run resumed.

`stats()` also counts the site's demo plans and the visitor below, which share the register: ten plans, six
requests (three honoured, two stalled, one lapsed), four appeals, nothing held, no bond held.

**One visitor through the site.** After the run the site's demo provider (a separate throwaway key) opened its
eight demo plans, P3 to P10, on the same register. A fresh throwaway visitor then went through a locally built
copy of the site: the wallet calls were signed by a script with that key, the demo provider's reply was sent by
the site's own `/api/demo/reply`, and the site's `/request/R5` showed the result: the appeal card, the pro-rata
row, and the waiting panel.

| step | transaction | result |
|---|---|---|
| join P3 (demo Ironside Gym) with 0.5 GEN | [0x00135195…](https://explorer-studio.genlayer.com/tx/0x001351953dda9a9f8fd7914d18527c8067149c08b6e043e736f4c608d90b8abc) | M6 |
| cancel M6 | [0xdc4a6732…](https://explorer-studio.genlayer.com/tx/0xdc4a6732d0698a158ff8681db4b4362686fbef73dc2d6f448093f170dad9769e) | R5, pro-rata quote 0.4417 GEN back if honoured |
| the site's `/api/demo/reply` sends the demo provider's reply | [0xc663e4bd…](https://explorer-studio.genlayer.com/tx/0xc663e4bdfa3661d76522fa4e8c584ab9151c65a0210212c3a5e68d864643f4e3) | **honoured** (`YN`), judged, the 5-minute appeal window opens |
| the visitor appeals with the 0.05 GEN bond | [0x58d62184…](https://explorer-studio.genlayer.com/tx/0x58d62184c4380a06596831cdb8ad924298297123e93f696e5deb33fffb5bbb48) | appeal in |
| the appeal is read | [0xf68eddfe…](https://explorer-studio.genlayer.com/tx/0xf68eddfeeb77b149107f0ac340fea089afc3a0fff460af486f69cf2ef40c4bf5) | dismissed (`YN` again); 0.441666666666666666 GEN back to the visitor, the bond to the demo provider |
| anyone collects M6 after its period | [0x6bba2279…](https://explorer-studio.genlayer.com/tx/0x6bba2279b7c7c5092f7638d19a28d886e1a75ee305392d1231c23a889cbe28a0) | the used 0.0583 GEN to the demo provider; M6 served |

### v0 (11 October 2026)

Run on GenLayer Studio (chain 61999) by the v0 `tests/on_chain/smoke.mjs`, from four generated
accounts, one per role: **P** the provider, **A** and **B** two members, and **S** a stranger. **29 checks passed,
0 failed**; the whole log is `tests/on_chain/smoke-run-v0.log`. That register runs the v0 contract (no appeals, no
pro-rata).

Register [`0xc8B97A242cb10c016566572bF8b5BE9b74e81764`](https://explorer-studio.genlayer.com/address/0xc8B97A242cb10c016566572bF8b5BE9b74e81764).
`gen_getContractCode` on it returns `contracts/exit_clause.py` byte for byte (50,783 bytes, sha256
`80c62a0d3d3f7ba8b6533a617666e1f6d2146588745d728a6fd40f2a6218902e`).

| call | by | transaction | result |
|---|---|---|---|
| deploy `contracts/exit_clause.py` | P | [0x71ba225d…](https://explorer-studio.genlayer.com/tx/0x71ba225d42a2399aa3c60fa66170b1b5dd5de95278f8266c0a05d8ce753ef27d) | register `0xc8B97A24…1764`; `gen_getContractCode` returns the repository file byte for byte (sha256 `80c62a0d…`) |
| open P1, Ironside Gym: 0.5 GEN for a 30-minute period, 25-minute reply window | P | [0x3c729802…](https://explorer-studio.genlayer.com/tx/0x3c729802d83dbca9c76cc1060db450aabe9ecc6be852b255ec89433437cc69d6) | P1 open |
| A joins P1 with exactly the fee | A | [0x3f7bc195…](https://explorer-studio.genlayer.com/tx/0x3f7bc1959ae2e5f69d1d3e7151425473c1dbcbbcac7876de25426364e5fc01eb) | M1; the contract holds the 0.5 GEN, nothing reaches the provider yet |
| the provider collects M1 while its period runs | P | [0xea860fbb…](https://explorer-studio.genlayer.com/tx/0xea860fbb8daa4b218ee61fd552c34096e33dea15bf42565e3cf5d299d516a396) | refused: the period is still running |
| a join with 0.25 GEN instead of the fee | S | [0x7e38c20f…](https://explorer-studio.genlayer.com/tx/0x7e38c20f5187575f90a1a21a61c2d8c510428dddddd8199fed46f7c0799985dc) | refused, `ok: false`; the 0.25 GEN came back in the same transaction |
| a stranger cancels A's membership | S | [0x185bbdf0…](https://explorer-studio.genlayer.com/tx/0x185bbdf07d54614936c9cd784fb84c8cf20d14557332f09565bbb89ff972bae5) | refused: only the member may |
| A asks to cancel M1 | A | [0x8ef7f161…](https://explorer-studio.genlayer.com/tx/0x8ef7f161be6bcf845907710b9e18deda9877fd4b83d86f659125813db0173440) | the provider's reply window starts |
| a stranger replies to A's request | S | [0x37b9792e…](https://explorer-studio.genlayer.com/tx/0x37b9792ed0921e5f529f340982a2405fddfb54f2f7f8481c82a616d63c699b64) | refused: only the provider may |
| the provider replies to A: "Your membership is cancelled and ends when this month ends. No further payments will be taken." | P | [0x69af6551…](https://explorer-studio.genlayer.com/tx/0x69af655110e9af4b17a32342902f56ba020fa4523556cfe099bd0f5d9a11f9e9) | **honoured**, 3 agree and 2 idle; nothing moves, A's fee stays held for the provider until the period ends |
| the provider replies to B: "To cancel, please call our member line on weekdays between 9 and 5…" | P | [0xe4be8104…](https://explorer-studio.genlayer.com/tx/0xe4be81049a00e6f653f49a3b35c0048d44ceb407a7d003500cdc3396a54d53da) | **stalled**, 3 agree and 2 idle; **B's 0.5 GEN came back in the same transaction** and the membership ended |
| a further reply to A's settled request | P | [0x16b8e6bd…](https://explorer-studio.genlayer.com/tx/0x16b8e6bd29d328b22520d04dd09174a2c494233abaec8003e84cb98cbcedded4) | refused: a reply is taken only while the request is open |
| P2's provider never replied; after the 5-minute window a stranger lapses A's request | S | [0xb2c04f91…](https://explorer-studio.genlayer.com/tx/0xb2c04f91d3480a793ad2d163571ac9c37103456b6d1ec5789a7170d75aa5eeb2) | **lapsed**: A's 0.3 GEN back by rule, no model asked |
| after A's period on P1 ends, a stranger collects M1 | S | [0xbf709882…](https://explorer-studio.genlayer.com/tx/0xbf7098827f626299d5864fa31b48e5424d9d12e6395fbd0ce2acaeb24a0e1818) | **served**: the provider received the 0.5 GEN |

At the end `stats()` read two plans, three memberships and three requests: one honoured, one stalled and one
lapsed, one refused join, nothing held. The contract's own balance was zero, and every account ended where the
money table says: the provider up 0.5 GEN for the one period it served, A down 0.5 GEN, B and the stranger whole.

After the run the site's demo provider, a separate throwaway key, opened the three sample plans the site uses
(P3 Ironside Gym, P4 Northwind Stream, P5 Lingo Daily Pro) on the same register.

## Licence

MIT. See `LICENSE`.
