import { el, clear } from './dom.js';
import { connect, renderActor, signerFor, actorRole, roleOf, plainError } from './local.js';
import { signConfirm, signObject } from '/lib/eip712.js';

const $ = (id) => document.getElementById(id);
const ID = new URLSearchParams(location.search).get('id');
let C = null;
let deal = null;

const say = (id, text, bad) => {
  $(id).className = bad ? 'err' : 'hint';
  $(id).textContent = text;
};

async function load() {
  deal = await C.tranche.getDeal(ID);
  if (Number(deal.state) === 0) throw new Error('There is no deal with that number on this chain.');
  $('body').hidden = false;
  $('deal-link').href = `deal.html?id=${ID}`;
  const addr = C.cfg.accounts[actorRole()];
  const isJudge = deal.confirmers.some((a) => a.toLowerCase() === addr.toLowerCase());
  $('who').textContent = isJudge
    ? `You are acting as ${roleOf(C, addr)}, one of this deal's confirmers.`
    : `You are acting as ${roleOf(C, addr)}, who is not a confirmer on this deal. Switch to a judge above to sign.`;
  $('sign').disabled = !isJudge || Number(deal.state) !== 2;
  $('state-note').textContent = Number(deal.state) === 2 ? '' : Number(deal.state) === 1 ? 'The payee has not accepted yet, so nobody can confirm yet.' : 'This deal is closed.';
  const what = clear($('what'));
  deal.amounts.forEach((a, k) => { if (a > 0n) what.append(el('option', { value: 'part' + k }, `Part ${k} is done`)); });
  what.append(el('option', { value: 'object' }, 'I object'));

  const logs = await C.provider.getLogs({ address: C.cfg.tranche, fromBlock: 0, toBlock: 'latest' });
  const by = [[], [], [], []];
  const objs = [];
  for (const l of logs) {
    let p;
    try { p = C.tranche.interface.parseLog(l); } catch (e) { continue; }
    if (!p || p.args.id === undefined || p.args.id.toString() !== String(ID)) continue;
    if (p.name === 'Confirmed') by[Number(p.args.part)].push(roleOf(C, p.args.signer));
    if (p.name === 'Objected') objs.push(roleOf(C, p.args.signer));
  }
  const st = clear($('stand'));
  deal.amounts.forEach((a, k) => { if (a > 0n) st.append(el('tr', null, el('td', null, 'Part ' + k), el('td', null, by[k].length ? `${by[k].join(', ')} (${by[k].length} of ${deal.threshold} needed)` : `Nobody yet (0 of ${deal.threshold} needed)`))); });
  st.append(el('tr', null, el('td', null, 'Objections'), el('td', null, objs.length ? objs.join(', ') : 'None')));
}

async function sign() {
  const signer = await signerFor(C);
  const addr = await signer.getAddress();
  const what = $('what').value;
  const base = { chainId: C.cfg.chainId, tranche: C.cfg.tranche, dealId: BigInt(ID), termsHash: deal.termsHash };
  say('sign-msg', 'Waiting for the signature...');
  try {
    const msg = what === 'object'
      ? { kind: 'object', deal: ID, signer: addr, signature: await signObject(signer, base) }
      : { kind: 'confirm', deal: ID, part: Number(what.slice(4)), signer: addr, signature: await signConfirm(signer, { ...base, part: Number(what.slice(4)) }) };
    $('sig-out').value = JSON.stringify(msg, null, 2);
    $('submit-signed').disabled = false;
    say('sign-msg', 'Signed. No money moved. Now send it to the deal.');
  } catch (e) {
    say('sign-msg', plainError(e), true);
  }
}

async function submit(text, msgId) {
  let m;
  try {
    m = JSON.parse(text);
  } catch (e) {
    say(msgId, 'That is not a signed message. Paste the whole thing, starting with a curly bracket.', true);
    return;
  }
  if (String(m.deal) !== String(ID)) {
    say(msgId, 'That signature is for a different deal.', true);
    return;
  }
  say(msgId, 'Sending...');
  try {
    // Sent by "Anyone else": the sender does not matter, only the signature does.
    const sender = await signerFor(C, 'other');
    const t = C.tranche.connect(sender);
    const tx = m.kind === 'object' ? await t.object(ID, m.signer, m.signature, { gasLimit: 8000000 }) : await t.confirm(ID, m.part, m.signer, m.signature, { gasLimit: 8000000 });
    await tx.wait();
    say(msgId, 'Sent. The deal counted it. Open the deal to see what the chip did.');
    $('sig-out').value = '';
    $('submit-signed').disabled = true;
    await load();
  } catch (e) {
    say(msgId, plainError(e), true);
  }
}

async function init() {
  if (!ID || !/^\d+$/.test(ID)) {
    $('chain-error').hidden = false;
    $('chain-error').textContent = 'No deal number in the link. Open this page from a deal.';
    return;
  }
  try {
    C = await connect();
    renderActor($('actor-bar'), C, () => load().catch(() => {}));
    await load();
  } catch (e) {
    $('chain-error').hidden = false;
    $('chain-error').textContent = e.message;
    return;
  }
  $('sign').addEventListener('click', sign);
  $('submit-signed').addEventListener('click', () => submit($('sig-out').value, 'sign-msg'));
  $('submit-pasted').addEventListener('click', () => submit($('paste').value, 'submit-msg'));
}

init();
