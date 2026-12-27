// End-to-end UI test: serves the production bundle, launches Helium/Chromium
// via playwright-core, and mocks the Tauri IPC layer with an in-memory vault.
// Run with: npm run build && node tests/e2e.mjs

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { installMock, DEFAULT_THEME } from './mock-tauri.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '..', 'dist');
const outDir = '/tmp/yttrium-e2e';
fs.mkdirSync(outDir, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      let filePath = path.join(distDir, urlPath === '/' ? 'index.html' : urlPath);
      if (!filePath.startsWith(distDir)) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const DATA_IMAGE =
  "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='140'%20height='64'%3E%3Crect%20width='140'%20height='64'%20rx='8'%20fill='%23c2410c'/%3E%3Ctext%20x='70'%20y='38'%20font-size='16'%20text-anchor='middle'%20fill='white'%3Eimage%3C/text%3E%3C/svg%3E";

function makeMinimalPdf(text) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 220] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 20 Tf 40 110 Td (${text}) Tj ET`;
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1').toString('base64');
}

const fixture = {
  vaultPath: '/mock/vault',
  pdfBase64: makeMinimalPdf('Yttrium PDF test'),
  files: {
    'index.md': [
      '# Welcome to Yttrium',
      '',
      'This is a **WYSIWYG** markdown editor with *live preview* and ~~strike~~ plus `inline code`.',
      '',
      'Link to [[sub/other.md|Other note]] and a missing [[missing.md]].',
      '',
      'Also a pdf: [[sub/paper.pdf]].',
      '',
      '- [ ] task one',
      '- [x] done task',
      '- bullet item',
      '',
      '> A quote for you',
      '',
      '```js',
      'const x = 1;',
      '```',
      '',
      '---',
      '',
      '[[folder2/deep/third.md]]',
      '',
    ].join('\n'),
    'sub/other.md': [
      '# Other note',
      '',
      'Back to [[index.md]].',
      '',
      `![pic](${DATA_IMAGE})`,
      '',
      '[external](https://example.com)',
      '',
      '<https://auto.example>',
      '',
    ].join('\n'),
    'folder2/deep/third.md': '# Third\n\nNo links here.\n',
    'sub/paper.pdf': '%PDF-1.4 mock',
  },
  dirs: ['sub', 'folder2', 'folder2/deep', 'emptyfolder'],
  settings: {
    last_vault: '/mock/vault',
    vim_mode: true,
    show_toolbar: true,
    theme: 'default',
    graph_folders: [],
    sidebar_width: null,
  },
  theme: DEFAULT_THEME,
};

let activeBrowser = null;
let activeServer = null;

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail && !cond ? ' — ' + detail : ''}`);
  if (!cond) throw new Error(`Assertion failed: ${name}${detail ? ' — ' + detail : ''}`);
}

async function main() {
  const server = await startServer();
  activeServer = server;
  const port = server.address().port;
  const browser = await chromium.launch({
    executablePath: '/Applications/Helium.app/Contents/MacOS/Helium',
    headless: true,
    args: ['--no-sandbox'],
  });
  activeBrowser = browser;
  const context = await browser.newContext({ viewport: { width: 1280, height: 840 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  await installMock(page, fixture);
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });

  // ------------------------------------------------------------------
  // Boot & vault restore
  // ------------------------------------------------------------------
  await page.waitForFunction(() => document.getElementById('vault-name')?.textContent === 'vault');
  await page.waitForSelector('.tree-row.file[data-path="index.md"]');
  check('Vault folder name shown in sidebar', (await page.textContent('#vault-name')) === 'vault');
  const treeText = await page.textContent('#file-tree');
  check('File tree lists notes and subfolders', treeText.includes('index.md') && treeText.includes('sub') && treeText.includes('folder2'));
  check('Empty state shown when no tab is open', (await page.textContent('#empty-state')).includes('No note open'));
  await page.screenshot({ path: `${outDir}/00-empty-vault.png` });

  // ------------------------------------------------------------------
  // Open note & live preview
  // ------------------------------------------------------------------
  await page.click('.tree-row.file[data-path="index.md"]');
  await page.waitForSelector('.tab.active .tab-title');
  check('Note opens in a tab', (await page.textContent('.tab.active .tab-title')) === 'index');
  await page.waitForSelector('.cm-content');
  check('Editor shows document text', (await page.textContent('.cm-content')).includes('Welcome to Yttrium'));
  check('Status bar shows file path', (await page.textContent('#status-file')) === 'index.md');

  // Live preview checks (cursor is on line 1, so all other lines are rendered)
  await page.waitForSelector('.cm-wikilink-chip[data-wikilink-target="sub/other.md"]');
  const chips = await page.$$eval('.cm-wikilink-chip', (els) =>
    els.map((el) => ({ target: el.dataset.wikilinkTarget, text: el.textContent, missing: el.classList.contains('missing') }))
  );
  check('Wikilink chips rendered with alias', chips.some((c) => c.target === 'sub/other.md' && c.text === 'Other note' && !c.missing));
  check('Missing wikilink marked as missing', chips.some((c) => c.target === 'missing.md' && c.missing));
  check('PDF wikilink rendered as chip', chips.some((c) => c.target === 'sub/paper.pdf'));
  const checkboxes = await page.$$eval('.cm-task-checkbox', (els) => els.map((e) => e.checked));
  check('Task list checkboxes rendered with correct state', checkboxes.length === 2 && checkboxes[0] === false && checkboxes[1] === true);
  check('Horizontal rule rendered as widget', (await page.$('.cm-hr-widget')) !== null);
  check('Heading renders with heading line class', (await page.$('.cm-line.cm-h1')) !== null);
  const collapsedFences = await page.$$('.cm-code-fence-collapsed');
  check('Inactive code fence lines collapsed', collapsedFences.length === 2, `found ${collapsedFences.length}`);
  const strong = await page.$('.cm-strong');
  check('Bold text decorated', strong !== null);
  await page.screenshot({ path: `${outDir}/01-editor-live-preview.png` });

  // Toolbar show/hide toggle in the lower sidebar panel
  check('Markdown toolbar visible by default', await page.$eval('#toolbar', (el) => !el.hidden));
  check('Toolbar toggle defaults to ON', (await page.textContent('#toolbar-toggle-state')) === 'ON');
  await page.click('#toolbar-toggle');
  check('Toolbar toggle hides the markdown toolbar', await page.$eval('#toolbar', (el) => el.hidden));
  check('Toolbar toggle shows OFF', (await page.textContent('#toolbar-toggle-state')) === 'OFF');
  await page.waitForTimeout(450);
  check('Toolbar visibility persisted in settings', (await page.evaluate(() => window.__mock.settings.show_toolbar)) === false);
  await page.click('#toolbar-toggle');
  await page.waitForTimeout(100);
  check('Toolbar toggle shows the toolbar again', await page.$eval('#toolbar', (el) => !el.hidden));
  check('Toolbar toggle shows ON again', (await page.textContent('#toolbar-toggle-state')) === 'ON');

  // Toggle task checkbox
  await page.click('.cm-task-checkbox');
  await page.waitForTimeout(100);
  const contentAfterTask = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('Clicking task checkbox toggles markdown', contentAfterTask.includes('- [x] task one'));
  await page.click('.cm-task-checkbox');
  await page.waitForTimeout(100);
  const contentAfterTask2 = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('Clicking task checkbox again unchecks it', contentAfterTask2.includes('- [ ] task one'));

  // ------------------------------------------------------------------
  // Wikilink navigation
  // ------------------------------------------------------------------
  await page.click('.cm-wikilink-chip[data-wikilink-target="sub/other.md"]');
  await page.waitForFunction(() => document.querySelectorAll('.tab').length === 2);
  check('Clicking wikilink chip opens it in a new tab', (await page.textContent('.tab.active .tab-title')) === 'other');
  check('Second tab shows target note content', (await page.textContent('.cm-content')).includes('Other note'));
  await page.waitForSelector('.cm-image-widget img');
  check('Markdown image rendered as widget on inactive line', (await page.$eval('.cm-image-widget img', (img) => img.src.startsWith('data:image/svg') || img.src.includes('svg'))) === true);
  check('Normal markdown link rendered with link mark', (await page.$$('.cm-link')).length > 0);
  check('Autolink text stays visible on inactive line', (await page.textContent('.cm-content')).includes('auto.example'));
  await page.evaluate(() => { window.__mock.calls.length = 0; });
  await page.locator('.cm-line', { hasText: 'external' }).click({ modifiers: ['Meta'] });
  await page.waitForTimeout(150);
  const urlCalls = await page.evaluate(() => window.__mock.calls.filter((c) => c.cmd === 'open_url'));
  check('Cmd-click on markdown link opens external URL', urlCalls.some((c) => c.args.url === 'https://example.com'), JSON.stringify(urlCalls));
  await page.screenshot({ path: `${outDir}/02-other-note.png` });

  // Switch back to index tab and click missing wikilink
  await page.click('.tab:nth-child(1)');
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'index');
  await page.waitForSelector('.cm-wikilink-chip[data-wikilink-target="missing.md"]');
  await page.click('.cm-wikilink-chip[data-wikilink-target="missing.md"]');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  check('Missing wikilink offers to create note', (await page.textContent('#modal-title')).includes('Note not found'));
  await page.click('#modal-confirm');
  await page.waitForFunction(() => document.querySelectorAll('.tab').length === 3);
  const created = await page.evaluate(() => window.__mock.files['missing.md']);
  check('Missing note created on disk', created === '');
  check('New note opened in its own tab', (await page.textContent('.tab.active .tab-title')) === 'missing');
  await page.click('.tab.active .tab-close');
  await page.waitForFunction(() => document.querySelectorAll('.tab').length === 2);
  check('Closing tab activates a neighbour', (await page.textContent('.tab.active .tab-title')) === 'other');

  // ------------------------------------------------------------------
  // Vim keybindings & autosave
  // ------------------------------------------------------------------
  await page.click('.tab:nth-child(1)');
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'index');
  await page.click('.cm-content');
  await page.waitForFunction(() => document.getElementById('status-vim-mode')?.textContent === 'NORMAL');
  check('Vim mode badge shows NORMAL', (await page.textContent('#status-vim-mode')) === 'NORMAL');
  await page.keyboard.press('g');
  await page.keyboard.press('g');
  await page.keyboard.press('G');
  await page.keyboard.press('o');
  await page.waitForFunction(() => document.getElementById('status-vim-mode')?.textContent === 'INSERT');
  await page.keyboard.type('hello vim world');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('status-vim-mode')?.textContent === 'NORMAL');
  let doc = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('Vim o + insert + Escape inserts a line', doc.includes('hello vim world'));
  await page.waitForTimeout(900);
  let saved = await page.evaluate(() => window.__mock.files['index.md']);
  check('Autosave persists vim edit', saved.includes('hello vim world'));
  // Undo with vim u
  await page.keyboard.press('u');
  await page.waitForTimeout(150);
  doc = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('Vim u undoes change', !doc.includes('hello vim world'));
  // :w command saves
  await page.evaluate(() => { window.__mock.calls.length = 0; });
  await page.keyboard.type(':w');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  const writeCalls = await page.evaluate(() => window.__mock.calls.filter((c) => c.cmd === 'write_file').length);
  check('Vim :w triggers save', writeCalls >= 1, `write calls: ${writeCalls}`);
  await page.waitForTimeout(700);
  saved = await page.evaluate(() => window.__mock.files['index.md']);
  check('File reflects undo after save', !saved.includes('hello vim world'));

  // Toggle vim off
  await page.click('#vim-toggle');
  check('Vim toggle shows OFF', (await page.textContent('#vim-toggle-state')) === 'OFF');
  check('Vim mode badge hidden when vim disabled', await page.$eval('#status-vim-mode', (el) => el.hidden));
  await page.click('.cm-content');
  await page.keyboard.press('Control+End');
  await page.keyboard.type('typed without vim');
  await page.waitForTimeout(150);
  doc = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('Typing works normally with vim disabled', doc.includes('typed without vim'));
  await page.waitForTimeout(800);
  saved = await page.evaluate(() => window.__mock.files['index.md']);
  check('Autosave saved non-vim edit', saved.includes('typed without vim'));
  check('Vim setting persisted', (await page.evaluate(() => window.__mock.settings.vim_mode)) === false);

  // ------------------------------------------------------------------
  // Toolbar, formatting & wikilink insertion
  // ------------------------------------------------------------------
  await page.click('#new-note-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.fill('#modal-input', 'toolbar-test');
  await page.click('#modal-confirm');
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'toolbar-test');
  await page.waitForTimeout(150);
  check('New note created in vault', (await page.evaluate(() => window.__mock.files['toolbar-test.md'])) === '');
  await page.click('.cm-content');
  await page.keyboard.type('Hello world');
  await page.click('.fmt-btn[data-cmd="h1"]');
  doc = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('H1 toolbar adds heading prefix', doc.trim() === '# Hello world', JSON.stringify(doc));
  await page.click('.fmt-btn[data-cmd="h1"]');
  doc = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('H1 toolbar again removes heading prefix', doc.trim() === 'Hello world', JSON.stringify(doc));
  await page.keyboard.press('Meta+a');
  await page.click('.fmt-btn[data-cmd="italic"]');
  doc = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('Italic toolbar wraps selection', doc.trim() === '*Hello world*', JSON.stringify(doc));
  await page.keyboard.press('Meta+ArrowRight');
  // New line & bullet list, task, quote
  await page.keyboard.press('Enter');
  await page.keyboard.type('item one');
  await page.click('.fmt-btn[data-cmd="bullet"]');
  doc = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('Bullet toolbar prefixes line', doc.includes('- item one'), JSON.stringify(doc));
  await page.click('.fmt-btn[data-cmd="task"]');
  doc = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('Task toolbar converts bullet to task', doc.includes('- [ ] item one'), JSON.stringify(doc));
  await page.keyboard.press('Enter');
  await page.keyboard.type('second item');
  await page.click('.fmt-btn[data-cmd="quote"]');
  doc = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('Quote toolbar prefixes line', /^> .*second item/m.test(doc), JSON.stringify(doc));
  await page.click('.fmt-btn[data-cmd="wikilink"]');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.fill('#modal-input', 'index.md');
  await page.click('#modal-confirm');
  await page.waitForTimeout(150);
  doc = await page.evaluate(() => window.__yttriumDebug.state.editor.getContent());
  check('Wikilink toolbar inserts [[index.md]]', doc.includes('[[index.md]]'), JSON.stringify(doc));
  await page.waitForSelector('.cm-wikilink');
  await page.click('.cm-wikilink');
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'index');
  check('Clicking raw wikilink on active line opens target', true);
  await page.screenshot({ path: `${outDir}/03-toolbar-note.png` });

  // switch back
  const tabTitles = await page.$$eval('.tab .tab-title', (els) => els.map((e) => e.textContent));
  const tbIndex = tabTitles.indexOf('toolbar-test');
  await page.click(`.tab:nth-child(${tbIndex + 1})`);
  await page.waitForTimeout(150);

  // ------------------------------------------------------------------
  // Explorer: new folder, new note in folder, rename, delete
  // ------------------------------------------------------------------
  await page.click('#new-folder-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.fill('#modal-input', 'archive');
  await page.click('#modal-confirm');
  await page.waitForSelector('.tree-row.folder[data-path="archive"]');
  check('New folder created and shown in tree', true);

  await page.click('.tree-row.folder[data-path="archive"]', { button: 'right' });
  await page.waitForSelector('#context-menu:not([hidden])');
  await page.click('#context-menu .menu-item:has-text("New Note Here")');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.fill('#modal-input', 'inside');
  await page.click('#modal-confirm');
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'inside');
  check('Note created inside selected subfolder', (await page.evaluate(() => window.__mock.files['archive/inside.md'])) === '');
  check('Status shows nested path', (await page.textContent('#status-file')) === 'archive/inside.md');

  await page.click('.tree-row.folder[data-path="archive"]', { button: 'right' });
  await page.waitForSelector('#context-menu:not([hidden])');
  await page.click('#context-menu .menu-item:has-text("Rename")');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.fill('#modal-input', 'archive2');
  await page.click('#modal-confirm');
  await page.waitForSelector('.tree-row.folder[data-path="archive2"]');
  check('Folder renamed on disk', await page.evaluate(() => Object.prototype.hasOwnProperty.call(window.__mock.files, 'archive2/inside.md') && !Object.prototype.hasOwnProperty.call(window.__mock.files, 'archive/inside.md')));
  check('Open tab path updated after folder rename', (await page.textContent('#status-file')) === 'archive2/inside.md');

  await page.click('.tree-row.folder[data-path="archive2"]', { button: 'right' });
  await page.waitForSelector('#context-menu:not([hidden])');
  await page.click('#context-menu .menu-item:has-text("Delete")');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.click('#modal-confirm');
  await page.waitForFunction(() => !document.querySelector('.tree-row[data-path="archive2"]'));
  check('Folder deleted from disk', await page.evaluate(() => !Object.prototype.hasOwnProperty.call(window.__mock.files, 'archive2/inside.md')));
  check('Tab for deleted note closed', !(await page.$$eval('.tab .tab-title', (els) => els.map((e) => e.textContent))).includes('inside'));

  // File rename via context menu
  await page.click('.tree-row.file[data-path="missing.md"]', { button: 'right' });
  await page.waitForSelector('#context-menu:not([hidden])');
  await page.click('#context-menu .menu-item:has-text("Rename")');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.fill('#modal-input', 'renamed-missing');
  await page.click('#modal-confirm');
  await page.waitForSelector('.tree-row.file[data-path="renamed-missing.md"]');
  check('File rename appends original extension', await page.evaluate(() => Object.prototype.hasOwnProperty.call(window.__mock.files, 'renamed-missing.md') && !Object.prototype.hasOwnProperty.call(window.__mock.files, 'missing.md')));

  // ------------------------------------------------------------------
  // Graph view, scope filtering, drag & node click
  // ------------------------------------------------------------------
  await page.click('#side-tab-graph');
  await page.waitForSelector('#graph-view:not([hidden])');
  await page.waitForFunction(() => document.getElementById('graph-counts')?.textContent.includes('notes'));
  const counts = await page.textContent('#graph-counts');
  check('Graph counts notes, links and scope', /notes/.test(counts) && /links/.test(counts) && counts.includes('whole vault'), counts);
  const canvasData = await page.evaluate(() => {
    const c = document.getElementById('graph-canvas');
    const ctx = c.getContext('2d');
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let opaque = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) opaque++;
    return { opaque, w: c.width, h: c.height };
  });
  check('Graph canvas rendered nodes', canvasData.opaque > 100, JSON.stringify(canvasData));
  await page.screenshot({ path: `${outDir}/04-graph.png` });

  // Drag a node
  const before = await page.evaluate(() => {
    const g = window.__yttriumDebug.state.graphView;
    const node = g.nodes.find((n) => n.id === 'folder2/deep/third.md');
    const s = g.worldToScreen(node.x, node.y);
    const rect = document.getElementById('graph-canvas').getBoundingClientRect();
    return { id: node.id, x: node.x, y: node.y, sx: rect.left + s.x, sy: rect.top + s.y };
  });
  await page.mouse.move(before.sx, before.sy);
  await page.mouse.down();
  await page.mouse.move(before.sx + 90, before.sy - 50, { steps: 8 });
  await page.mouse.up();
  const after = await page.evaluate(() => {
    const g = window.__yttriumDebug.state.graphView;
    const node = g.nodes.find((n) => n.id === 'folder2/deep/third.md');
    return { x: node.x, y: node.y };
  });
  check('Dragging a graph node moves it', Math.hypot(after.x - before.x, after.y - before.y) > 20, JSON.stringify({ before, after }));
  await page.screenshot({ path: `${outDir}/05-graph-dragged.png` });

  // Subfolder scope
  await page.evaluate(() => { window.__mock.calls.length = 0; });
  const subRow = await page.$('.scope-list .scope-row:has-text("sub")');
  await subRow.$('input').then((el) => el.click());
  await page.waitForFunction(() => document.getElementById('graph-counts')?.textContent.includes('folder: sub'));
  const subCounts = await page.textContent('#graph-counts');
  check('Selecting a subfolder filters the graph', subCounts.includes('1 note') && subCounts.includes('folder: sub'), subCounts);
  const scanCall = await page.evaluate(() => window.__mock.calls.filter((c) => c.cmd === 'scan_graph').pop());
  const scanFolders = scanCall?.folders ?? scanCall?.args?.folders;
  check('Backend scan_graph receives subfolder selection', JSON.stringify(scanFolders) === JSON.stringify(['sub']), JSON.stringify(scanCall));
  await page.waitForTimeout(400);
  check('Graph folder selection persisted in settings', JSON.stringify(await page.evaluate(() => window.__mock.settings.graph_folders)) === JSON.stringify(['sub']));
  // Whole folder
  await page.click('.scope-all input');
  await page.waitForFunction(() => document.getElementById('graph-counts')?.textContent.includes('whole vault'));
  check('Whole folder option restores full graph', true);

  // Fit & click node to open note
  await page.click('#graph-fit-btn');
  await page.waitForTimeout(100);
  const nodePos = await page.evaluate(() => {
    const g = window.__yttriumDebug.state.graphView;
    const node = g.nodes.find((n) => n.id === 'sub/other.md');
    const s = g.worldToScreen(node.x, node.y);
    const rect = document.getElementById('graph-canvas').getBoundingClientRect();
    return { x: rect.left + s.x, y: rect.top + s.y };
  });
  await page.mouse.click(nodePos.x, nodePos.y);
  await page.waitForFunction(() => document.getElementById('side-tab-files')?.classList.contains('active'));
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'other');
  check('Clicking a node opens its note in the editor', (await page.textContent('.cm-content')).includes('Other note'));

  // ------------------------------------------------------------------
  // PDF tab
  // ------------------------------------------------------------------
  await page.click('.tree-row.file[data-path="sub/paper.pdf"]');
  await page.waitForSelector('#pdf-view:not([hidden]) .pdf-canvas');
  await page.waitForFunction(() => document.querySelector('.pdf-page-label')?.textContent === '1 / 1');
  await page.waitForFunction(() => document.querySelector('.pdf-status')?.hidden === true);
  const pdfPixels = await page.evaluate(() => {
    const c = document.querySelector('.pdf-canvas');
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 200 && d[i + 1] < 200 && d[i + 2] < 200) dark++;
    return { dark, w: c.width, h: c.height };
  });
  check('PDF renders into an embedded canvas viewer', pdfPixels.w > 100 && pdfPixels.h > 50 && pdfPixels.dark > 100, JSON.stringify(pdfPixels));
  check('PDF viewer shows page count', (await page.textContent('.pdf-page-label')) === '1 / 1');
  check('Toolbar hidden for PDF tab', await page.$eval('#toolbar', (el) => el.hidden));
  check('Active tab is PDF kind', (await page.$('.tab.active .tab-icon.kind-pdf')) !== null);
  await page.screenshot({ path: `${outDir}/06-pdf-tab.png` });
  await page.click('#pdf-view .pdf-toolbar .tool-btn:has-text("Open externally")');
  await page.waitForTimeout(100);
  const openCalls = await page.evaluate(() => window.__mock.calls.filter((c) => c.cmd === 'open_in_default_app'));
  check('PDF open externally button invokes backend', openCalls.some((c) => c.args.rel === 'sub/paper.pdf'));

  // Click PDF wikilink from index tab
  await page.click('.tab:has-text("index")');
  await page.waitForTimeout(150);
  await page.click('.cm-wikilink-chip[data-wikilink-target="sub/paper.pdf"]');
  await page.waitForFunction(() => document.getElementById('pdf-view') && !document.getElementById('pdf-view').hidden);
  await page.waitForSelector('.pdf-canvas-wrap');
  check('Clicking PDF wikilink opens the PDF tab', (await page.textContent('.pdf-toolbar .pdf-name')) === 'sub/paper.pdf');

  // ------------------------------------------------------------------
  // Theme selection: built-in themes (separate CSS files) & custom CSS
  // ------------------------------------------------------------------
  const cssVar = (name) =>
    page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  check('Theme modal defaults to Default theme', (await page.inputValue('#theme-select')) === 'default');
  check('Preset theme CSS is read-only in the editor', await page.$eval('.theme-textarea', (el) => el.readOnly));
  const defaultThemeText = await page.inputValue('.theme-textarea');
  check('Theme modal shows current theme CSS', defaultThemeText.includes('--accent: #c2410c;'));
  // Select GitHub Dark (preview applies immediately)
  await page.selectOption('#theme-select', 'github-dark');
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#2f81f7');
  check('Selecting GitHub Dark previews its CSS file', (await cssVar('--bg')) === '#0d1117');
  check('GitHub Dark CSS shown read-only', await page.$eval('.theme-textarea', (el) => el.readOnly && el.value.includes('#0d1117')));
  await page.screenshot({ path: `${outDir}/07-theme-modal.png` });
  await page.click('#modal-confirm');
  await page.waitForFunction(() => document.getElementById('modal-overlay').hidden);
  check('Saved preset theme applies immediately', (await cssVar('--accent')) === '#2f81f7');
  await page.waitForTimeout(450);
  check('Theme selection persisted in settings', (await page.evaluate(() => window.__mock.settings.theme)) === 'github-dark');

  // Preview another theme and cancel -> original restored
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  check('Theme modal reopens with active preset selected', (await page.inputValue('#theme-select')) === 'github-dark');
  await page.selectOption('#theme-select', 'monokai');
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#fd971f');
  await page.click('#modal-cancel');
  await page.waitForFunction(() => document.getElementById('modal-overlay').hidden);
  check('Cancelling theme preview restores previous theme', (await cssVar('--accent')) === '#2f81f7');

  // Copy GitHub Dark to Custom CSS and edit it
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.click('#theme-copy-custom');
  await page.waitForFunction(() => document.getElementById('theme-select').value === 'custom');
  check('Copy to Custom CSS makes the textarea editable', await page.$eval('.theme-textarea', (el) => !el.readOnly && el.value.includes('--accent: #2f81f7;')));
  const editedCustom = (await page.inputValue('.theme-textarea')).replace('--accent: #2f81f7;', '--accent: #ff00aa;');
  await page.fill('.theme-textarea', editedCustom);
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#ff00aa');
  check('Custom CSS previews live while typing', (await cssVar('--accent')) === '#ff00aa');
  check('Confirm button switches to Save Custom CSS', (await page.textContent('#modal-confirm')) === 'Save Custom CSS');
  await page.click('#modal-confirm');
  await page.waitForFunction(() => document.getElementById('modal-overlay').hidden);
  check('Custom theme saved through backend', (await page.evaluate(() => window.__mock.theme)).includes('--accent: #ff00aa;'));
  await page.waitForTimeout(450);
  check('Custom theme selection persisted', (await page.evaluate(() => window.__mock.settings.theme)) === 'custom');
  check('Custom theme remains applied', (await cssVar('--accent')) === '#ff00aa');

  // Reset Custom CSS in modal, cancel -> custom remains applied
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  check('Theme modal reopens on Custom CSS', (await page.inputValue('#theme-select')) === 'custom');
  check('Custom CSS is editable on reopen', await page.$eval('.theme-textarea', (el) => !el.readOnly && el.value.includes('--accent: #ff00aa;')));
  await page.click('#theme-reset-custom');
  await page.waitForFunction(() => document.querySelector('.theme-textarea')?.value.includes('--accent: #c2410c;'));
  check('Reset Custom CSS loads Default theme CSS', (await page.inputValue('.theme-textarea')).includes('--accent: #c2410c;'));
  await page.click('#modal-cancel');
  await page.waitForFunction(() => document.getElementById('modal-overlay').hidden);
  check('Cancelling reset keeps saved custom theme', (await cssVar('--accent')) === '#ff00aa');

  // Reset Custom CSS and save
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.click('#theme-reset-custom');
  await page.waitForFunction(() => document.querySelector('.theme-textarea')?.value.includes('--accent: #c2410c;'));
  await page.click('#modal-confirm');
  await page.waitForFunction(() => document.getElementById('modal-overlay').hidden);
  check('Saved custom reset matches Default CSS', (await page.evaluate(() => window.__mock.theme)).includes('--accent: #c2410c;'));
  check('Saved custom reset applies immediately', (await cssVar('--accent')) === '#c2410c');

  // Switch back to a built-in preset
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.selectOption('#theme-select', 'default');
  await page.click('#modal-confirm');
  await page.waitForFunction(() => document.getElementById('modal-overlay').hidden);
  await page.waitForTimeout(450);
  check('Switching back to Default persists preset', (await page.evaluate(() => window.__mock.settings.theme)) === 'default');

  // ------------------------------------------------------------------
  // Toggle vim back on and check persistence
  // ------------------------------------------------------------------
  await page.click('#vim-toggle');
  check('Vim toggle shows ON again', (await page.textContent('#vim-toggle-state')) === 'ON');
  await page.waitForTimeout(500);
  check('Saved settings keep vim_mode true', (await page.evaluate(() => window.__mock.settings.vim_mode)) === true);
  check('Saved settings keep last_vault', (await page.evaluate(() => window.__mock.settings.last_vault)) === '/mock/vault');

  await page.screenshot({ path: `${outDir}/08-final.png` });

  check('No uncaught page errors', pageErrors.length === 0, pageErrors.join('\n'));

  // ------------------------------------------------------------------
  // First-run welcome flow & opening a folder
  // ------------------------------------------------------------------
  const context2 = await browser.newContext({ viewport: { width: 1280, height: 840 }, deviceScaleFactor: 2 });
  const page2 = await context2.newPage();
  const page2Errors = [];
  page2.on('pageerror', (e) => page2Errors.push(String(e)));
  const fixture2 = {
    vaultPath: '/mock/vault2',
    pickFolder: '/mock/vault2',
    files: {
      'welcome.md': '# Welcome note\n\nOpened via folder picker.\n',
      'notes.txt': 'plain text file\n',
    },
    dirs: ['docs'],
    settings: {
      last_vault: null,
      vim_mode: true,
      show_toolbar: true,
      theme: 'default',
      graph_folders: [],
      sidebar_width: null,
    },
    theme: DEFAULT_THEME,
  };
  await installMock(page2, fixture2);
  await page2.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page2.waitForSelector('.welcome');
  check('Welcome screen shown on first run', (await page2.textContent('.welcome')).includes('Yttrium'));
  await page2.screenshot({ path: `${outDir}/09-welcome.png` });
  await page2.click('.welcome .btn.primary');
  await page2.waitForFunction(() => document.getElementById('vault-name')?.textContent === 'vault2');
  await page2.waitForSelector('.tree-row.file[data-path="welcome.md"]');
  check('Folder picker opens chosen folder', (await page2.textContent('#file-tree')).includes('welcome.md'));
  await page2.click('.tree-row.file[data-path="notes.txt"]');
  await page2.waitForTimeout(150);
  const nonMdCalls = await page2.evaluate(() => window.__mock.calls.filter((c) => c.cmd === 'open_in_default_app'));
  check('Non-markdown file opens with default app', nonMdCalls.some((c) => c.args.rel === 'notes.txt'), JSON.stringify(nonMdCalls));
  check('Non-markdown file does not create an editor tab', (await page2.$$('.tab')).length === 0);
  await page2.click('.tree-row.file[data-path="welcome.md"]');
  await page2.waitForSelector('.tab.active');
  check('Markdown note opens after folder picker', (await page2.textContent('.cm-content')).includes('Welcome note'));
  check('No uncaught page errors (welcome flow)', page2Errors.length === 0, page2Errors.join('\n'));
  await context2.close();

  console.log(`\nAll ${results.length} checks passed. Screenshots in ${outDir}`);
  await browser.close();
  server.close();
}

main().catch(async (err) => {
  console.error('\nE2E FAILED:', err.stack || err);
  try { await activeBrowser?.close(); } catch (_) { /* ignore */ }
  try { activeServer?.close(); } catch (_) { /* ignore */ }
  process.exitCode = 1;
});
