// Fee calculator, same maths as the contract: slice = amount * bps / 10000, rounded down,
// on 6-decimal dollar units.
import { el, clear } from './dom.js';

const FEE_BPS = 30n;
const ROYALTY_BPS = 10n;
const $ = (id) => document.getElementById(id);

function fmt(u) {
  const whole = u / 1000000n;
  let frac = (u % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  while (frac.length < 2) frac += '0';
  return whole.toString() + '.' + frac;
}

export function split(amountUnits) {
  const fee = (amountUnits * FEE_BPS) / 10000n;
  const royalty = (amountUnits * ROYALTY_BPS) / 10000n;
  return { fee, royalty, toPayee: amountUnits - fee - royalty };
}

function render() {
  const dollars = Math.max(0, Number($('calc-amount').value) || 0);
  const parts = Math.min(4, Math.max(1, Math.round(Number($('calc-parts').value) || 1)));
  const one = BigInt(Math.round(dollars * 100)) * 10000n;
  const s = split(one);
  const host = clear($('calc-out'));
  const row = (a, b) => host.append(el('tr', null, el('td', null, a), el('td', { class: 'num money' }, b)));
  row('Organiser puts in', fmt(one * BigInt(parts)));
  row('Fee to Tranche, all parts', fmt(s.fee * BigInt(parts)));
  row('Royalty to the chip maker, all parts', fmt(s.royalty * BigInt(parts)));
  row('Winner receives, all parts', fmt(s.toPayee * BigInt(parts)));
}

$('calc-amount').addEventListener('input', render);
$('calc-parts').addEventListener('input', render);
render();
