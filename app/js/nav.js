// Marks the page you are on, and shows pages that are not built yet as plain text.
// Add a page name to BUILT when its file exists.
const BUILT = new Set(['make.html']);
const here = location.pathname.split('/').pop() || 'index.html';
const nav = document.querySelector('.site-nav');
if (nav) {
  for (const a of nav.querySelectorAll('a')) {
    const target = a.getAttribute('href').split('?')[0];
    if (target === here) a.setAttribute('aria-current', 'page');
    if (a.dataset.optional && !BUILT.has(target)) {
      const s = document.createElement('span');
      s.textContent = a.textContent + ' (coming soon)';
      a.replaceWith(s);
    }
  }
}
