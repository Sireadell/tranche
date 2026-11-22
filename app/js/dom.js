// Small helpers for building page parts without innerHTML.
export function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

const VERDICT_WORD = { ok: 'Good', bad: 'Problem', warn: 'Be aware', note: 'Note' };
export const verdictClass = (v) => 's-' + (v === 'ok' ? 'ok' : v === 'bad' ? 'bad' : v === 'warn' ? 'warn' : 'note');
export const verdictWord = (v) => VERDICT_WORD[v] || 'Note';
