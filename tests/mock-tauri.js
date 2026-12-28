// In-browser mock of the Rust backend used by the Playwright UI test harness.
// Passed to page.addInitScript, serialized with a fixture object.

import fs from 'node:fs';

// Read the single source of truth for the default theme CSS.
export const DEFAULT_THEME = fs.readFileSync(new URL('../themes/default.css', import.meta.url), 'utf8');

export async function installMock(page, fixture) {
  await page.addInitScript(
    ({ fixture, defaultTheme }) => {
      const files = { ...fixture.files };
      const dirs = new Set(fixture.dirs || []);
      const pdfBase64 = fixture.pdfBase64 || null;
      const pdfFiles = fixture.pdfFiles || {};
      const calls = [];
      const settings = fixture.settings || {
        last_folder: fixture.folderPath || null,
        vim_mode: true,
        show_toolbar: true,
        theme: 'default',
        zoom: 1,
        graph_folders: [],
        sidebar_width: null,
      };
      const themes = (fixture.themes && fixture.themes.length
        ? fixture.themes
        : [{ id: 'default', name: 'Default (Yttrium)', css: defaultTheme, builtin: true, defaultCss: defaultTheme }]
      ).map((t) => ({
        id: t.id,
        name: t.name || t.id,
        css: t.css,
        builtin: !!t.builtin,
        defaultCss: t.defaultCss ?? (t.builtin ? t.css : null),
      }));
      const themeDirPath = fixture.themeDirPath || '/mock/config/themes';
      const eventListeners = new Map();
      const mock = {
        files,
        dirs,
        calls,
        settings,
        themes,
        initialFolder: fixture.initialFolder || null,
        pickFolder: fixture.pickFolder || null,
        emit(event, payload) {
          const set = eventListeners.get(event);
          if (!set) return;
          for (const handler of Array.from(set)) {
            handler({ event, id: 1, payload });
          }
        },
      };
      window.__mock = mock;

      function normalizeRel(p) {
        const parts = [];
        for (const part of String(p || '').replace(/\\/g, '/').split('/')) {
          if (!part || part === '.') continue;
          if (part === '..') { parts.pop(); continue; }
          parts.push(part);
        }
        return parts.join('/');
      }
      function buildTree() {
        const root = { dirs: new Map(), files: [] };
        const ensureDir = (path) => {
          const parts = path.split('/').filter(Boolean);
          let node = root;
          let acc = '';
          for (const p of parts) {
            acc = acc ? `${acc}/${p}` : p;
            if (!node.dirs.has(p)) node.dirs.set(p, { name: p, path: acc, dirs: new Map(), files: [] });
            node = node.dirs.get(p);
          }
          return node;
        };
        for (const d of dirs) ensureDir(d);
        for (const path of Object.keys(files)) {
          const parts = path.split('/');
          const name = parts.pop();
          const parent = ensureDir(parts.join('/'));
          parent.files.push(name);
        }
        const conv = (node, prefix) => {
          const out = [];
          for (const d of Array.from(node.dirs.values()).sort((a, b) => a.name.localeCompare(b.name))) {
            const p = prefix ? `${prefix}/${d.name}` : d.name;
            out.push({ name: d.name, path: p, is_dir: true, children: conv(d, p) });
          }
          for (const f of node.files.sort((a, b) => a.localeCompare(b))) {
            out.push({ name: f, path: prefix ? `${prefix}/${f}` : f, is_dir: false, children: [] });
          }
          return out;
        };
        return conv(root, '');
      }
      function hasFile(rel) { return Object.prototype.hasOwnProperty.call(files, rel); }
      function folderSelected(rel, folders) {
        if (!folders || folders.length === 0) return true;
        for (const folder of folders) {
          const f = folder.replace(/^\/+|\/+$/g, '').toLowerCase();
          if (!f) return true;
          if (rel.toLowerCase().startsWith(f + '/')) return true;
        }
        return false;
      }
      function scanGraph(folders) {
        const ids = Object.keys(files).filter((rel) => /\.(md|markdown)$/i.test(rel) && folderSelected(rel, folders));
        const idSet = new Set(ids);
        const byBase = new Map();
        for (const id of ids) {
          const base = id.split('/').pop().toLowerCase();
          if (!byBase.has(base)) byBase.set(base, []);
          byBase.get(base).push(id);
        }
        function resolve(source, raw) {
          const target = raw.trim().replace(/\\/g, '/');
          if (!target) return null;
          const cands = [normalizeRel(target)];
          const last = cands[0].split('/').pop();
          if (!/\.[A-Za-z0-9]+$/.test(last)) {
            cands.push(cands[0] + '.md', cands[0] + '.markdown');
          }
          for (const c of cands) if (idSet.has(c)) return c;
          const dir = source.includes('/') ? source.slice(0, source.lastIndexOf('/')) : '';
          if (dir) {
            for (const c of cands) {
              const joined = normalizeRel(dir + '/' + c);
              if (idSet.has(joined)) return joined;
            }
          }
          for (const c of cands) {
            const base = c.split('/').pop().toLowerCase();
            const m = byBase.get(base);
            if (m && m.length === 1) return m[0];
            const suffix = '/' + c.toLowerCase();
            const sm = ids.filter((id) => id.toLowerCase().endsWith(suffix));
            if (sm.length === 1) return sm[0];
          }
          return null;
        }
        const nodes = ids.sort().map((id) => {
          const fname = id.split('/').pop();
          return {
            id,
            name: fname.replace(/\.(md|markdown)$/i, ''),
            folder: id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '',
          };
        });
        const edges = [];
        const seen = new Set();
        for (const id of ids) {
          const content = files[id] || '';
          const re = /\[\[([^\[\]\n]+)\]\]/g;
          let m;
          while ((m = re.exec(content)) !== null) {
            const inner = m[1];
            const target = inner.split('|')[0].split('#')[0].trim();
            if (!target) continue;
            const resolved = resolve(id, target);
            if (resolved && resolved !== id) {
              const key = id + '\u0000' + resolved;
              if (!seen.has(key)) {
                seen.add(key);
                edges.push({ source: id, target: resolved });
              }
            }
          }
        }
        return { nodes, edges };
      }

      function ensureDirExists(rel) {
        const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
        if (dir) {
          dirs.add(dir);
          const parts = dir.split('/');
          let acc = '';
          for (const p of parts) { acc = acc ? acc + '/' + p : p; dirs.add(acc); }
        }
      }

      const handlers = {
        async pick_folder() { return mock.pickFolder; },
        async list_tree() { return buildTree(); },
        async read_file({ root, rel }) {
          if (!hasFile(rel)) throw `File not found: ${rel}`;
          return files[rel];
        },
        async read_file_bytes({ root, rel }) {
          if (!hasFile(rel)) throw `File not found: ${rel}`;
          let bytes;
          const pdfData = pdfFiles[rel] || pdfBase64;
          if (/\.pdf$/i.test(rel) && pdfData) {
            const bin = atob(pdfData);
            bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          } else {
            bytes = new TextEncoder().encode(files[rel] || '');
          }
          return bytes.buffer;
        },
        async write_file({ root, rel, content }) {
          ensureDirExists(rel);
          files[rel] = content;
          mock.lastWrite = { rel, content };
          return null;
        },
        async create_file({ root, rel }) {
          if (hasFile(rel)) throw `Already exists: ${rel}`;
          ensureDirExists(rel);
          files[rel] = '';
          return null;
        },
        async create_dir({ root, rel }) {
          if (dirs.has(rel)) throw `Already exists: ${rel}`;
          ensureDirExists(rel + '/x');
          dirs.delete(rel + '/x');
          return null;
        },
        async rename_path({ root, from, to }) {
          if (!hasFile(from) && !dirs.has(from)) throw `Not found: ${from}`;
          if (hasFile(to) || dirs.has(to)) throw `Already exists: ${to}`;
          if (hasFile(from)) {
            files[to] = files[from];
            delete files[from];
          } else {
            for (const f of Object.keys(files)) {
              if (f === from || f.startsWith(from + '/')) {
                files[to + f.slice(from.length)] = files[f];
                delete files[f];
              }
            }
            for (const d of Array.from(dirs)) {
              if (d === from || d.startsWith(from + '/')) {
                dirs.delete(d);
                dirs.add(to + d.slice(from.length));
              }
            }
          }
          ensureDirExists(to);
          return null;
        },
        async delete_path({ root, rel }) {
          if (hasFile(rel)) { delete files[rel]; return null; }
          if (!dirs.has(rel)) throw `Not found: ${rel}`;
          for (const f of Object.keys(files)) {
            if (f === rel || f.startsWith(rel + '/')) delete files[f];
          }
          for (const d of Array.from(dirs)) {
            if (d === rel || d.startsWith(rel + '/')) dirs.delete(d);
          }
          return null;
        },
        async absolute_path({ root, rel }) { return `${root}/${rel}`; },
        async open_in_default_app({ root, rel }) { calls.push({ cmd: 'open_in_default_app', rel }); return null; },
        async open_url({ url }) { calls.push({ cmd: 'open_url', url }); return null; },
        async get_settings() { return JSON.parse(JSON.stringify(settings)); },
        async save_settings({ settings: next }) { Object.assign(settings, next); mock.settings = settings; return null; },
        async list_themes() {
          return themes.map(({ id, name, css, builtin }) => ({ id, name, css, builtin }));
        },
        async create_theme({ name, css }) {
          const display = String(name || '').trim().replace(/\s+/g, ' ');
          if (!display) throw 'Theme name cannot be empty';
          const base = display
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
          if (!base) throw 'Theme name must contain at least one letter or number.';
          let id = base;
          let n = 2;
          while (themes.some((t) => t.id === id)) {
            id = `${base}-${n}`;
            n++;
          }
          const body = String(css || '').replace(/^\s*\/\* Name:[\s\S]*?\*\/\s*/, '');
          const content = `/* Name: ${display.replace(/\*\//g, '')} */\n${body}`;
          const entry = {
            id,
            name: display,
            css: content,
            builtin: false,
            defaultCss: null,
          };
          themes.push(entry);
          return { id: entry.id, name: entry.name, css: entry.css, builtin: entry.builtin };
        },
        async save_theme_file({ id, css }) {
          const t = themes.find((x) => x.id === id);
          if (!t) throw `Theme not found: ${id}`;
          t.css = css;
          if (!t.builtin) {
            const m = /^\s*\/\* Name:\s*([\s\S]*?)\*\//.exec(css);
            if (m && m[1].trim()) t.name = m[1].trim();
          }
          return { id: t.id, name: t.name, css: t.css, builtin: t.builtin };
        },
        async delete_theme({ id }) {
          const t = themes.find((x) => x.id === id);
          if (!t) throw `Theme not found: ${id}`;
          if (t.builtin) throw 'Built-in themes cannot be deleted; use Reset to Default instead.';
          themes.splice(themes.indexOf(t), 1);
          return null;
        },
        async default_theme_css({ id }) {
          const t = themes.find((x) => x.id === id);
          if (!t || !t.builtin) throw `No built-in theme named ${id}`;
          return t.defaultCss ?? t.css;
        },
        async theme_dir_path() {
          return themeDirPath;
        },
        async take_initial_folder() {
          const folder = mock.initialFolder;
          mock.initialFolder = null;
          return folder;
        },
        async scan_graph({ folders }) {
          calls.push({ cmd: 'scan_graph', folders });
          return scanGraph(folders || []);
        },
      };

      window.__TAURI__ = {
        core: {
          invoke: async (cmd, args = {}) => {
            calls.push({ cmd, args });
            if (!handlers[cmd]) throw new Error(`Unknown mock command: ${cmd}`);
            return handlers[cmd](args);
          },
          convertFileSrc: (path) => `asset://localhost/${encodeURIComponent(path)}`,
        },
        event: {
          listen: async (event, handler) => {
            if (!eventListeners.has(event)) eventListeners.set(event, new Set());
            eventListeners.get(event).add(handler);
            return () => {
              eventListeners.get(event)?.delete(handler);
            };
          },
        },
      };
    },
    { fixture, defaultTheme: DEFAULT_THEME }
  );
}
