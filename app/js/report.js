// Draws a Chip Check report as a plain table, with replay buttons for example timelines.
import { el, clear, verdictClass, verdictWord } from './dom.js';
import { QUESTIONS } from '/lib/check.js';

function pickExample(g) {
  if (g.example) return g.example;
  if (g.parts) {
    const p = g.parts.find((x) => x.example && (g.code === 'G1' ? x.answer === 'no' : x.answer === 'yes'));
    if (p) return p.example;
  }
  return null;
}

/** Fills container with the report. onReplay(timelineSteps, code) is called when a replay button is pressed. */
export function renderReport(container, report, onReplay) {
  clear(container);
  if (report.unresolved) {
    container.append(el('p', { class: 'err' }, report.message));
    return;
  }
  container.append(
    el('p', { class: 'status-line' }, report.summary),
    el('p', { class: 'hint' }, `${report.nNand} gates, ${report.nLatch} memory cells (latches). ${report.proved ? report.states + ' situations tried.' : 'Too many memory cells to try them all.'}`),
  );
  const tbody = el('tbody');
  for (const code of Object.keys(QUESTIONS)) {
    const g = report.guarantees[code];
    const ex = pickExample(g);
    const showReplay = ex && (g.verdict === 'bad' || g.verdict === 'warn');
    tbody.append(
      el('tr', null,
        el('td', null, code),
        el('td', null, g.question),
        el('td', null, el('span', { class: verdictClass(g.verdict) }, verdictWord(g.verdict) + ': ' + g.answer)),
        el('td', null,
          g.text,
          showReplay ? el('div', null, el('button', { class: 'btn small', type: 'button', onclick: () => onReplay(ex, code) }, 'Replay this example')) : null,
        ),
      ),
    );
  }
  container.append(
    el('div', { class: 'table-wrap' },
      el('table', null,
        el('thead', null, el('tr', null, el('th', null, 'Code'), el('th', null, 'Question'), el('th', null, 'Answer'), el('th', null, 'In plain words'))),
        tbody,
      ),
    ),
  );
}
