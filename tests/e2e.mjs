// End-to-end UI test: serves the production bundle, launches Helium/Chromium
// via playwright-core, and mocks the Tauri IPC layer with an in-memory folder.
// Run with: npm run build && node tests/e2e.mjs

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { installMock } from './mock-tauri.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '..', 'dist');
const themesDir = path.resolve(__dirname, '..', 'themes');
const outDir = '/tmp/yttrium-e2e';
fs.mkdirSync(outDir, { recursive: true });

const BUILTIN_THEME_ORDER = [
  'default',
  'github-light',
  'github-dark',
  'catppuccin-mocha',
  'catppuccin-latte',
  'monokai',
  'dracula',
  'nord',
  'gruvbox-dark',
  'gruvbox-light',
  'solarized-light',
  'solarized-dark',
  'one-dark',
  'tokyo-night',
];
const BUILTIN_THEME_NAMES = {
  default: 'Default (Yttrium)',
  'github-light': 'GitHub Light',
  'github-dark': 'GitHub Dark',
  'catppuccin-mocha': 'Catppuccin Mocha',
  'catppuccin-latte': 'Catppuccin Latte',
  monokai: 'Monokai',
  dracula: 'Dracula',
  nord: 'Nord',
  'gruvbox-dark': 'Gruvbox Dark',
  'gruvbox-light': 'Gruvbox Light',
  'solarized-light': 'Solarized Light',
  'solarized-dark': 'Solarized Dark',
  'one-dark': 'One Dark',
  'tokyo-night': 'Tokyo Night',
};

function loadThemeFixtures() {
  return BUILTIN_THEME_ORDER.map((id) => {
    const css = fs.readFileSync(path.join(themesDir, `${id}.css`), 'utf8');
    return {
      id,
      name: BUILTIN_THEME_NAMES[id] || id,
      css,
      builtin: true,
      defaultCss: css,
    };
  });
}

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

function makeMinimalPdf(textOrPages) {
  const texts = Array.isArray(textOrPages) ? textOrPages : [textOrPages];
  const pageCount = texts.length;
  const fontId = 3 + pageCount * 2;
  const objects = [];
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  const kids = texts.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objects[1] = `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`;
  texts.forEach((text, i) => {
    const pageId = 3 + i * 2;
    const streamId = pageId + 1;
    objects[pageId - 1] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 220] /Contents ${streamId} 0 R ` +
      `/Resources << /Font << /F1 ${fontId} 0 R >> >> >>`;
    const stream = `BT /F1 20 Tf 40 110 Td (${text}) Tj ET`;
    objects[streamId - 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  objects[fontId - 1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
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
  folderPath: '/mock/folder',
  pdfBase64: makeMinimalPdf('Yttrium PDF test'),
  pdfFiles: {
    'sub/second.pdf': makeMinimalPdf([
      'Second PDF page one',
      'Second PDF page two',
      'Second PDF page three',
    ]),
  },
  files: {
    'index.md': [
      '# Welcome to Yttrium',
      '',
      'This is a **WYSIWYG** markdown editor with *live preview* and ~~strike~~ plus `inline code`.',
      '',
      'Link to [[sub/other.md|Other note]] and a missing [[missing.md]].',
      '',
      'Jump to [the quote](#a-quote-for-you).',
      '',
      'Also a pdf: [[sub/paper.pdf]].',
      '',
      '- [ ] task one',
      '- [x] done task',
      '- bullet item',
      '',
      '| Name | Role | Score |',
      '| :--- | :---: | ---: |',
      '| Alice | **Dev** | 10 |',
      '| Bob | `QA` [site](https://example.com/table) | 8 |',
      '',
      '## A quote for you',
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
      '[Back to welcome](../index.md#welcome-to-yttrium)',
      '',
      '## Target Section',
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
    'sub/second.pdf': '%PDF-1.4 mock',
  },
  dirs: ['sub', 'folder2', 'folder2/deep', 'emptyfolder'],
  settings: {
    last_folder: '/mock/folder',
    vim_mode: true,
    show_toolbar: true,
    theme: 'default',
    zoom: 1,
    graph_folders: [],
    sidebar_width: null,
  },
  themes: loadThemeFixtures(),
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
  // ------------------------------------------------------------------
  // CLI scripts (scripts/ytt and scripts/install-cli.sh)
  // ------------------------------------------------------------------
  const yttScript = path.resolve(__dirname, '..', 'scripts', 'ytt');
  const installScript = path.resolve(__dirname, '..', 'scripts', 'install-cli.sh');
  for (const script of [yttScript, installScript]) {
    const res = spawnSync('sh', ['-n', script], { encoding: 'utf8' });
    check(`CLI script syntax valid: ${path.basename(script)}`, res.status === 0, res.stderr);
  }
  let cliRes = spawnSync('sh', [yttScript, '--help'], { encoding: 'utf8' });
  check('ytt --help prints usage', cliRes.status === 0 && cliRes.stdout.includes('Usage: ytt'));
  cliRes = spawnSync('sh', [yttScript, '/definitely/missing/folder/xyz'], { encoding: 'utf8' });
  check('ytt errors for a missing folder', cliRes.status !== 0 && cliRes.stderr.includes('not a folder'));
  cliRes = spawnSync('sh', [yttScript, 'one', 'two'], { encoding: 'utf8' });
  check('ytt rejects extra arguments', cliRes.status !== 0 && cliRes.stderr.includes('too many arguments'));

  // install-cli.sh into a temp directory
  const tmpInstall = fs.mkdtempSync(path.join(os.tmpdir(), 'ytt-install-test-'));
  cliRes = spawnSync('sh', [installScript, '--dest', tmpInstall], { encoding: 'utf8' });
  const installedYtt = path.join(tmpInstall, 'ytt');
  check(
    'install-cli.sh installs an executable ytt script',
    cliRes.status === 0 &&
      fs.existsSync(installedYtt) &&
      (fs.statSync(installedYtt).mode & 0o111) !== 0 &&
      fs.readFileSync(installedYtt, 'utf8').includes('Usage: ytt'),
    cliRes.stderr
  );

  // macOS branch: fake `uname` + `open` verify the launch command/args.
  const tmpMac = fs.mkdtempSync(path.join(os.tmpdir(), 'ytt-mac-test-'));
  const macBin = path.join(tmpMac, 'bin');
  fs.mkdirSync(macBin);
  fs.writeFileSync(path.join(macBin, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 });
  fs.writeFileSync(
    path.join(macBin, 'open'),
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${tmpMac}/open-args.txt"\n`,
    { mode: 0o755 }
  );
  const fakeApp = path.join(tmpMac, 'Yttrium.app');
  fs.mkdirSync(fakeApp);
  cliRes = spawnSync('sh', [yttScript, '.'], {
    cwd: tmpMac,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${macBin}:${process.env.PATH}`, YTTRIUM_APP: fakeApp },
  });
  const openArgs = fs.existsSync(path.join(tmpMac, 'open-args.txt'))
    ? fs.readFileSync(path.join(tmpMac, 'open-args.txt'), 'utf8')
    : '';
  check(
    'ytt (macOS) launches app with -n and --open-folder <abs path>',
    cliRes.status === 0 &&
      openArgs.includes('-n') &&
      openArgs.includes(fakeApp) &&
      openArgs.includes('--open-folder') &&
      openArgs.includes(fs.realpathSync(tmpMac)),
    `${cliRes.stderr}\n${openArgs}`
  );

  // Linux branch: fake `uname` + fake YTTRIUM_BIN verify detached launch args.
  const tmpLinux = fs.mkdtempSync(path.join(os.tmpdir(), 'ytt-linux-test-'));
  const linuxBin = path.join(tmpLinux, 'bin');
  fs.mkdirSync(linuxBin);
  fs.writeFileSync(path.join(linuxBin, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 });
  const fakeYttrium = path.join(tmpLinux, 'yttrium');
  fs.writeFileSync(
    fakeYttrium,
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${tmpLinux}/bin-args.txt"\n`,
    { mode: 0o755 }
  );
  cliRes = spawnSync('sh', [yttScript, '.'], {
    cwd: tmpLinux,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${linuxBin}:${process.env.PATH}`, YTTRIUM_BIN: fakeYttrium },
  });
  for (let i = 0; i < 20 && !fs.existsSync(path.join(tmpLinux, 'bin-args.txt')); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const binArgs = fs.existsSync(path.join(tmpLinux, 'bin-args.txt'))
    ? fs.readFileSync(path.join(tmpLinux, 'bin-args.txt'), 'utf8')
    : '';
  check(
    'ytt (Linux) launches binary with --open-folder <abs path>',
    cliRes.status === 0 &&
      binArgs.includes('--open-folder') &&
      binArgs.includes(fs.realpathSync(tmpLinux)),
    `${cliRes.stderr}\n${binArgs}`
  );
  for (const dir of [tmpInstall, tmpMac, tmpLinux]) {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  await installMock(page, fixture);
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });

  // ------------------------------------------------------------------
  // Boot & folder restore
  // ------------------------------------------------------------------
  await page.waitForFunction(() => document.getElementById('folder-name')?.textContent === 'folder');
  await page.waitForSelector('.tree-row.file[data-path="index.md"]');
  check('Folder folder name shown in sidebar', (await page.textContent('#folder-name')) === 'folder');
  const treeText = await page.textContent('#file-tree');
  check('File tree lists notes and subfolders', treeText.includes('index.md') && treeText.includes('sub') && treeText.includes('folder2'));
  const treeIndent = await page.evaluate(() => {
    const pad = (path) => {
      const row = document.querySelector(`.tree-row.file[data-path="${path}"]`);
      return row ? parseFloat(getComputedStyle(row).paddingLeft) : NaN;
    };
    return { root: pad('index.md'), sub: pad('sub/other.md'), deep: pad('folder2/deep/third.md') };
  });
  check(
    'Subfolder contents are indented in the file tree',
    treeIndent.sub >= treeIndent.root + 12 && treeIndent.deep > treeIndent.sub,
    JSON.stringify(treeIndent)
  );
  check('Empty state shown when no tab is open', (await page.textContent('#empty-state')).includes('No note open'));
  await page.screenshot({ path: `${outDir}/00-empty-folder.png` });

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

  // GFM tables render as HTML when the cursor is outside the table.
  await page.waitForSelector('.cm-table-widget table');
  const tableInfo = await page.evaluate(() => {
    const table = document.querySelector('.cm-table-widget table');
    const headers = Array.from(table.querySelectorAll('thead th')).map((th) => ({
      text: th.textContent.trim(),
      align: th.dataset.align || '',
    }));
    const rows = Array.from(table.querySelectorAll('tbody tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td')).map((td) => ({
        text: td.textContent.trim(),
        html: td.innerHTML,
        align: td.dataset.align || '',
      }))
    );
    return { headers, rows, cellCount: table.querySelectorAll('th, td').length };
  });
  check(
    'Markdown table renders as an HTML table',
    tableInfo.headers.length === 3 &&
      tableInfo.headers[0].text === 'Name' &&
      tableInfo.headers[1].text === 'Role' &&
      tableInfo.headers[2].text === 'Score' &&
      tableInfo.headers[0].align === 'left' &&
      tableInfo.headers[1].align === 'center' &&
      tableInfo.headers[2].align === 'right' &&
      tableInfo.rows.length === 2 &&
      tableInfo.rows[0][0].text === 'Alice' &&
      tableInfo.rows[1][0].text === 'Bob' &&
      tableInfo.cellCount === 9,
    JSON.stringify(tableInfo)
  );
  check(
    'Table cells render bold/code formatting and column alignment',
    tableInfo.rows[0][1].html.includes('<strong>Dev</strong>') &&
      tableInfo.rows[0][2].align === 'right' &&
      tableInfo.rows[1][1].html.includes('<code>QA</code>') &&
      tableInfo.rows[1][1].html.includes('cm-table-link') &&
      tableInfo.rows[1][1].align === 'center',
    JSON.stringify(tableInfo.rows)
  );

  // All link kinds show a pointer cursor and the follow tooltip.
  const linkStyles = await page.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel);
      return el
        ? { cursor: getComputedStyle(el).cursor, title: el.getAttribute('title') }
        : null;
    };
    return {
      markdown: pick('.cm-link'),
      wiki: pick('.cm-wikilink-chip'),
      table: pick('.cm-table-link'),
    };
  });
  check(
    'All link types show pointer cursor and follow tooltip',
    linkStyles.markdown &&
      linkStyles.markdown.cursor === 'pointer' &&
      linkStyles.markdown.title === 'Cmd+Click to follow' &&
      linkStyles.wiki &&
      linkStyles.wiki.cursor === 'pointer' &&
      linkStyles.wiki.title === 'Cmd+Click to follow' &&
      linkStyles.table &&
      linkStyles.table.cursor === 'pointer' &&
      linkStyles.table.title === 'Cmd+Click to follow',
    JSON.stringify(linkStyles)
  );

  // Tables expose draggable handles on every column/row edge and border.
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.cm-table-resize-handle')).every(
      (h) => h.style.left !== '' && h.style.top !== ''
    )
  );
  const measureTable = () =>
    page.evaluate(() => {
      const table = document.querySelector('.cm-table-widget table');
      return {
        tableWidth: table.getBoundingClientRect().width,
        colWidths: Array.from(table.querySelectorAll('thead th')).map(
          (th) => th.getBoundingClientRect().width
        ),
        rowHeights: Array.from(table.querySelectorAll('tr')).map(
          (tr) => tr.getBoundingClientRect().height
        ),
        colHandles: document.querySelectorAll('.cm-table-resize-v').length,
        rowHandles: document.querySelectorAll('.cm-table-resize-row').length,
      };
    });
  const dragHandle = async (selector, dx, dy) => {
    const locator = page.locator(selector);
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(80);
  };
  const beforeResize = await measureTable();
  check(
    'Table has resize handles on all column and row borders',
    beforeResize.colHandles === 4 && beforeResize.rowHandles === 4,
    JSON.stringify(beforeResize)
  );
  await dragHandle('.cm-table-resize-v[data-boundary="1"]', 50, 0);
  const afterColResize = await measureTable();
  check(
    'Dragging an inner vertical border resizes the column and table width',
    Math.abs(afterColResize.colWidths[0] - beforeResize.colWidths[0] - 50) < 4 &&
      Math.abs(afterColResize.tableWidth - beforeResize.tableWidth - 50) < 4,
    JSON.stringify({ beforeResize, afterColResize })
  );
  await dragHandle('.cm-table-resize-row[data-boundary="1"]', 0, 24);
  const afterRowResize = await measureTable();
  check(
    'Dragging an inner horizontal border resizes the row height',
    Math.abs(afterRowResize.rowHeights[0] - beforeResize.rowHeights[0] - 24) < 4,
    JSON.stringify({ beforeResize, afterRowResize })
  );
  await dragHandle('.cm-table-resize-v[data-boundary="3"]', 24, 0);
  const afterOuterColResize = await measureTable();
  check(
    'Dragging the outer right edge resizes the last column',
    Math.abs(
      afterOuterColResize.colWidths[2] - afterRowResize.colWidths[2] - 24
    ) < 4,
    JSON.stringify({ afterRowResize, afterOuterColResize })
  );
  await dragHandle('.cm-table-resize-row[data-boundary="3"]', 0, 16);
  const afterOuterRowResize = await measureTable();
  check(
    'Dragging the outer bottom edge resizes the last row',
    Math.abs(
      afterOuterRowResize.rowHeights[2] - afterOuterColResize.rowHeights[2] - 16
    ) < 4,
    JSON.stringify({ afterOuterColResize, afterOuterRowResize })
  );

  // Clicking the rendered table switches that block back to raw Markdown.
  await page.click('.cm-table-widget td');
  await page.waitForFunction(() => !document.querySelector('.cm-table-widget'));
  check(
    'Clicking a rendered table reveals raw Markdown for editing',
    (await page.textContent('.cm-content')).includes('| Name | Role | Score |')
  );
  await page.keyboard.press('g');
  await page.keyboard.press('g');
  await page.waitForSelector('.cm-table-widget table');
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.cm-table-resize-handle')).every(
      (h) => h.style.left !== '' && h.style.top !== ''
    )
  );
  const afterRerender = await measureTable();
  check(
    'Resized table keeps its dimensions after re-render',
    Math.abs(afterRerender.tableWidth - afterOuterRowResize.tableWidth) < 2 &&
      Math.abs(afterRerender.rowHeights[2] - afterOuterRowResize.rowHeights[2]) < 2,
    JSON.stringify({ afterOuterRowResize, afterRerender })
  );
  check('Table re-renders after moving the cursor away', true);
  await page.screenshot({ path: `${outDir}/01-editor-live-preview.png` });

  // Ctrl+click on a same-document section link jumps to the heading.
  await page.locator('.cm-link', { hasText: 'the quote' }).click({ modifiers: ['Control'] });
  await page.waitForTimeout(150);
  const jumpedLine = await page.evaluate(() => {
    const v = window.__yttriumDebug.state.editor.view;
    return v.state.doc.lineAt(v.state.selection.main.head).text;
  });
  check('Ctrl+click on a section link jumps to the heading', jumpedLine.includes('A quote for you'), jumpedLine);
  await page.keyboard.press('g');
  await page.keyboard.press('g');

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

  // Interface zoom (Cmd + / Cmd - / Cmd 0 on macOS)
  check('Interface zoom starts at 100%', (await page.evaluate(() => document.body.style.zoom || '1')) === '1');
  await page.keyboard.press('Meta+=');
  await page.waitForFunction(() => document.body.style.zoom === '1.1');
  check('Cmd + zooms interface in to 110%', (await page.evaluate(() => document.body.style.zoom)) === '1.1');
  const zoomHandleAlignment = () =>
    page.evaluate(() => {
      const handle = document.querySelector('.cm-table-resize-v[data-boundary="1"]');
      const firstHeader = document.querySelector('.cm-table-widget thead th');
      const hr = handle.getBoundingClientRect();
      const tr = firstHeader.getBoundingClientRect();
      return Math.abs(hr.left + hr.width / 2 - tr.right);
    });
  const alignAt110 = await zoomHandleAlignment();
  check('Table column resize handles align at 110% zoom', alignAt110 < 2, String(alignAt110));
  await page.keyboard.press('Meta+-');
  await page.keyboard.press('Meta+-');
  await page.waitForFunction(() => document.body.style.zoom === '0.9');
  check('Cmd - zooms interface out to 90%', (await page.evaluate(() => document.body.style.zoom)) === '0.9');
  const alignAt90 = await zoomHandleAlignment();
  check('Table column resize handles align at 90% zoom', alignAt90 < 2, String(alignAt90));
  await page.waitForTimeout(450);
  check('Zoom level persisted in settings', (await page.evaluate(() => window.__mock.settings.zoom)) === 0.9);
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  const modalFitsZoomed = await page.evaluate(() => {
    const r = document.querySelector('.modal').getBoundingClientRect();
    return r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1;
  });
  check('Theme modal fits viewport while zoomed', modalFitsZoomed);
  await page.click('#modal-cancel');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  await page.keyboard.press('Meta+0');
  await page.waitForFunction(() => document.body.style.zoom === '1');
  check('Cmd + 0 resets zoom to 100%', (await page.evaluate(() => document.body.style.zoom)) === '1');
  await page.waitForTimeout(450);
  check('Zoom reset persisted in settings', (await page.evaluate(() => window.__mock.settings.zoom)) === 1);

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
  // Wikilink navigation: only Cmd/Ctrl + click on the link text opens it
  // ------------------------------------------------------------------
  // Cmd-clicking elsewhere on the line (not on the link text) must not open.
  await page.locator('.cm-line', { hasText: 'Link to' }).click({ modifiers: ['Meta'], position: { x: 10, y: 10 } });
  await page.waitForTimeout(120);
  check('Cmd-click outside link text on the same line does not open link', (await page.$$('.tab')).length === 1);
  check('Clicked line reveals raw wikilink for editing', (await page.textContent('.cm-content')).includes('[[sub/other.md|Other note]]'));
  // Plain click on the raw wikilink text must not open either.
  await page.click('.cm-wikilink', { noWaitAfter: true });
  await page.waitForTimeout(120);
  check('Plain click on wikilink text does not open note', (await page.$$('.tab')).length === 1);

  // Move the caret away so the line renders again as a chip, then plain-click it.
  await page.keyboard.press('g');
  await page.keyboard.press('g');
  await page.waitForSelector('.cm-wikilink-chip[data-wikilink-target="sub/other.md"]');
  await page.click('.cm-wikilink-chip[data-wikilink-target="sub/other.md"]');
  await page.waitForTimeout(120);
  check('Plain click on wikilink chip does not open note', (await page.$$('.tab')).length === 1);
  check('Wikilink chip plain click reveals raw Markdown for editing', (await page.textContent('.cm-content')).includes('[[sub/other.md|Other note]]'));

  await page.keyboard.press('g');
  await page.keyboard.press('g');
  await page.waitForSelector('.cm-wikilink-chip[data-wikilink-target="sub/other.md"]');
  await page.click('.cm-wikilink-chip[data-wikilink-target="sub/other.md"]', { modifiers: ['Meta'] });
  await page.waitForFunction(() => document.querySelectorAll('.tab').length === 2);
  check('Cmd-clicking wikilink chip opens it in a new tab', (await page.textContent('.tab.active .tab-title')) === 'other');
  check('Second tab shows target note content', (await page.textContent('.cm-content')).includes('Other note'));

  // Cross-document section link: opens the target tab and jumps to the heading.
  await page.locator('.cm-link', { hasText: 'Back to welcome' }).click({ modifiers: ['Meta'] });
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'index');
  const crossAnchorLine = await page.evaluate(() => {
    const v = window.__yttriumDebug.state.editor.view;
    return v.state.doc.lineAt(v.state.selection.main.head).text;
  });
  check(
    'Link with path#section opens the note at that heading',
    crossAnchorLine.includes('Welcome to Yttrium'),
    crossAnchorLine
  );
  await page.click('.tab:nth-child(2)');
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'other');
  await page.waitForSelector('.cm-image-widget img');
  check('Markdown image rendered as widget on inactive line', (await page.$eval('.cm-image-widget img', (img) => img.src.startsWith('data:image/svg') || img.src.includes('svg'))) === true);
  check('Normal markdown link rendered with link mark', (await page.$$('.cm-link')).length > 0);
  check('Autolink text stays visible on inactive line', (await page.textContent('.cm-content')).includes('auto.example'));
  await page.evaluate(() => { window.__mock.calls.length = 0; });
  await page.locator('.cm-link', { hasText: 'external' }).click();
  await page.waitForTimeout(120);
  let urlCalls = await page.evaluate(() => window.__mock.calls.filter((c) => c.cmd === 'open_url'));
  check('Plain click on markdown link does not open URL', urlCalls.length === 0, JSON.stringify(urlCalls));
  await page.locator('.cm-link', { hasText: 'external' }).click({ modifiers: ['Control'] });
  await page.waitForTimeout(150);
  urlCalls = await page.evaluate(() => window.__mock.calls.filter((c) => c.cmd === 'open_url'));
  check('Ctrl+click on markdown link text opens external URL', urlCalls.some((c) => c.args.url === 'https://example.com'), JSON.stringify(urlCalls));
  // Cmd-clicking at the end of the link line (outside link text) must not open.
  await page.evaluate(() => { window.__mock.calls.length = 0; });
  const extLine = page.locator('.cm-line', { hasText: 'external' }).first();
  const extBox = await extLine.boundingBox();
  if (extBox) {
    await page.mouse.click(extBox.x + extBox.width - 8, extBox.y + extBox.height / 2, { modifiers: ['Meta'] });
  }
  await page.waitForTimeout(120);
  urlCalls = await page.evaluate(() => window.__mock.calls.filter((c) => c.cmd === 'open_url'));
  check('Cmd-click at end of line outside link does not open URL', urlCalls.length === 0, JSON.stringify(urlCalls));
  await page.screenshot({ path: `${outDir}/02-other-note.png` });

  // Switch back to index tab and click missing wikilink
  await page.click('.tab:nth-child(1)');
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'index');
  await page.waitForSelector('.cm-wikilink-chip[data-wikilink-target="missing.md"]');
  await page.click('.cm-wikilink-chip[data-wikilink-target="missing.md"]', { modifiers: ['Meta'] });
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
  check('New note created in folder', (await page.evaluate(() => window.__mock.files['toolbar-test.md'])) === '');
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
  await page.waitForTimeout(100);
  check('Plain click on raw wikilink does not open target', (await page.textContent('.tab.active .tab-title')) !== 'index');
  await page.click('.cm-wikilink', { modifiers: ['Meta'] });
  await page.waitForFunction(() => document.querySelector('.tab.active .tab-title')?.textContent === 'index');
  check('Cmd-clicking raw wikilink on active line opens target', true);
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
  check('Graph counts notes, links and scope', /notes/.test(counts) && /links/.test(counts) && counts.includes('whole folder'), counts);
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

  // Hover and drag must still align with nodes when the interface is zoomed.
  await page.keyboard.press('Meta+=');
  await page.waitForFunction(() => document.body.style.zoom === '1.1');
  await page.waitForTimeout(150);
  const zoomBefore = await page.evaluate(() => {
    const g = window.__yttriumDebug.state.graphView;
    const node = g.nodes.find((n) => n.id === 'folder2/deep/third.md');
    const s = g.worldToScreen(node.x, node.y);
    const rect = document.getElementById('graph-canvas').getBoundingClientRect();
    return {
      x: node.x,
      y: node.y,
      sx: rect.left + (s.x / g.width) * rect.width,
      sy: rect.top + (s.y / g.height) * rect.height,
    };
  });
  await page.mouse.move(zoomBefore.sx, zoomBefore.sy);
  await page.waitForTimeout(60);
  const hoveredZoomed = await page.evaluate(
    () => window.__yttriumDebug.state.graphView.hovered?.id || null
  );
  check(
    'Hover aligns with the node at 110% zoom',
    hoveredZoomed === 'folder2/deep/third.md',
    String(hoveredZoomed)
  );
  await page.mouse.down();
  await page.mouse.move(zoomBefore.sx + 60, zoomBefore.sy - 30, { steps: 6 });
  await page.mouse.up();
  const zoomAfter = await page.evaluate(() => {
    const g = window.__yttriumDebug.state.graphView;
    const node = g.nodes.find((n) => n.id === 'folder2/deep/third.md');
    return { x: node.x, y: node.y };
  });
  check(
    'Dragging a node works at 110% zoom',
    Math.hypot(zoomAfter.x - zoomBefore.x, zoomAfter.y - zoomBefore.y) > 15,
    JSON.stringify({ zoomBefore, zoomAfter })
  );
  await page.keyboard.press('Meta+0');
  await page.waitForFunction(() => document.body.style.zoom === '1');

  // Theme variables for graph node/edge colours and edge thickness.
  const graphThemeResult = await page.evaluate(() => {
    const g = window.__yttriumDebug.state.graphView;
    const root = document.documentElement;
    const before = {
      nodeColor: g.theme.nodeColor,
      edgeColor: g.theme.edgeColor,
      edgeWidth: g.theme.edgeWidth,
    };
    root.style.setProperty('--graph-node-color', '#123456');
    root.style.setProperty('--graph-node-palette', '#111111, #222222');
    root.style.setProperty('--graph-edge-color', '#654321');
    root.style.setProperty('--graph-edge-highlight-color', '#abcdef');
    root.style.setProperty('--graph-edge-width', '3px');
    g.refreshTheme();
    const folderNode = g.nodes.find((n) => n.id === 'folder2/deep/third.md');
    const rootNode = g.nodes.find((n) => n.id === 'index.md');
    const after = {
      nodeColor: g.theme.nodeColor,
      edgeColor: g.theme.edgeColor,
      edgeHighlight: g.theme.edgeHighlight,
      edgeWidth: g.theme.edgeWidth,
      folderNodeColor: folderNode?.color,
      rootNodeColor: rootNode?.color,
    };
    for (const name of [
      '--graph-node-color',
      '--graph-node-palette',
      '--graph-edge-color',
      '--graph-edge-highlight-color',
      '--graph-edge-width',
    ]) {
      root.style.removeProperty(name);
    }
    g.refreshTheme();
    return { before, after };
  });
  check(
    'Theme exposes graph node colours, edge colours and edge thickness',
    graphThemeResult.before.nodeColor === '#c2410c' &&
      graphThemeResult.before.edgeWidth === 1.25 &&
      graphThemeResult.after.nodeColor === '#123456' &&
      graphThemeResult.after.folderNodeColor === '#111111' &&
      graphThemeResult.after.rootNodeColor === '#123456' &&
      graphThemeResult.after.edgeColor === '#654321' &&
      graphThemeResult.after.edgeHighlight === '#abcdef' &&
      graphThemeResult.after.edgeWidth === 3,
    JSON.stringify(graphThemeResult)
  );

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
  await page.waitForFunction(() => document.getElementById('graph-counts')?.textContent.includes('whole folder'));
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
  check(
    'PDF view mode buttons default to Single Page',
    (await page.$$eval('.pdf-mode-btn', (els) => els.map((e) => [e.textContent, e.classList.contains('active')]))).some(
      ([text, active]) => text === 'Single Page' && active
    ) &&
      (await page.$$eval('.pdf-mode-btn', (els) => els.map((e) => e.textContent))).includes('Scrolling')
  );

  // Selectable text layer over the canvas.
  await page.waitForSelector('#pdf-view .textLayer span');
  const pdfTextInfo = await page.evaluate(() => {
    const spans = Array.from(document.querySelectorAll('#pdf-view .textLayer span'));
    const span = spans.find((s) => s.textContent.includes('Yttrium'));
    return {
      text: spans.map((s) => s.textContent).join(' '),
      userSelect: span ? getComputedStyle(span).userSelect : '',
      rect: span ? span.getBoundingClientRect().toJSON() : null,
    };
  });
  check(
    'PDF text layer exposes selectable text',
    pdfTextInfo.text.includes('Yttrium PDF test') &&
      pdfTextInfo.userSelect === 'text' &&
      pdfTextInfo.rect &&
      pdfTextInfo.rect.width > 30,
    JSON.stringify(pdfTextInfo)
  );
  const textRect = pdfTextInfo.rect;
  await page.mouse.move(textRect.x + 2, textRect.y + textRect.height / 2);
  await page.mouse.down();
  await page.mouse.move(textRect.x + textRect.width - 2, textRect.y + textRect.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(80);
  const selectedPdfText = await page.evaluate(() => window.getSelection().toString());
  check('PDF text can be selected with the mouse', selectedPdfText.includes('Yttrium PDF test'), selectedPdfText);
  await page.evaluate(() => window.getSelection().removeAllRanges());

  await page.screenshot({ path: `${outDir}/06-pdf-tab.png` });
  await page.click('#pdf-view .pdf-toolbar .tool-btn:has-text("Open externally")');
  await page.waitForTimeout(100);
  const openCalls = await page.evaluate(() => window.__mock.calls.filter((c) => c.cmd === 'open_in_default_app'));
  check('PDF open externally button invokes backend', openCalls.some((c) => c.args.rel === 'sub/paper.pdf'));

  // Click PDF wikilink from index tab
  await page.click('.tab:has-text("index")');
  await page.waitForTimeout(150);
  await page.click('.cm-wikilink-chip[data-wikilink-target="sub/paper.pdf"]', { modifiers: ['Meta'] });
  await page.waitForFunction(() => document.getElementById('pdf-view') && !document.getElementById('pdf-view').hidden);
  await page.waitForSelector('.pdf-canvas-wrap');
  check('Clicking PDF wikilink opens the PDF tab', (await page.textContent('.pdf-toolbar .pdf-name')) === 'sub/paper.pdf');

  // Multi-page PDF: Single Page / Scrolling, pinch zoom, and per-tab state.
  await page.click('.tree-row.file[data-path="sub/second.pdf"]');
  await page.waitForFunction(() => document.querySelector('.pdf-name')?.textContent === 'sub/second.pdf');
  await page.waitForFunction(
    () =>
      document.querySelector('.pdf-page-label')?.textContent === '1 / 3' &&
      document.querySelector('.pdf-status')?.hidden === true
  );
  check('Multi-page PDF loads in single-page view', (await page.textContent('.pdf-page-label')) === '1 / 3');
  await page.click('#pdf-view .pdf-nav button[title="Next page"]');
  await page.waitForFunction(
    () =>
      document.querySelector('.pdf-page-label')?.textContent === '2 / 3' &&
      document.querySelector('.pdf-status')?.hidden === true
  );
  check('Next page button navigates to page 2', (await page.textContent('.pdf-page-label')) === '2 / 3');

  await page.click('.pdf-mode-btn[data-pdf-mode="scroll"]');
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.pdf-page').length === 3 &&
      document.querySelector('.pdf-status')?.hidden === true
  );
  await page.waitForFunction(() => document.querySelector('.pdf-page-label')?.textContent === '2 / 3');
  const scrollViewInfo = await page.evaluate(() => {
    const wrap = document.querySelector('.pdf-canvas-wrap');
    const spans = Array.from(document.querySelectorAll('.pdf-page .textLayer span')).map(
      (s) => s.textContent
    );
    return {
      pages: document.querySelectorAll('.pdf-page').length,
      canvases: document.querySelectorAll('.pdf-page .pdf-canvas').length,
      text: spans.join(' '),
      scrollHeight: wrap.scrollHeight,
      clientHeight: wrap.clientHeight,
      scrollTop: wrap.scrollTop,
      label: document.querySelector('.pdf-page-label')?.textContent,
      mode: document.querySelector('.pdf-mode-btn.active')?.textContent,
    };
  });
  check(
    'Scrolling view renders all pages vertically with text layers',
    scrollViewInfo.pages === 3 &&
      scrollViewInfo.canvases === 3 &&
      scrollViewInfo.text.includes('Second PDF page one') &&
      scrollViewInfo.text.includes('Second PDF page three') &&
      scrollViewInfo.scrollHeight > scrollViewInfo.clientHeight &&
      scrollViewInfo.scrollTop > 0 &&
      scrollViewInfo.label === '2 / 3' &&
      scrollViewInfo.mode === 'Scrolling',
    JSON.stringify(scrollViewInfo)
  );
  await page.evaluate(() => {
    const wrap = document.querySelector('.pdf-canvas-wrap');
    const pageEl = document.querySelectorAll('.pdf-page')[2];
    wrap.scrollTop = pageEl.offsetTop - 18;
    wrap.dispatchEvent(new Event('scroll'));
  });
  await page.waitForFunction(() => document.querySelector('.pdf-page-label')?.textContent === '3 / 3');
  check('Scrolling updates the current page label', true);
  await page.evaluate(() => {
    const wrap = document.querySelector('.pdf-canvas-wrap');
    const pageEl = document.querySelectorAll('.pdf-page')[1];
    wrap.scrollTop = pageEl.offsetTop - 18;
    wrap.dispatchEvent(new Event('scroll'));
  });
  await page.waitForFunction(() => document.querySelector('.pdf-page-label')?.textContent === '2 / 3');
  await page.click('.pdf-mode-btn[data-pdf-mode="single"]');
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.pdf-page').length === 1 &&
      document.querySelector('.pdf-status')?.hidden === true &&
      document.querySelector('.pdf-page-label')?.textContent === '2 / 3'
  );
  check('Switching back to Single Page keeps the current page', true);

  // Pinch gesture (Ctrl+wheel / trackpad pinch) zooms the PDF.
  const beforePinch = await page.evaluate(() => {
    const canvas = document.querySelector('.pdf-canvas');
    return {
      width: canvas.getBoundingClientRect().width,
      backingWidth: canvas.width,
      zoom: document.querySelector('.pdf-zoom-label')?.textContent,
    };
  });
  await page.dispatchEvent('.pdf-canvas-wrap', 'wheel', {
    deltaY: -120,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  const immediatePinch = await page.evaluate(() => {
    const canvas = document.querySelector('.pdf-canvas');
    return {
      width: canvas.getBoundingClientRect().width,
      backingWidth: canvas.width,
      zoom: document.querySelector('.pdf-zoom-label')?.textContent,
    };
  });
  check(
    'Pinch scales rendered pages immediately with CSS before re-rendering',
    immediatePinch.width > beforePinch.width + 20 &&
      immediatePinch.backingWidth === beforePinch.backingWidth &&
      immediatePinch.zoom !== beforePinch.zoom,
    JSON.stringify({ beforePinch, immediatePinch })
  );
  await page.waitForFunction(
    (before) => {
      const canvas = document.querySelector('.pdf-canvas');
      return canvas && canvas.width > before.backingWidth && canvas.getBoundingClientRect().width > before.width + 20;
    },
    beforePinch
  );
  await page.waitForFunction(() => document.querySelector('.pdf-status')?.hidden === true);
  const afterPinchIn = await page.evaluate(() => ({
    width: document.querySelector('.pdf-canvas').getBoundingClientRect().width,
    zoom: document.querySelector('.pdf-zoom-label')?.textContent,
  }));
  check('Pinch gesture zooms the PDF in', afterPinchIn.width > beforePinch.width && afterPinchIn.zoom !== beforePinch.zoom, JSON.stringify({ beforePinch, afterPinchIn }));
  await page.dispatchEvent('.pdf-canvas-wrap', 'wheel', {
    deltaY: 120,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await page.waitForFunction(
    (afterIn) => {
      const canvas = document.querySelector('.pdf-canvas');
      const zoom = document.querySelector('.pdf-zoom-label')?.textContent;
      return canvas && canvas.getBoundingClientRect().width < afterIn.width - 10 && zoom !== afterIn.zoom;
    },
    afterPinchIn
  );
  await page.waitForFunction(() => document.querySelector('.pdf-status')?.hidden === true);
  const afterPinchOut = await page.evaluate(() => ({
    width: document.querySelector('.pdf-canvas').getBoundingClientRect().width,
    zoom: document.querySelector('.pdf-zoom-label')?.textContent,
  }));
  check('Pinch gesture zooms the PDF out', afterPinchOut.width < afterPinchIn.width && afterPinchOut.zoom !== afterPinchIn.zoom, JSON.stringify({ afterPinchIn, afterPinchOut }));

  // Store distinct state on the multi-page PDF, switch away, and restore it.
  await page.click('.pdf-mode-btn[data-pdf-mode="scroll"]');
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.pdf-page').length === 3 &&
      document.querySelector('.pdf-status')?.hidden === true
  );
  await page.evaluate(() => {
    const wrap = document.querySelector('.pdf-canvas-wrap');
    const pageEl = document.querySelectorAll('.pdf-page')[1];
    wrap.scrollTop = pageEl.offsetTop - 18;
    wrap.dispatchEvent(new Event('scroll'));
  });
  await page.waitForFunction(() => document.querySelector('.pdf-page-label')?.textContent === '2 / 3');
  await page.waitForTimeout(80);

  // Smart dark PDF mode: flips black/white but keeps hue (not a full colour inverse).
  await page.click('.pdf-dark-btn');
  const darkPdfOn = await page.evaluate(() => {
    const view = document.getElementById('pdf-view');
    const canvas = document.querySelector('.pdf-canvas');
    const btn = document.querySelector('.pdf-dark-btn');
    return {
      classOn: view.classList.contains('pdf-dark-mode'),
      filter: getComputedStyle(canvas).filter,
      active: btn.classList.contains('active'),
    };
  });
  check(
    'Dark PDF mode flips black/white while keeping hue',
    darkPdfOn.classOn &&
      darkPdfOn.filter.includes('invert(1)') &&
      darkPdfOn.filter.includes('hue-rotate(180deg)') &&
      darkPdfOn.active,
    JSON.stringify(darkPdfOn)
  );

  const savedSecondState = await page.evaluate(() => ({
    label: document.querySelector('.pdf-page-label')?.textContent,
    mode: document.querySelector('.pdf-mode-btn.active')?.textContent,
    zoom: document.querySelector('.pdf-zoom-label')?.textContent,
    scrollTop: document.querySelector('.pdf-canvas-wrap').scrollTop,
    pages: document.querySelectorAll('.pdf-page').length,
    dark: document.getElementById('pdf-view').classList.contains('pdf-dark-mode'),
  }));

  // Switch to a Markdown note and back: scrolling-mode PDF state must survive.
  await page.click('.tab:has-text("index")');
  await page.waitForSelector('#editor-scroll:not([hidden]) .cm-content');
  await page.click('.tab:has-text("paper.pdf")');
  await page.waitForFunction(
    () =>
      document.querySelector('.pdf-name')?.textContent === 'sub/paper.pdf' &&
      document.querySelector('.pdf-status')?.hidden === true
  );
  const paperRestored = await page.evaluate(() => ({
    label: document.querySelector('.pdf-page-label')?.textContent,
    mode: document.querySelector('.pdf-mode-btn.active')?.textContent,
    pages: document.querySelectorAll('.pdf-page').length,
    dark: document.getElementById('pdf-view').classList.contains('pdf-dark-mode'),
  }));
  check(
    'Switching PDF tabs keeps each PDF state independent',
    paperRestored.label === '1 / 1' &&
      paperRestored.mode === 'Single Page' &&
      paperRestored.pages === 1 &&
      !paperRestored.dark,
    JSON.stringify(paperRestored)
  );
  await page.click('.tab:has-text("second.pdf")');
  await page.waitForFunction(
    () =>
      document.querySelector('.pdf-name')?.textContent === 'sub/second.pdf' &&
      document.querySelector('.pdf-status')?.hidden === true
  );
  const restoredSecondState = await page.evaluate(() => ({
    label: document.querySelector('.pdf-page-label')?.textContent,
    mode: document.querySelector('.pdf-mode-btn.active')?.textContent,
    zoom: document.querySelector('.pdf-zoom-label')?.textContent,
    scrollTop: document.querySelector('.pdf-canvas-wrap').scrollTop,
    pages: document.querySelectorAll('.pdf-page').length,
    dark: document.getElementById('pdf-view').classList.contains('pdf-dark-mode'),
  }));
  check(
    'PDF tab restores page, view mode, zoom, scroll, and dark state after Markdown switch',
    restoredSecondState.label === savedSecondState.label &&
      restoredSecondState.mode === savedSecondState.mode &&
      restoredSecondState.zoom === savedSecondState.zoom &&
      restoredSecondState.pages === savedSecondState.pages &&
      restoredSecondState.dark === savedSecondState.dark &&
      savedSecondState.dark === true &&
      Math.abs(restoredSecondState.scrollTop - savedSecondState.scrollTop) < 4,
    JSON.stringify({ savedSecondState, restoredSecondState })
  );
  await page.click('.pdf-dark-btn');
  const darkPdfOff = await page.evaluate(() => {
    const view = document.getElementById('pdf-view');
    const canvas = document.querySelector('.pdf-canvas');
    const btn = document.querySelector('.pdf-dark-btn');
    return {
      classOn: view.classList.contains('pdf-dark-mode'),
      filter: getComputedStyle(canvas).filter,
      active: btn.classList.contains('active'),
    };
  });
  check(
    'Dark PDF mode can be toggled back off',
    !darkPdfOff.classOn && darkPdfOff.filter === 'none' && !darkPdfOff.active,
    JSON.stringify(darkPdfOff)
  );

  // Drag a tab to reorder the tab bar; it stays active and keeps its state.
  const activeTabTitleBefore = await page.textContent('.tab.active .tab-title');
  const tabBoxesBefore = await page.$$eval('.tabs .tab', (els) =>
    els.map((el) => ({
      title: el.querySelector('.tab-title')?.textContent || '',
      rect: el.getBoundingClientRect().toJSON(),
    }))
  );
  const activeIndexBefore = tabBoxesBefore.findIndex((t) => t.title === activeTabTitleBefore);
  const activeTabBox = await page.locator('.tab.active').boundingBox();
  const targetTabBox =
    activeIndexBefore > 0
      ? await page.locator('.tabs .tab').first().boundingBox()
      : await page.locator('.tabs .tab').last().boundingBox();
  const dropX = activeIndexBefore > 0 ? targetTabBox.x + 6 : targetTabBox.x + targetTabBox.width - 6;
  await page.mouse.move(activeTabBox.x + activeTabBox.width / 2, activeTabBox.y + activeTabBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dropX, activeTabBox.y + activeTabBox.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(120);
  const tabTitlesAfter = await page.$$eval('.tabs .tab .tab-title', (els) => els.map((e) => e.textContent));
  const movedToExpectedEdge =
    activeIndexBefore > 0
      ? tabTitlesAfter[0] === activeTabTitleBefore
      : tabTitlesAfter[tabTitlesAfter.length - 1] === activeTabTitleBefore;
  check(
    'Tabs can be dragged to reorder them',
    movedToExpectedEdge && tabTitlesAfter.length === tabBoxesBefore.length,
    JSON.stringify({ before: tabBoxesBefore.map((t) => t.title), after: tabTitlesAfter })
  );
  check(
    'Dragging a tab keeps it active',
    (await page.textContent('.tab.active .tab-title')) === activeTabTitleBefore
  );

  // ------------------------------------------------------------------
  // Themes: every theme is its own CSS file; multiple custom themes
  // ------------------------------------------------------------------
  const cssVar = (name) =>
    page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  check('Theme modal defaults to Default theme', (await page.inputValue('#theme-select')) === 'default');
  check('Theme CSS editor is editable for built-in themes too', await page.$eval('.theme-textarea', (el) => !el.readOnly));
  check(
    'Theme modal shows current theme CSS (including graph variables)',
    (await page.inputValue('.theme-textarea')).includes('--accent: #c2410c;') &&
      (await page.inputValue('.theme-textarea')).includes('--graph-edge-width: 1.25px;') &&
      (await page.inputValue('.theme-textarea')).includes('--graph-node-color: #c2410c;')
  );
  check('Theme modal shows themes folder path', (await page.textContent('.theme-path')).includes('/mock/config/themes'));
  check(
    'Theme dropdown groups built-in themes',
    await page.$$eval('#theme-select optgroup[label="Built-in themes"] option', (els) =>
      els.length >= 14 && els.some((e) => e.value === 'github-dark') && els.some((e) => e.value === 'tokyo-night')
    )
  );
  check(
    'Built-in themes show Reset button and hide Delete',
    await page.evaluate(
      () => !document.getElementById('theme-reset-btn').hidden && document.getElementById('theme-delete-btn').hidden
    )
  );

  // Preview GitHub Dark, edit live, cancel restores previous theme without saving.
  await page.selectOption('#theme-select', 'github-dark');
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#2f81f7'
  );
  check('Selecting GitHub Dark previews its CSS file', (await cssVar('--bg')) === '#0d1117');
  check(
    'GitHub Dark CSS shown editable',
    await page.$eval('.theme-textarea', (el) => !el.readOnly && el.value.includes('#0d1117'))
  );
  await page.screenshot({ path: `${outDir}/07-theme-modal.png` });
  const editedBuiltin = (await page.inputValue('.theme-textarea')).replace('--accent: #2f81f7;', '--accent: #123456;');
  await page.fill('.theme-textarea', editedBuiltin);
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#123456'
  );
  check('Editing theme CSS previews live', (await cssVar('--accent')) === '#123456');
  check('Unsaved theme hint shown', (await page.textContent('#theme-mode-hint')).includes('Unsaved'));
  await page.click('#modal-cancel');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  check('Cancelling preview restores previous theme', (await cssVar('--accent')) === '#c2410c');
  check(
    'Cancelling did not modify theme file',
    await page.evaluate(() => window.__mock.themes.find((t) => t.id === 'github-dark').css.includes('--accent: #2f81f7;'))
  );

  // Save GitHub Dark as active (writes its file through backend).
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.selectOption('#theme-select', 'github-dark');
  await page.click('#modal-confirm');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  check('Saved built-in theme applies immediately', (await cssVar('--accent')) === '#2f81f7');
  await page.waitForTimeout(450);
  check('Theme selection persisted in settings', (await page.evaluate(() => window.__mock.settings.theme)) === 'github-dark');

  // Create first custom theme from GitHub Dark.
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.click('#theme-new-btn');
  await page.waitForSelector('#theme-new-row:not([hidden])');
  await page.fill('#theme-new-name', 'Ocean Blue');
  await page.click('#theme-new-create');
  await page.waitForFunction(() => document.getElementById('theme-select').value === 'ocean-blue');
  check(
    'New Theme creates a separate custom CSS file',
    await page.evaluate(() => {
      const t = window.__mock.themes.find((x) => x.id === 'ocean-blue');
      return (
        !!t &&
        !t.builtin &&
        t.name === 'Ocean Blue' &&
        t.css.startsWith('/* Name: Ocean Blue */') &&
        t.css.includes('#0d1117')
      );
    })
  );
  check(
    'Custom theme has its own editable CSS',
    await page.$eval('.theme-textarea', (el) => !el.readOnly && el.value.includes('/* Name: Ocean Blue */'))
  );
  check(
    'Custom theme shows Delete button and hides Reset',
    await page.evaluate(
      () => !document.getElementById('theme-delete-btn').hidden && document.getElementById('theme-reset-btn').hidden
    )
  );
  const oceanCss = (await page.inputValue('.theme-textarea')).replace('--accent: #2f81f7;', '--accent: #ff00aa;');
  await page.fill('.theme-textarea', oceanCss);
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#ff00aa'
  );
  await page.click('#modal-confirm');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  check(
    'Custom theme saved to its own CSS file',
    await page.evaluate(() => window.__mock.themes.find((t) => t.id === 'ocean-blue').css.includes('--accent: #ff00aa;'))
  );
  await page.waitForTimeout(450);
  check('Custom theme selection persisted', (await page.evaluate(() => window.__mock.settings.theme)) === 'ocean-blue');
  check('Custom theme remains applied', (await cssVar('--accent')) === '#ff00aa');

  // Create a second custom theme from Monokai.
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.selectOption('#theme-select', 'monokai');
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#fd971f'
  );
  check(
    'Custom themes are grouped in the dropdown',
    await page.$$eval('#theme-select optgroup[label="Custom themes"] option', (els) =>
      els.some((e) => e.value === 'ocean-blue')
    )
  );
  await page.click('#theme-new-btn');
  await page.fill('#theme-new-name', 'Sunset');
  await page.click('#theme-new-create');
  await page.waitForFunction(() => document.getElementById('theme-select').value === 'sunset');
  check(
    'Second custom theme gets its own file',
    await page.evaluate(() => {
      const t = window.__mock.themes.find((x) => x.id === 'sunset');
      return !!t && t.name === 'Sunset' && t.css.includes('#fd971f');
    })
  );
  await page.click('#modal-confirm');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  await page.waitForTimeout(450);
  check(
    'Two custom themes coexist as separate files',
    await page.evaluate(
      () =>
        window.__mock.themes
          .filter((t) => !t.builtin)
          .map((t) => t.id)
          .sort()
          .join(',') === 'ocean-blue,sunset'
    )
  );
  check(
    'Second custom theme active',
    (await cssVar('--accent')) === '#fd971f' &&
      (await page.evaluate(() => window.__mock.settings.theme)) === 'sunset'
  );

  // External CSS file edits are picked up when the window regains focus.
  await page.evaluate(() => {
    const t = window.__mock.themes.find((x) => x.id === 'sunset');
    t.css = t.css.replace('--accent: #fd971f;', '--accent: #00cc88;');
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForFunction(
    () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#00cc88'
  );
  check('External theme file edit reloads on focus', (await cssVar('--accent')) === '#00cc88');

  // Delete the active custom theme (two-step confirmation).
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  check('Theme modal reopens on active custom theme', (await page.inputValue('#theme-select')) === 'sunset');
  await page.click('#theme-delete-btn');
  check('Delete requires a confirmation click', (await page.textContent('#theme-delete-btn')).includes('Click again'));
  await page.click('#theme-delete-btn');
  await page.waitForFunction(() => document.getElementById('theme-select').value === 'default');
  check(
    'Deleted custom theme file removed while others remain',
    await page.evaluate(
      () =>
        !window.__mock.themes.some((t) => t.id === 'sunset') &&
        window.__mock.themes.some((t) => t.id === 'ocean-blue')
    )
  );
  await page.click('#modal-cancel');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  await page.waitForTimeout(450);
  check(
    'Deleting active custom theme falls back to Default',
    (await cssVar('--accent')) === '#c2410c' &&
      (await page.evaluate(() => window.__mock.settings.theme)) === 'default'
  );

  // Reset a modified built-in theme to its bundled default CSS.
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.selectOption('#theme-select', 'github-dark');
  const brokenCss = (await page.inputValue('.theme-textarea')).replace('--accent: #2f81f7;', '--accent: #010203;');
  await page.fill('.theme-textarea', brokenCss);
  await page.click('#modal-confirm');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  check(
    'Modified built-in theme saved to its file',
    await page.evaluate(() => window.__mock.themes.find((t) => t.id === 'github-dark').css.includes('--accent: #010203;'))
  );
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.click('#theme-reset-btn');
  await page.waitForFunction(() => document.querySelector('.theme-textarea')?.value.includes('--accent: #2f81f7;'));
  check(
    'Reset to Built-in Default loads original CSS',
    !(await page.inputValue('.theme-textarea')).includes('--accent: #010203;')
  );
  await page.click('#modal-confirm');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  check(
    'Reset built-in theme saved to file',
    await page.evaluate(() => window.__mock.themes.find((t) => t.id === 'github-dark').css.includes('--accent: #2f81f7;'))
  );
  check('Reset built-in theme applies', (await cssVar('--accent')) === '#2f81f7');

  // Switch back to Default.
  await page.click('#theme-btn');
  await page.waitForSelector('#modal-overlay:not([hidden])');
  await page.selectOption('#theme-select', 'default');
  await page.waitForFunction(() => document.getElementById('theme-select').value === 'default');
  await page.click('#modal-confirm');
  await page.waitForSelector('#modal-overlay', { state: 'hidden' });
  await page.waitForTimeout(450);
  check('Switching back to Default persists preset', (await page.evaluate(() => window.__mock.settings.theme)) === 'default');
  check('Default theme applied at end', (await cssVar('--accent')) === '#c2410c');

  // ------------------------------------------------------------------
  // Toggle vim back on and check persistence
  // ------------------------------------------------------------------
  await page.click('#vim-toggle');
  check('Vim toggle shows ON again', (await page.textContent('#vim-toggle-state')) === 'ON');
  await page.waitForTimeout(500);
  check('Saved settings keep vim_mode true', (await page.evaluate(() => window.__mock.settings.vim_mode)) === true);
  check('Saved settings keep last_folder', (await page.evaluate(() => window.__mock.settings.last_folder)) === '/mock/folder');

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
    folderPath: '/mock/folder2',
    pickFolder: '/mock/folder2',
    files: {
      'welcome.md': '# Welcome note\n\nOpened via folder picker.\n',
      'notes.txt': 'plain text file\n',
    },
    dirs: ['docs'],
    settings: {
      last_folder: null,
      vim_mode: true,
      show_toolbar: true,
      theme: 'default',
      zoom: 1,
      graph_folders: [],
      sidebar_width: null,
    },
    themes: loadThemeFixtures(),
  };
  await installMock(page2, fixture2);
  await page2.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page2.waitForSelector('.welcome');
  check('Welcome screen shown on first run', (await page2.textContent('.welcome')).includes('Yttrium'));
  await page2.screenshot({ path: `${outDir}/09-welcome.png` });
  await page2.click('.welcome .btn.primary');
  await page2.waitForFunction(() => document.getElementById('folder-name')?.textContent === 'folder2');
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

  // ------------------------------------------------------------------
  // Linux platform: Ctrl-based shortcuts, tooltips and Ctrl+click links
  // ------------------------------------------------------------------
  const context3 = await browser.newContext({ viewport: { width: 1280, height: 840 }, deviceScaleFactor: 2 });
  const page3 = await context3.newPage();
  const page3Errors = [];
  page3.on('pageerror', (e) => page3Errors.push(String(e)));
  await page3.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { get: () => 'Linux x86_64' });
    Object.defineProperty(navigator, 'userAgent', {
      get: () => 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    });
  });
  const fixture3 = {
    folderPath: '/mock/linux-folder',
    files: {
      'home.md': '# Linux home\n\nGo to [[notes.md|Linux note]].\n',
      'notes.md': '# Linux note\n\nHello from Linux.\n',
    },
    dirs: [],
    settings: {
      last_folder: '/mock/linux-folder',
      vim_mode: true,
      show_toolbar: true,
      theme: 'default',
      zoom: 1,
      graph_folders: [],
      sidebar_width: null,
    },
    themes: loadThemeFixtures(),
  };
  await installMock(page3, fixture3);
  await page3.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page3.waitForSelector('.tree-row.file[data-path="home.md"]');
  check('Linux tooltips use Ctrl instead of Cmd', (await page3.getAttribute('#open-folder-btn', 'title')).includes('Ctrl+O'));
  check('Linux new-note tooltip uses Ctrl+N', (await page3.getAttribute('#new-note-btn', 'title')) === 'New note (Ctrl+N)');
  await page3.click('.tree-row.file[data-path="home.md"]');
  await page3.waitForSelector('.tab.active');
  check('Linux close-tab tooltip uses Ctrl+W', (await page3.getAttribute('.tab.active .tab-close', 'title')) === 'Close tab (Ctrl+W)');
  check('Linux toolbar tooltips use Ctrl', (await page3.getAttribute('.fmt-btn[data-cmd="bold"]', 'title')).includes('Ctrl+B'));
  await page3.waitForSelector('.cm-wikilink-chip[data-wikilink-target="notes.md"]');
  const chipTitle = await page3.getAttribute('.cm-wikilink-chip[data-wikilink-target="notes.md"]', 'title');
  check(
    'Linux wikilink chip tooltip shows Ctrl+Click to follow',
    chipTitle === 'Ctrl+Click to follow',
    chipTitle
  );

  // Ctrl + / Ctrl - / Ctrl 0 zoom on Linux; Meta shortcuts are not used.
  await page3.keyboard.press('Control+=');
  await page3.waitForFunction(() => document.body.style.zoom === '1.1');
  check('Linux Ctrl + zooms interface in', (await page3.evaluate(() => document.body.style.zoom)) === '1.1');
  await page3.keyboard.press('Meta+=');
  await page3.waitForTimeout(100);
  check('Meta + does not zoom on Linux', (await page3.evaluate(() => document.body.style.zoom)) === '1.1');
  await page3.keyboard.press('Control+-');
  await page3.waitForFunction(() => document.body.style.zoom === '1');
  check('Linux Ctrl - zooms interface out', (await page3.evaluate(() => document.body.style.zoom)) === '1');
  await page3.keyboard.press('Control+=');
  await page3.keyboard.press('Control+0');
  await page3.waitForFunction(() => document.body.style.zoom === '1');
  check('Linux Ctrl 0 resets zoom', (await page3.evaluate(() => document.body.style.zoom)) === '1');

  // Links: plain click and Meta+click do nothing on Linux; Ctrl+click opens.
  await page3.click('.cm-wikilink-chip[data-wikilink-target="notes.md"]');
  await page3.waitForTimeout(120);
  check('Linux plain click on wikilink does not open it', (await page3.$$('.tab')).length === 1);
  await page3.keyboard.press('g');
  await page3.keyboard.press('g');
  await page3.waitForSelector('.cm-wikilink-chip[data-wikilink-target="notes.md"]');
  await page3.click('.cm-wikilink-chip[data-wikilink-target="notes.md"]', { modifiers: ['Meta'] });
  await page3.waitForTimeout(120);
  check('Linux Meta+click on wikilink does not open it', (await page3.$$('.tab')).length === 1);
  await page3.keyboard.press('g');
  await page3.keyboard.press('g');
  await page3.waitForSelector('.cm-wikilink-chip[data-wikilink-target="notes.md"]');
  await page3.click('.cm-wikilink-chip[data-wikilink-target="notes.md"]', { modifiers: ['Control'] });
  await page3.waitForFunction(() => document.querySelectorAll('.tab').length === 2);
  check('Linux Ctrl+click on wikilink opens it in a new tab', (await page3.textContent('.tab.active .tab-title')) === 'notes');
  // Dispatch the key event directly because headless Chromium intercepts the
  // browser-level Ctrl+W accelerator before page keydown handlers.
  await page3.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', metaKey: true, bubbles: true, cancelable: true }));
  });
  await page3.waitForTimeout(100);
  check('Linux Meta+W does not close the tab', (await page3.$$('.tab')).length === 2);
  await page3.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true }));
  });
  await page3.waitForFunction(() => document.querySelectorAll('.tab').length === 1);
  check('Linux Ctrl+W closes active tab', (await page3.textContent('.tab.active .tab-title')) === 'home');
  check('No uncaught page errors (Linux flow)', page3Errors.length === 0, page3Errors.join('\n'));
  await page3.screenshot({ path: `${outDir}/10-linux-mode.png` });
  await context3.close();

  // ------------------------------------------------------------------
  // CLI / single-instance flow: initial folder arg + runtime open-folder event
  // ------------------------------------------------------------------
  const context4 = await browser.newContext({ viewport: { width: 1280, height: 840 }, deviceScaleFactor: 2 });
  const page4 = await context4.newPage();
  const page4Errors = [];
  page4.on('pageerror', (e) => page4Errors.push(String(e)));
  const fixture4 = {
    folderPath: '/mock/cli-folder',
    initialFolder: '/mock/cli-folder',
    files: {
      'from-cli.md': '# Opened from CLI\n\nHello.\n',
      'old-note.md': '# Old note\n',
    },
    dirs: [],
    settings: {
      last_folder: '/mock/old-folder',
      vim_mode: true,
      show_toolbar: true,
      theme: 'default',
      zoom: 1,
      graph_folders: [],
      sidebar_width: null,
    },
    themes: loadThemeFixtures(),
  };
  await installMock(page4, fixture4);
  await page4.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page4.waitForFunction(() => document.getElementById('folder-name')?.textContent === 'cli-folder');
  await page4.waitForSelector('.tree-row.file[data-path="from-cli.md"]');
  check('Initial CLI folder opens instead of last_folder', (await page4.textContent('#folder-name')) === 'cli-folder');
  check(
    'Frontend requests the initial folder from the backend',
    await page4.evaluate(() => window.__mock.calls.some((c) => c.cmd === 'take_initial_folder'))
  );
  await page4.waitForTimeout(450);
  check(
    'CLI folder is remembered as last_folder',
    (await page4.evaluate(() => window.__mock.settings.last_folder)) === '/mock/cli-folder'
  );
  check('No uncaught page errors (CLI startup flow)', page4Errors.length === 0, page4Errors.join('\n'));

  // Opening a note, then re-opening the same folder via ytt keeps tabs alive.
  await page4.click('.tree-row.file[data-path="from-cli.md"]');
  await page4.waitForSelector('.tab.active');
  await page4.evaluate(() => window.__mock.emit('open-folder', '/mock/cli-folder'));
  await page4.waitForTimeout(200);
  check(
    'open-folder event for the current folder keeps tabs open',
    (await page4.$$('.tab')).length === 1 &&
      (await page4.textContent('.tab.active .tab-title')) === 'from-cli'
  );

  // Runtime open-folder event (forwarded from a second `ytt` invocation).
  await page4.evaluate(() => window.__mock.emit('open-folder', '/mock/event-folder'));
  await page4.waitForFunction(() => document.getElementById('folder-name')?.textContent === 'event-folder');
  check('open-folder event switches the folder', (await page4.textContent('#folder-name')) === 'event-folder');
  check(
    'open-folder event closes tabs from the previous folder',
    (await page4.$$('.tab')).length === 0
  );
  await page4.waitForTimeout(450);
  check(
    'Folder forwarded via event is remembered as last_folder',
    (await page4.evaluate(() => window.__mock.settings.last_folder)) === '/mock/event-folder'
  );

  // CLI install result event surfaces as a toast.
  await page4.evaluate(() =>
    window.__mock.emit('cli-install-result', {
      ok: true,
      message: 'Installed ytt to /usr/local/bin/ytt',
    })
  );
  await page4.waitForFunction(() =>
    Array.from(document.querySelectorAll('.toast')).some((el) =>
      el.textContent.includes('Installed ytt to /usr/local/bin/ytt')
    )
  );
  check('cli-install-result event shows a toast', true);
  check('No uncaught page errors (CLI event flow)', page4Errors.length === 0, page4Errors.join('\n'));
  await context4.close();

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
