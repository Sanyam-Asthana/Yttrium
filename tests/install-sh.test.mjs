// Tests for scripts/install.sh using a local mock GitHub Releases API and fake
// platform tools (uname/hdiutil/ditto/sudo/apt-get), so the Linux and macOS
// install paths can be exercised on any host.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const installScript = path.resolve(__dirname, '..', 'scripts', 'install.sh');


const execFileP = promisify(execFile);

async function run(file, args, options = {}) {
  try {
    const { stdout, stderr } = await execFileP(file, args, { encoding: 'utf8', ...options });
    return { status: 0, stdout, stderr };
  } catch (err) {
    return {
      status: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout || '',
      stderr: err.stderr || '',
    };
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function writeExe(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode: 0o755 });
}

async function startReleaseServer() {
  const fakeAppImage = '#!/bin/sh\nprintf "%s\\n" "$@" > "$FAKE_APP_LOG"\n';
  const fakeDeb = 'not a real deb\n';
  const fakeRpm = 'not a real rpm\n';
  const fakeDmg = 'not a real dmg\n';
  const iconPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const assets = {
    'Yttrium_0.1.0_amd64.deb': Buffer.from(fakeDeb),
    'Yttrium-0.1.0-1.x86_64.rpm': Buffer.from(fakeRpm),
    'Yttrium_0.1.0_amd64.AppImage': Buffer.from(fakeAppImage),
    'Yttrium_0.1.0_aarch64.dmg': Buffer.from(fakeDmg),
    'icon.png': iconPng,
  };
  let server;
  const base = await new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const urlPath = req.url || '/';
      if (urlPath.startsWith('/repos/test/yttrium/releases/')) {
        const origin = `http://127.0.0.1:${server.address().port}`;
        const assetList = Object.entries(assets).map(([name, buf], i) => ({
          id: i + 1,
          name,
          browser_download_url: `${origin}/download/${i + 1}/${name}`,
        }));
        assetList.push({
          id: 99,
          name: 'SHA256SUMS',
          browser_download_url: `${origin}/download/99/SHA256SUMS`,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        // GitHub's API currently returns compact single-line JSON; keep the
        // default fixture compact so the parser stays compatible with it.
        res.end(JSON.stringify({ tag_name: 'release-0.1.0', assets: assetList }));
        return;
      }
      if (urlPath === '/download/99/SHA256SUMS') {
        const text = Object.entries(assets)
          .map(([name, buf]) => `${sha256(buf)}  ${name}`)
          .join('\n') + '\n';
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(text);
        return;
      }
      const m = /^\/download\/(\d+)\/(.+)$/.exec(urlPath);
      if (m) {
        const name = decodeURIComponent(m[2]);
        const buf = assets[name];
        if (!buf) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(buf);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
  return { server, base };
}

function makeFakeBin(dir, { os, arch }) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  writeExe(
    path.join(bin, 'uname'),
    `#!/bin/sh
case "\${1:-}" in
  -m) echo ${arch} ;;
  *) echo ${os} ;;
esac
`
  );
  writeExe(path.join(bin, 'sudo'), '#!/bin/sh\nexec "$@"\n');
  writeExe(
    path.join(bin, 'apt-get'),
    `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/apt-args.txt"\n`
  );
  writeExe(
    path.join(bin, 'hdiutil'),
    `#!/bin/sh
if [ "\${1:-}" = "attach" ]; then
  shift
  mount=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -mountpoint) shift; mount="$1" ;;
    esac
    shift
  done
  mkdir -p "$mount/Yttrium.app/Contents/Resources"
  printf '#!/bin/sh\\necho fake ytt\\n' > "$mount/Yttrium.app/Contents/Resources/ytt"
  chmod 755 "$mount/Yttrium.app/Contents/Resources/ytt"
fi
exit 0
`
  );
  writeExe(path.join(bin, 'ditto'), '#!/bin/sh\nmkdir -p "$2"\ncp -R "$1/." "$2/"\n');
  return bin;
}

test('install.sh --help and argument validation', async () => {
  let res = await run('bash', [installScript, '--help'], { encoding: 'utf8' });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Usage:/);
  res = await run('bash', [installScript, '--bogus-option'], { encoding: 'utf8' });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /unknown option/);
  const syntax = await run('bash', ['-n', installScript], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
});

test('install.sh (Linux, --user AppImage) installs app, wrapper, desktop entry', async () => {
  const { server, base } = await startReleaseServer();
  try {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ytt-install-test-'));
    const fakeHome = path.join(tmp, 'home');
    const work = path.join(tmp, 'work');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(work, { recursive: true });
    const bin = makeFakeBin(tmp, { os: 'Linux', arch: 'x86_64' });
    const log = path.join(tmp, 'app-args.txt');
    const res = await run('bash', [installScript, '--user'], {
      cwd: work,
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: fakeHome,
        PATH: `${bin}:${process.env.PATH}`,
        YTTRIUM_API_BASE: base,
        YTTRIUM_REPO: 'test/yttrium',
        YTTRIUM_FORMAT: 'appimage',
      },
    });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /Verified SHA-256 checksum/);

    const appImage = path.join(fakeHome, '.local/opt/yttrium/Yttrium.AppImage');
    const ytt = path.join(fakeHome, '.local/bin/ytt');
    const desktop = path.join(fakeHome, '.local/share/applications/yttrium.desktop');
    const icon = path.join(fakeHome, '.local/share/icons/hicolor/128x128/apps/yttrium.png');
    assert.ok(fs.existsSync(appImage), 'AppImage installed');
    assert.ok(fs.existsSync(ytt), 'ytt wrapper installed');
    assert.ok(fs.existsSync(desktop), 'desktop entry installed');
    assert.ok(fs.existsSync(icon), 'icon installed');
    assert.match(fs.readFileSync(desktop, 'utf8'), new RegExp(`Exec=${appImage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '\\/')}`));

    // Running the wrapper should exec the AppImage with --open-folder <abs>.
    const targetFolder = path.join(work, 'notes');
    fs.mkdirSync(targetFolder);
    const wrapperRes = await run(ytt, ['.'], {
      cwd: targetFolder,
      env: { ...process.env, FAKE_APP_LOG: log, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.equal(wrapperRes.status, 0, wrapperRes.stderr);
    const args = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
    assert.ok(args.includes('--open-folder'), `expected --open-folder in ${JSON.stringify(args)}`);
    assert.ok(args.some((a) => a.endsWith('/notes')), `expected folder path in ${JSON.stringify(args)}`);

    // Uninstall removes user-level files.
    const un = await run('bash', [installScript, '--uninstall', '--user'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.equal(un.status, 0, un.stderr);
    assert.ok(!fs.existsSync(appImage));
    assert.ok(!fs.existsSync(ytt));
    assert.ok(!fs.existsSync(desktop));
    fs.rmSync(tmp, { recursive: true, force: true });
  } finally {
    server.close();
  }
});

test('install.sh (Linux, .deb) downloads, verifies and invokes apt-get', async () => {
  const { server, base } = await startReleaseServer();
  try {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ytt-install-deb-'));
    const fakeHome = path.join(tmp, 'home');
    fs.mkdirSync(fakeHome, { recursive: true });
    const bin = makeFakeBin(tmp, { os: 'Linux', arch: 'x86_64' });
    const res = await run('bash', [installScript, '--format', 'deb'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: fakeHome,
        PATH: `${bin}:${process.env.PATH}`,
        YTTRIUM_API_BASE: base,
        YTTRIUM_REPO: 'test/yttrium',
      },
    });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    const aptArgs = fs.readFileSync(path.join(tmp, 'apt-args.txt'), 'utf8');
    assert.match(aptArgs, /install/);
    assert.match(aptArgs, /Yttrium_0\.1\.0_amd64\.deb/);
    fs.rmSync(tmp, { recursive: true, force: true });
  } finally {
    server.close();
  }
});

test('install.sh (macOS, --user) mounts DMG, installs app + ytt CLI', async () => {
  const { server, base } = await startReleaseServer();
  try {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ytt-install-mac-'));
    const fakeHome = path.join(tmp, 'home');
    fs.mkdirSync(fakeHome, { recursive: true });
    const bin = makeFakeBin(tmp, { os: 'Darwin', arch: 'arm64' });
    const res = await run('bash', [installScript, '--user'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: fakeHome,
        PATH: `${bin}:${process.env.PATH}`,
        YTTRIUM_API_BASE: base,
        YTTRIUM_REPO: 'test/yttrium',
      },
    });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /Verified SHA-256 checksum/);
    const app = path.join(fakeHome, 'Applications/Yttrium.app');
    const ytt = path.join(fakeHome, '.local/bin/ytt');
    assert.ok(fs.existsSync(path.join(app, 'Contents/Resources/ytt')), 'app bundle installed');
    assert.ok(fs.existsSync(ytt), 'ytt CLI installed');
    assert.match(fs.readFileSync(ytt, 'utf8'), /fake ytt/);

    const un = await run('bash', [installScript, '--uninstall', '--user'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome, PATH: `${bin}:${process.env.PATH}` },
    });
    assert.equal(un.status, 0, un.stderr);
    assert.ok(!fs.existsSync(app));
    assert.ok(!fs.existsSync(ytt));
    fs.rmSync(tmp, { recursive: true, force: true });
  } finally {
    server.close();
  }
});

test('install.sh rejects checksum mismatch', async () => {
  const { server, base } = await startReleaseServer();
  try {
    // Override API to return a corrupt checksum file by pointing at a custom
    // server route is overkill; instead corrupt the asset server via a proxy.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ytt-install-bad-'));
    const fakeHome = path.join(tmp, 'home');
    fs.mkdirSync(fakeHome, { recursive: true });
    const bin = makeFakeBin(tmp, { os: 'Linux', arch: 'x86_64' });
    // A server that returns a wrong checksum for SHA256SUMS.
    let badServer;
    const badBase = await new Promise((resolve) => {
      badServer = http.createServer((req, res) => {
        const urlPath = req.url || '/';
        if (urlPath.startsWith('/repos/')) {
          const origin = `http://127.0.0.1:${badServer.address().port}`;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify(
              {
                assets: [
                  { name: 'Yttrium_0.1.0_amd64.AppImage', browser_download_url: `${origin}/app` },
                  { name: 'SHA256SUMS', browser_download_url: `${origin}/sums` },
                ],
              },
              null,
              2
            )
          );
          return;
        }
        if (urlPath === '/app') {
          res.writeHead(200);
          res.end('#!/bin/sh\necho nope\n');
          return;
        }
        if (urlPath === '/sums') {
          res.writeHead(200);
          res.end(`${'0'.repeat(64)}  Yttrium_0.1.0_amd64.AppImage\n`);
          return;
        }
        res.writeHead(404);
        res.end();
      });
      badServer.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${badServer.address().port}`));
    });
    try {
      const res = await run('bash', [installScript, '--user'], {
        env: {
          ...process.env,
          HOME: fakeHome,
          PATH: `${bin}:${process.env.PATH}`,
          YTTRIUM_API_BASE: badBase,
          YTTRIUM_REPO: 'test/yttrium',
          YTTRIUM_FORMAT: 'appimage',
        },
      });
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /checksum mismatch/);
    } finally {
      badServer.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  } finally {
    server.close();
  }
});
