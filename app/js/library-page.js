import { el, clear, verdictClass, verdictWord } from './dom.js';
import { TEMPLATES, loadTemplate } from './catalog.js';
import { compile } from '/lib/compiler.js';
import { BLOCKS, blockText } from '/lib/blocks.js';
import { showWiring } from './wiring.js';
import { decode } from '/lib/sim.js';
import { checkChip, QUESTIONS } from '/lib/check.js';

function wiringHost(c) {
  const h = el('div');
  const names = {};
  c.latchNames.forEach((n) => (names[c.signals[n]] = n));
  showWiring(h, decode(c.netlistHex, c.nIn, c.nOut), names);
  return h;
}

async function renderTemplates() {
  const host = clear(document.getElementById('templates'));
  host.className = 'cards';
  host.style.gridTemplateColumns = '1fr';
  for (const t of TEMPLATES) {
    const card = el('article', { class: 'card' }, el('h3', null, t.title));
    host.append(card);
    try {
      const text = await loadTemplate(t);
      const c = compile(text);
      const rep = checkChip(c.netlistHex);
      card.append(
        el('p', null, t.what),
        el('p', { class: 'meta' }, `${c.nNand} gates, ${c.nLatch} memory cells. Made by Tranche. Deals using it: none yet. Royalties earned: none yet.`),
        el('details', null, el('summary', null, 'Rule text'), el('pre', { class: 'rule' }, text.trim())),
        el('details', null, el('summary', null, 'Wiring picture'), wiringHost(c)),
        el('div', { class: 'table-wrap' },
          el('table', { class: 'mini' },
            el('thead', null, el('tr', null, el('th', null, 'Question'), el('th', null, 'Answer'))),
            el('tbody', null, Object.keys(QUESTIONS).map((code) => {
              const g = rep.guarantees[code];
              return el('tr', null,
                el('td', null, `${code}. ${g.question}`),
                el('td', null, el('span', { class: verdictClass(g.verdict) }, `${verdictWord(g.verdict)}: ${g.answer}`)),
              );
            })),
          ),
        ),
        el('p', { class: 'meta' }, rep.proved ? `Checked ${rep.states} situations in ${rep.ms} ms.` : 'Sampled, not proved.'),
        el('div', { class: 'go' }, el('a', { class: 'btn', href: `test.html?template=${t.id}` }, 'Test this rule')),
      );
    } catch (e) {
      card.append(el('p', { class: 'err' }, 'Could not load this rule: ' + e.message));
    }
  }
}

function renderBlocks() {
  const host = document.getElementById('blocks');
  host.append(
    el('table', null,
      el('thead', null, el('tr', null, el('th', null, 'Piece'), el('th', null, 'Text'), el('th', null, 'What it does'), el('th', null, 'Used by'))),
      el('tbody', null, Object.keys(BLOCKS).map((n) =>
        el('tr', null,
          el('td', null, n),
          el('td', null, el('code', null, blockText(n).replace(/^block /, ''))),
          el('td', null, BLOCKS[n].about),
          el('td', null, BLOCKS[n].usedBy.join(', ')),
        ),
      )),
    ),
  );
}

renderBlocks();
renderTemplates();
