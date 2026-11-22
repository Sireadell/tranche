// Builds app/deweb/tranche-test.html: the Test a chip page as ONE file with its CSS, rule
// compiler, evaluator, Chip Check and wiring picture inside. No network, no outside links,
// so it opens from disk and can be stored as a single site file.
// Run: node app/deweb/build.cjs
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const modules = [
  ['pins', 'lib/pins.js'],
  ['sim', 'lib/sim.js'],
  ['blocks', 'lib/blocks.js'],
  ['compiler', 'lib/compiler.js'],
  ['check', 'lib/check.js'],
  ['dom', 'app/js/dom.js'],
  ['catalog', 'app/js/catalog.js'],
  ['report', 'app/js/report.js'],
  ['wiring', 'app/js/wiring.js'],
  ['test-page', 'app/js/test-page.js'],
];

const templates = {};
for (const f of fs.readdirSync(path.join(root, 'lib', 'templates'))) {
  if (f.endsWith('.chip')) templates[f.replace(/\.chip$/, '')] = read('lib/templates/' + f);
}

const base = (spec) => spec.split('/').pop().replace(/\.js$/, '');

function transform(name, src) {
  if (name === 'catalog') {
    src = src.replace(/export async function loadTemplate[\s\S]*$/, "export async function loadTemplate(t) { return TEMPLATE_TEXT[t.id]; }\nconst TEMPLATE_TEXT = " + JSON.stringify(templates) + ';\n');
  }
  // the SVG namespace is an identifier, not a link; split it so the file has no http text at all
  src = src.split("'http://www.w3.org/2000/svg'").join("'http:' + '//www.w3.org/2000/svg'");
  const exportsList = [];
  // imports
  src = src.replace(/^import\s+\*\s+as\s+(\w+)\s+from\s+'([^']+)';?$/gm, (m, ns, spec) => `const ${ns} = __req('${base(spec)}');`);
  src = src.replace(/^import\s+\{([^}]*)\}\s+from\s+'([^']+)';?$/gm, (m, names, spec) => {
    const parts = names.split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.replace(/\s+as\s+/, ': '));
    return `const { ${parts.join(', ')} } = __req('${base(spec)}');`;
  });
  // exports
  src = src.replace(/^export\s+(async\s+function|function|class|const|let)\s+(\w+)/gm, (m, kind, id) => {
    exportsList.push(id);
    return `${kind} ${id}`;
  });
  src = src.replace(/^export\s+\{([^}]*)\};?$/gm, (m, names) => {
    names.split(',').map((x) => x.trim()).filter(Boolean).forEach((x) => exportsList.push(x));
    return '';
  });
  if (/^export\s/m.test(src)) throw new Error('Unhandled export form in ' + name);
  if (/^import\s/m.test(src)) throw new Error('Unhandled import form in ' + name);
  const tail = exportsList.map((e) => `__exp.${e} = ${e};`).join(' ');
  return `__def('${name}', function (__exp, __req) {\n${src}\n${tail}\n});`;
}

// chain.js is left out: this copy never touches the network.
const chainStub = `__def('chain', function (__exp) { const no = async () => { throw new Error('Loading a chip from X Layer is not available in this offline copy.'); }; __exp.loadWithRefs = no; __exp.loadCircuit = no; });`;

let js = '(function () {\n"use strict";\nconst __mods = {}; const __cache = {};\nfunction __def(n, f) { __mods[n] = f; }\nfunction __req(n) { if (!__cache[n]) { const e = {}; __cache[n] = e; __mods[n](e, __req); } return __cache[n]; }\n';
js += chainStub + '\n';
for (const [name, file] of modules) {
  let src = read(file);
  js += transform(name, src) + '\n';
}
js += "__req('test-page');\n})();\n";

let html = read('app/test.html');
const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>') + 7);
let body = main
  .replace(/<details id="live-box">[\s\S]*?<\/details>/, '<p class="hint">This is the offline copy. Loading a real chip from X Layer needs the full page.</p><div hidden><input id="live-proc"><input id="live-id"><button id="live-load"></button><button id="live-example"></button><p id="live-status"></p></div>');
const css = read('app/css/site.css');
const out = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tranche: test a chip</title>
<meta name="description" content="Run a payout rule on your own computer and see where the money goes. One file, no network.">
<link rel="icon" href="data:,">
<style>
${css}
</style>
</head>
<body>
<header class="site-head"><div class="wrap"><span class="brand">Tranche</span><nav class="site-nav" aria-label="Main"><span>Test a chip, offline copy</span></nav></div></header>
${body}
<footer class="site-foot"><div class="wrap"><p>Everything on this page runs on your own computer. This single file needs no network.</p></div></footer>
<script>
${js}</script>
</body>
</html>
`;
const file = path.join(__dirname, 'tranche-test.html');
fs.writeFileSync(file, out);
const kb = Buffer.byteLength(out) / 1024;
const links = (out.match(/https?:\/\//g) || []).length;
console.log(`Wrote ${path.relative(root, file)}: ${kb.toFixed(1)} KB, ${links} outside links`);
if (kb > 300 || links) {
  console.error('Too big or has outside links');
  process.exit(1);
}
