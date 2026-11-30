# Tranche

Tranche is an escrow for deals that pay in parts, on X Layer. A frozen TapeOut chip decides when each part is released, and anyone can test that chip free in the browser before agreeing to it.

I built it because I won first place in a hackathon that paid in halves. Half on the claim, half "once it's live on mainnet", agreed in a DM with no date. Nobody was holding that second half, and nobody had written down what "live" meant.

> Will the rest of the money really come, and what exactly makes it come?

## How it works

1. The organiser picks a rule, for example "half when the winner accepts, the rest when two of three judges confirm, or when the project is live and nobody objects for 7 days".
2. Tranche compiles that rule into a TapeOut chip made of NAND gates and memory cells. The organiser tapes it out on TapeOut, which freezes it for good.
3. The organiser puts the whole amount into the Tranche escrow on X Layer. The winner can see the money is there before agreeing to anything.
4. The winner tests the rule on the free test page, reads the Chip Check report, then accepts.
5. Judges sign a free message in their wallet when a part is done, or to object. No money moves when they sign.
6. Each time something happens, the escrow feeds 10 yes or no facts into the chip by calling TapeOut's own processor, and pays exactly what the chip's 5 outputs say: part 0, 1, 2, 3, or refund.

The rule text for the hackathon template is six lines:

```
chip HackathonHalves
latch paid0 = paid0 | pay0
latch objected = objected | object
out pay0 = accepted
out pay1 = paid0 & (ok1 | (live & quiet & !(objected | object)))
out refund = expired & !pay1
```

That compiles to 19 NAND gates and 2 memory cells.

## Check it in one minute

You need Node 18 or later. Nothing here touches real money or asks for a key.

Install:

```
npm install
```

Run the three stories end to end on a private local chain:

```
npm run proof
```

It takes about 2 seconds once Hardhat has started, and prints who got paid in each story:

| Story | What happens | Winner gets | Tranche fee | Chip maker | Back to organiser |
|---|---|---|---|---|---|
| Halves | Winner accepts, first 500 pays. Two of three judges sign, second 500 pays | 996.00 | 3.00 | 1.00 | 0.00 |
| Ghosted | Judges never reply. Winner says done and names a live address. 7 quiet days pass, anyone presses Check now, second 500 pays | 996.00 | 3.00 | 1.00 | 0.00 |
| Expired | A judge objects, so silence can no longer pay. The end date passes, the unpaid 500 goes back | 498.00 | 1.50 | 0.50 | 500.00 |

Every story ends with 0.00 left in the escrow, and the script checks each amount against the expected figure.

Click through the whole thing yourself in a browser:

```
npm run demo
```

This starts a local test chain, puts Tranche on it and opens the pages on `http://localhost:8080`. Make a deal, accept it, sign as a judge, skip the clock and watch it pay.

Just want the free test page, with no chain at all:

```
npm run app
```

Then open `http://localhost:8080/test.html`.

## The pages

| Page | What you do there | Wallet |
|---|---|---|
| Test a chip | Pick a template or type a rule, press timeline buttons, watch the pins light and the money move. Read Chip Check. Load any real chip from X Layer by processor and id and run it locally | No |
| Make a deal | Set the parts, payee, judges and dates. The create button stays off until Chip Check says no money can get stuck | Yes |
| Deal | The terms in words, money per part, what happened so far, and buttons by role: accept, declare done, check now, cancel | To act |
| Confirm | For judges: sign "part N is done" or "I object" for free. Anyone can hand the signature in | Yes |
| For organisers | Fee calculator and the three stories | No |
| Library | The templates and rule blocks, with gate counts and guarantees | No |

The test page is also built as one self-contained file (`app/deweb/tranche-test.html`, about 90 KB, no outside links, no network calls), so it can be hosted as a single file.

## Chip Check

Chip Check tries every situation a chip can ever be in, every input and every memory state, and answers seven questions in plain words. When it finds a problem, it gives an example timeline you can replay on the test page.

| Question | Hackathon halves | Freelancer | Grant milestones |
|---|---|---|---|
| Can each part ever be paid? | Yes | Yes | Yes |
| Can a part pay with no confirmer saying yes? | Part 0 on accept, part 1 only if live and quiet | Part 1 only after the quiet window | No |
| Can the organiser take money back before the end date? | No | No | No |
| After the end date, does all money leave the escrow? | Yes | Yes | Yes |
| Can a later part pay before an earlier one? | No | No | No |
| Once someone objects, can money still pay without a confirmer? | No | No | No |

All three are proved over every case, not sampled. The search covers 18, 37 and 54 reachable states. Chip Check works on any rule anyone writes, not just ours.

## Judging criteria

### User value and commercial potential

The people who need this are anyone who has been promised "the rest later": hackathon winners, freelancers waiting on sign-off, grant teams paid by milestone. The people who pay are the ones holding the money: event organisers, clients and grant programmes. For them, Tranche replaces a promise they have to defend in public with money the winner can already see, and a rule that decides instead of them.

Revenue comes from each part paid:

| Who | Share of each paid part | On a 500 part |
|---|---|---|
| Tranche | 0.30% | 1.50 |
| Whoever made the chip | 0.10% | 0.50 |
| The person being paid | 99.60% | 498.00 |

Refunds and cancelled deals cost nothing. The rates are set once when the contract goes on chain and capped in code at 1.00% and 0.50%, so they cannot be raised later. An organiser who wants the winner to receive the full prize adds a little over 0.40% on top, since the fees come out of the paid amount.

How I reach them: hackathon organisers on X Layer first, since they pay in parts already, then grant programmes that pay by milestone. Every deal sends a link to the person being paid, and that person is the next organiser or client.

Why they keep using it: once a rule is taped out, the next deal reuses it with new amounts and dates. Chip makers earn every time their chip pays a deal, so good payout rules have a reason to spread.

### Innovation

TapeOut chips have mostly been used as logic and games. Tranche uses a chip as the contract between two people. The chip's memory cells carry the payment timeline: part 0 is paid, someone objected. So the order of parts and the stickiness of an objection are rules anyone can read in the netlist, not logic hidden in our contract.

Rules are written as short text instead of wiring. The same text always compiles to byte-identical netlist bytes, in the browser and in Node.

Chip Check proves payout guarantees for every case of any rule with this pin layout, before money moves.

Reusable blocks (`InOrder`, `SilenceIsYes`, `LiveOrConfirmed`, `AfterDue`) let a new rule build on old ones, and the chip's maker is paid a royalty through the ownership token TapeOut gives at tape out.

### Ecosystem integration

| TapeOut and X Layer piece | How Tranche uses it |
|---|---|
| TapeOut processor `step()` | The escrow calls the real processor on every beat. It never runs its own copy of the chip |
| TapeOut factory `0x1f09DAeFA827f02CBb40967cc91b259763760761` | A deal can only be created on a processor this factory lists as real |
| TapeOut netlist format (NAND, LATCH, REF records) | The compiler writes it, the simulator reads it, and the wiring picture is drawn from the real bytes |
| Circuit ownership tokens | `ownerOf(circuitId)` decides who gets the 0.10% maker royalty |
| Any taped-out circuit | Any chip with 10 inputs and 5 outputs can be a payout rule, including one drawn on TapeOut's own canvas |
| Live X Layer chips, read only | The test page loads a real chip, for example chip 102 on processor `0xf044d395c91e77459e6b2155015e14f0dd9b349f`, and runs it locally |
| X Layer dollar tokens | USDT `0x1E4a5963aBFD975d8c9021ce480b42188849D41d` and USD₮0 `0x779Ded0c9e1022225f8E0630b35a9b54bE713736` |

On a private copy of X Layer, the real processor `0xCE56B1f17B7C270A0D5e0E8a097Ae5ab71D85BD5` and our simulator gave identical bytes for 500 random beats on each of the three templates, 40 random chips, and chips that call other chips. Tranche paid the Halves story through that real processor. Run it with `npm run test:fork` (the chip-as-block and tape-out checks run with `FORK=1 npx hardhat test test/fork/refblocks.fork.js test/tapeout.test.js`). It needs the public X Layer node to be reachable.

Tranche does not use TapeSend. It was checked: a TapeSend payment proof only covers a transfer from a wallet straight to a container, which an escrow payout is not. Tranche's own events on X Layer (`PartPaid`, `Refunded`, `Beat`) are the receipt.

### Product readiness and user experience

The whole journey works on a local chain: make a deal, tape out, fund, accept, confirm, object, declare done, check now, refund, cancel. An end-to-end test drives Halves, Ghosted and Expired through the real pages in a browser with no console errors (`npm run test:e2e`).

Every page works at phone width with no sideways scroll, buttons and fields are at least 44 pixels, every field is labelled, and text contrast is 4.5 or better.

`npx hardhat test` runs 170 passing tests, covering the contract, compiler, Chip Check, simulator, signatures, SDK and attack cases. The tests that need a private copy of X Layer are skipped there and run with `npm run test:fork` (the chip-as-block and tape-out checks run with `FORK=1 npx hardhat test test/fork/refblocks.fork.js test/tapeout.test.js`).

The `tranche-sdk` package (in `sdk/`) is the same code the pages use: compile, check, build a deal, sign, send and read. See `sdk/README.md`.

## Safety

| What could go wrong | What Tranche does |
|---|---|
| Someone wants to take the money | The contract has no owner, no admin, no pause and no upgrade. Nobody can move money except through the chip |
| A hostile or broken processor | The chip call has a gas cap and strict answer checks. A failed beat changes nothing and does not undo the signatures already recorded |
| Someone sends a call with too little gas to make the chip fail | Every call that runs the chip needs about 3.07M gas free, or it stops with "need more gas" and nothing changes |
| TapeOut breaks `step()` for good | 180 days after the end date, if the chip call still fails, anyone can return the unpaid money to the payer |
| A payout to a blocked address | The amount becomes credit the owner can withdraw later, and the rest of the deal carries on |
| Terms swapped after the fact | The person being paid accepts a fingerprint of every term. Signatures are bound to the deal and its terms |
| Re-entry, tampered signatures, contract wallets that lie | Covered by attack tests, along with random sequences that check the escrow always holds exactly what is unpaid plus credit |

The contract has not had an outside audit.

## What this is not

| It is not | Plain truth |
|---|---|
| A judge of quality | It only knows who signed, what time it is, and whether code exists at an address |
| Proof the product works | "Live" only means some code sits at the named address. The templates trust it only with a quiet window and no objection |
| A court | An objection shuts the silence path. After that only the named confirmers or the end date decide |
| Editable | Once the person being paid accepts, nobody can change the deal. Cancel before then if the terms are wrong |
| Bigger than 4 parts or 8 confirmers | One deal has up to 4 parts and up to 8 confirmers. Bigger deals use two deals |
| Independent of TapeOut | The processor sits behind TapeOut's upgradeable setup. That is why the rescue rule exists |

## Status

| Item | State |
|---|---|
| Contract, compiler, Chip Check, simulator, six pages, SDK | Built and tested locally |
| Equal to the real TapeOut processor | Proved on a private copy of X Layer |
| Tranche on X Layer mainnet | Not deployed yet. The deploy script is written, checks the live factory and tokens first, and sends nothing unless told to |
| A Tranche chip taped out on X Layer mainnet | Not yet. The processor address and circuit id will go here once it is |
| Single-file test page on DeWEB | The file is built. It is not published, because I could not find TapeOut's own publishing steps to follow |
| `tranche-sdk` on npm | Not published yet |

Everything in this repository was built during the X Layer TapeOut Accelerate event.

Will the rest of the money really come? With Tranche, you can run the rule and see for yourself before you agree.
