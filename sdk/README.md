# tranche-sdk

tranche-sdk is the JavaScript library behind the Tranche pages. With it you can write a payout rule, check it, set up a deal and drive it from your own code.

It is the same code the browser pages use, so a deal built here hashes, signs and checks exactly the way the app does. It works with ethers v6 in Node and in the browser.

## What it does

| Function | What you get |
|---|---|
| `compile(ruleText)` | A short rule such as `out pay1 = paid0 & ok1` turned into a TapeOut netlist (NAND and LATCH records) |
| `checkChip(netlistHex)` | The Chip Check report: seven plain questions, each answered yes or no, with an example timeline when the answer is a warning |
| `step(...)`, `decode(...)` | Run a chip one beat at a time on your own machine, the same way the TapeOut processor does |
| `validateParams(params, opts)` | The contract's own limits checked before any money moves. Returns a list of problems in words, empty when the terms are fine |
| `buildDeal(options)` | Plain options turned into the exact object `createDeal` takes |
| `termsHash(terms)` | The fingerprint of a deal's terms, worked out the same way the contract does it |
| `createClient({ tranche, runner })` | A client for one Tranche contract (see below) |

## Use it

Install ethers next to it:

```
npm install ethers@6
```

Check a rule before anyone signs anything:

```js
import { compile, checkChip } from 'tranche-sdk';

const chip = compile(`chip Halves
latch paid0 = paid0 | pay0
latch objected = objected | object
out pay0 = accepted
out pay1 = paid0 & (ok1 | (live & quiet & !(objected | object)))
out refund = expired & !pay1`);

const report = checkChip(chip.netlistHex);
console.log(chip.nNand, 'NAND +', chip.nLatch, 'LATCH');
console.log(report.guarantees.G4.text); // "Yes. After the end date, with nobody doing anything more, all the money leaves."
```

Set up and run a deal:

```js
import { buildDeal, validateParams, createClient } from 'tranche-sdk';

const params = buildDeal({
  payee, token, processor, circuitId,
  amounts: [500_000000n, 500_000000n],      // dollar tokens use 6 decimals
  confirmers: [judge1, judge2, judge3], threshold: 2,
  dueAt, quietWindow: 7 * 86400, expiry,
});
const problems = validateParams(params, { payer: await signer.getAddress() });
if (problems.length) throw new Error(problems.join('; '));

const client = createClient({ tranche: trancheAddress, runner: signer });
const { id } = await client.createDeal(params); // approve the token for the total first
```

The person being paid accepts. The client works out the terms hash itself from what the chain stores, and refuses if it does not match:

```js
await payeeClient.accept(id);
```

A judge signs for free, and anyone can hand the signature in:

```js
const sig = await judgeClient.signConfirmation(id, 1);
await anyClient.confirm(id, 1, judge1, sig);
```

Read a deal:

```js
await client.getDeal(id);      // terms, money per part, state
await client.inputsNow(id);    // the 10 facts the chip would see right now
await client.previewBeat(id);  // what the chip would pay if someone pressed Check now
await client.events(id);       // everything that happened, oldest first
```

The client also has `declareDone`, `poke`, `cancel`, `object`, `signObjection`, `rescue`, `withdrawCredit` and `verifyTerms`.

## Things to know

Every send carries a gas limit of 3.5M by default. The contract will not run a chip unless about 3.07M gas is free, so nobody can starve the chip check. You only pay for the gas actually used.

The SDK does not tape out chips yet. Tape the chip out with the processor's own tools, then pass its processor address and circuit id to `buildDeal`.

It is not on npm yet. The package reads the shared rule code from `../lib` in this repository, so use it from here for now.

Nothing in the SDK holds keys. It signs and sends only through the signer you hand it.
