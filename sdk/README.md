# tranche-sdk

This is the plain list of what the package does.

| Function | Does |
|---|---|
| `compile(ruleText)` | Rule text to a TapeOut netlist |
| `checkChip(netlist)` | Chip Check safety report |
| `buildDeal(options)` and `validateParams(params)` | Build deal terms and check them before any money moves |
| `createClient({ tranche, runner })` | Create, accept, declare done, poke, cancel, rescue, confirm, object, withdraw credit |
| `client.signConfirmation(id, part)` and `signObjection(id)` | Free EIP-712 signatures a confirmer hands to anyone |
| `client.getDeal(id)`, `verifyTerms(id)`, `inputsNow(id)`, `previewBeat(id)`, `events(id)` | Read a deal |
| `termsHash(terms)` | The same hash the contract computes |

Send calls carry a gas limit of 3.5M by default because the contract refuses to run the chip with less free gas.

Not included yet: taping a chip out (the processor's fee and exact call are verified on a fork). Until then create the chip with the processor's own page or tool, then pass its address and circuit id to `buildDeal`.

The package imports the shared modules from `../lib`. Before publishing, copy them into the package folder.
