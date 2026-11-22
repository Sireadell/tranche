const { expect } = require('chai');

describe('one-command proof', () => {
  it('the three stories pay the exact amounts', async () => {
    global.__TRANCHE_NO_MAIN__ = true;
    const { runProof, EXPECTED } = require('../scripts/proof.js');
    const results = await runProof();
    expect(results.map((r) => r.name)).to.deep.equal(['Halves', 'Ghosted', 'Expired']);
    for (const r of results) {
      const e = EXPECTED[r.name];
      for (const k of Object.keys(e)) expect(r[k], r.name + ' ' + k).to.equal(e[k]);
      expect(r.closed, r.name).to.equal(true);
    }
    // exact units on 6 decimals: halves pay 498 + 498 after 1.50 + 1.50 fee and 0.50 + 0.50 royalty
    expect(results[0].payeeGot).to.equal(996_000_000n);
    expect(results[0].fee).to.equal(3_000_000n);
    expect(results[0].royalty).to.equal(1_000_000n);
    expect(results[2].payerNet).to.equal(-500_000_000n);
  });
});
