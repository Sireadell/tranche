// Rewrites sdk/abi.js from the compiled contract. Run after changing Tranche.sol: node scripts/build-sdk-abi.js
const fs = require('fs');
const path = require('path');
const art = require('../artifacts/contracts/Tranche.sol/Tranche.json');
const abi = art.abi.filter((x) => x.type !== 'constructor');
const head = '// Generated from the compiled Tranche contract by scripts/build-sdk-abi.js. Do not edit by hand.\n';
fs.writeFileSync(path.join(__dirname, '..', 'sdk', 'abi.js'), head + 'export const TRANCHE_ABI = ' + JSON.stringify(abi, null, 1) + ';\n');
console.log('Wrote sdk/abi.js with ' + abi.length + ' entries');
