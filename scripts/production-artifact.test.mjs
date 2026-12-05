import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 产物级离线门禁：用真实 Vite 生产构建检查 Google2 入口装载的是本地适配层、
// 离线 Tailwind 与静态音效，而不是历史 Vue 页面或 CDN 资源。
// 只读取 app/client 源码与构建物，构建写入一次性临时目录，不触碰 dist、data 或用户文件。
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clientRoot = resolve(repository, 'app/client');

const scratch = mkdtempSync(join(tmpdir(), 'dafan-production-artifact-'));
process.on('exit', () => {
  try {
    rmSync(scratch, { recursive: true, force: true });
  } catch {
    // 清理失败不改变判定；scratch 位于 OS 临时目录
  }
});

function fail(message) {
  throw new Error(`[production-artifact] ${message}`);
}

function attribute(tag, name) {
  // 只接受独立的 src/href 属性，避免把 data-src、data-href 之类的钩子误当成入口引用。
  const match = tag.match(new RegExp(`(?<![\\w-])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

function withoutQuery(reference) {
  return reference.split('#')[0].split('?')[0];
}

function isRemote(reference) {
  return /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(reference) || /^[a-z][a-z0-9+.-]*:/i.test(reference);
}

function listFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
}

function sourceBytes(sourceDirectory, relativePath) {
  const path = join(sourceDirectory, 'public', relativePath);
  if (!existsSync(path)) fail(`source asset missing from app/client/public: ${relativePath}`);
  return readFileSync(path);
}

function assertCopiedAsset(dist, sourceDirectory, relativePath) {
  const built = join(dist, relativePath);
  if (!existsSync(built)) fail(`built artifact missing ${relativePath}`);
  if (!readFileSync(built).equals(sourceBytes(sourceDirectory, relativePath)))
    fail(`built artifact ${relativePath} differs from app/client/public source`);
}

/**
 * 校验一次真实构建目录。所有入口都从 HTML 的 script/link 标签与内联脚本引用推导，
 * 不依赖标签顺序；资源完整性对比 public 源字节，不写死散列或文件大小。
 */
export function assertProductionArtifact(dist, sourceDirectory = clientRoot) {
  const indexPath = join(dist, 'index.html');
  if (!existsSync(indexPath)) fail('missing index.html in build output');
  const html = readFileSync(indexPath, 'utf8');

  if (!/(?<![\w-])id\s*=\s*["']appViewport["']/.test(html))
    fail('index.html is not the Google2 production entry (missing #appViewport)');
  if (/(?<![\w-])id\s*=\s*["']app["']/.test(html)) fail('index.html contains the historical Vue mount point #app');

  const scriptTags = [...html.matchAll(/<script\b[^>]*>/gi)].map((match) => match[0]);
  const linkTags = [...html.matchAll(/<link\b[^>]*>/gi)].map((match) => match[0]);
  const references = [
    ...scriptTags.map((tag) => attribute(tag, 'src')),
    ...linkTags.map((tag) => attribute(tag, 'href'))
  ].filter((reference) => reference !== undefined && reference.trim() !== '' && reference.trim() !== '#');

  const remoteReferences = references.filter(isRemote);
  if (remoteReferences.length > 0)
    fail(`external/remote entry reference is not allowed: ${remoteReferences.join(', ')}`);

  const remoteHosts = ['cdn.tailwindcss.com', 'unpkg.com', 'cdn.jsdelivr.net', 'esm.sh', 'cdnjs.cloudflare.com'];
  const remoteHost = remoteHosts.find((host) => html.includes(host));
  if (remoteHost !== undefined) fail(`index.html references remote host ${remoteHost}`);

  if (/<script\b[^>]*\btype\s*=\s*["']module["']/i.test(html))
    fail('index.html loads a Vite module bundle; Google2 must load scripts directly');
  if (/\bsrc\s*=\s*["'][^"']*\/src\/main\.[cm]?[jt]sx?["']/i.test(html))
    fail('index.html loads the historical Vue entry /src/main instead of the Google2 adapter');

  const seen = new Set();
  for (const reference of references) {
    const normalized = withoutQuery(reference);
    if (seen.has(normalized)) fail(`duplicate entry reference: ${normalized}`);
    seen.add(normalized);
  }

  const adapterReferences = references.filter((reference) => withoutQuery(reference) === '/google2-adapter.js');
  if (adapterReferences.length !== 1)
    fail(`expected exactly one local Google2 adapter /google2-adapter.js, found ${adapterReferences.length}`);

  const localReferences = references.filter(
    (reference) => !isRemote(reference) && !withoutQuery(reference).startsWith('/uploads/')
  );
  for (const reference of localReferences) {
    const builtPath = resolve(dist, withoutQuery(reference).replace(/^\.?\//, ''));
    if (!existsSync(builtPath)) fail(`entry asset referenced by index.html is missing from build: ${reference}`);
  }

  const adapterPath = join(dist, 'google2-adapter.js');
  if (!existsSync(adapterPath)) fail('missing built google2-adapter.js');
  const adapterBytes = readFileSync(adapterPath);
  if (!adapterBytes.equals(sourceBytes(sourceDirectory, 'google2-adapter.js')))
    fail('built google2-adapter.js differs from app/client/public source (stale or replaced adapter)');
  if (!adapterBytes.includes("'/api/v1'")) fail('google2-adapter.js does not bind the real /api/v1 API');

  const tailwindFiles = listFiles(join(sourceDirectory, 'public/assets/tailwind'));
  if (tailwindFiles.length === 0) fail('no offline Tailwind build in app/client/public/assets/tailwind');
  for (const fileName of tailwindFiles) {
    const relativePath = `assets/tailwind/${fileName}`;
    if (!seen.has(`/${relativePath}`)) fail(`index.html does not load offline Tailwind asset /${relativePath}`);
    assertCopiedAsset(dist, sourceDirectory, relativePath);
  }
  const tailwindReferences = references.filter((reference) => withoutQuery(reference).includes('/assets/tailwind/'));
  if (tailwindReferences.length !== tailwindFiles.length)
    fail(`expected ${tailwindFiles.length} local Tailwind reference(s), found ${tailwindReferences.length}`);
  const tailwindBytes = sourceBytes(sourceDirectory, `assets/tailwind/${tailwindFiles[0]}`);
  if (!tailwindBytes.includes('--tw-')) fail('offline Tailwind asset is not a real Tailwind build');

  const audioReferences = [
    ...new Set(
      [...html.matchAll(/(?:^|[^A-Za-z0-9_./-])\/?assets\/audio\/([A-Za-z0-9_.-]+\.m4a)/g)].map(
        (match) => `assets/audio/${match[1]}`
      )
    )
  ];
  if (audioReferences.length === 0) fail('index.html does not reference any static audio asset');
  const audioFiles = listFiles(join(sourceDirectory, 'public/assets/audio'));
  if (audioFiles.length === 0) fail('no static audio assets in app/client/public/assets/audio');
  for (const reference of audioReferences) {
    const fileName = reference.slice('assets/audio/'.length);
    if (!audioFiles.includes(fileName)) fail(`audio reference has no app/client/public source: ${reference}`);
  }
  for (const fileName of audioFiles) {
    const relativePath = `assets/audio/${fileName}`;
    if (!audioReferences.includes(relativePath)) fail(`index.html does not reference shipped audio ${relativePath}`);
    assertCopiedAsset(dist, sourceDirectory, relativePath);
  }

  return {
    adapterBytes: adapterBytes.length,
    tailwindFiles,
    audioFiles
  };
}

function viteEntry() {
  const require = createRequire(resolve(clientRoot, 'package.json'));
  return resolve(dirname(require.resolve('vite/package.json')), 'bin/vite.js');
}

function buildArtifact(destination) {
  const result = spawnSync(
    process.execPath,
    [viteEntry(), 'build', '--outDir', destination, '--emptyOutDir', '--logLevel', 'warn'],
    { cwd: clientRoot, encoding: 'utf8', env: { ...process.env } }
  );
  assert.equal(result.status, 0, `vite build failed\n${result.stdout}\n${result.stderr}`);
}

const artifact = join(scratch, 'build');
before(() => {
  buildArtifact(artifact);
});

test('real Vite build ships the local Google2 adapter, offline Tailwind and audio', () => {
  const summary = assertProductionArtifact(artifact);
  assert.ok(summary.adapterBytes > 0);
  assert.ok(summary.tailwindFiles.length > 0);
  assert.ok(summary.audioFiles.length > 0);
});

function mutatedArtifact(name, mutate) {
  const target = join(scratch, `mutation-${name}`);
  cpSync(artifact, target, { recursive: true });
  mutate(target);
  return target;
}

function rewriteHtml(dist, transform) {
  const path = join(dist, 'index.html');
  writeFileSync(path, transform(readFileSync(path, 'utf8')));
}

test('rejects a build with the adapter file removed', () => {
  const dist = mutatedArtifact('missing-adapter', (target) => rmSync(join(target, 'google2-adapter.js')));
  assert.throws(
    () => assertProductionArtifact(dist),
    /entry asset referenced by index\.html is missing from build: \/google2-adapter\.js/
  );
});

test('rejects a build whose index.html no longer loads the adapter', () => {
  const dist = mutatedArtifact('unreferenced-adapter', (target) => {
    rewriteHtml(target, (html) => html.replace(/[ \t]*<script src="\/google2-adapter\.js"><\/script>\r?\n?/, ''));
  });
  assert.throws(() => assertProductionArtifact(dist), /expected exactly one local Google2 adapter/);
});

test('rejects a build whose adapter is replaced by an old bundle', () => {
  const dist = mutatedArtifact('stale-adapter', (target) => {
    writeFileSync(join(target, 'google2-adapter.js'), '(()=>{})();\n');
  });
  assert.throws(() => assertProductionArtifact(dist), /differs from app\/client\/public source/);
});

test('rejects a duplicated adapter entry', () => {
  const dist = mutatedArtifact('duplicate-adapter', (target) => {
    rewriteHtml(target, (html) => html.replace('</body>', '<script src="/google2-adapter.js"></script>\n</body>'));
  });
  assert.throws(() => assertProductionArtifact(dist), /duplicate entry reference/);
});

test('rejects an external adapter entry (CDN)', () => {
  const dist = mutatedArtifact('remote-adapter', (target) => {
    rewriteHtml(target, (html) => html.replace('/google2-adapter.js', 'https://unpkg.com/vue@3/dist/vue.global.js'));
  });
  assert.throws(() => assertProductionArtifact(dist), /external\/remote entry reference is not allowed/);
});

test('rejects the historical Vue module entry', () => {
  const dist = mutatedArtifact('vue-entry', (target) => {
    rewriteHtml(target, (html) =>
      html.replace('<script src="/google2-adapter.js"></script>', '<script type="module" src="/src/main.ts"></script>')
    );
  });
  assert.throws(() => assertProductionArtifact(dist), /Vite module bundle/);
});

test('rejects an entry that reintroduces the historical Vue mount root', () => {
  const dist = mutatedArtifact('vue-mount-root', (target) => {
    rewriteHtml(target, (html) =>
      html.replace('<div class="viewport-frame" id="appViewport">', '<div id="app"><div id="appViewport">')
    );
  });
  assert.throws(() => assertProductionArtifact(dist), /historical Vue mount point #app/);
});

test('rejects a missing offline Tailwind entry', () => {
  const dist = mutatedArtifact('missing-tailwind', (target) => {
    rewriteHtml(target, (html) => html.replace(/[ \t]*<script src="\/assets\/tailwind\/[^"]+"><\/script>\r?\n?/, ''));
  });
  assert.throws(() => assertProductionArtifact(dist), /does not load offline Tailwind asset/);
});

test('rejects a CDN Tailwind entry', () => {
  const dist = mutatedArtifact('cdn-tailwind', (target) => {
    rewriteHtml(target, (html) =>
      html.replace(
        /<script src="\/assets\/tailwind\/[^"]+"><\/script>/,
        '<script src="https://cdn.tailwindcss.com"></script>'
      )
    );
  });
  assert.throws(() => assertProductionArtifact(dist), /external\/remote entry reference|remote host/);
});

test('rejects a build missing the offline Tailwind file itself', () => {
  const dist = mutatedArtifact('missing-tailwind-file', (target) =>
    rmSync(join(target, 'assets/tailwind'), { recursive: true, force: true })
  );
  assert.throws(() => assertProductionArtifact(dist), /built artifact missing assets\/tailwind\/|missing from build/);
});

test('rejects a build missing a shipped audio asset', () => {
  const dist = mutatedArtifact('missing-audio', (target) => rmSync(join(target, 'assets/audio/wheel_winner.m4a')));
  assert.throws(() => assertProductionArtifact(dist), /built artifact missing assets\/audio\/wheel_winner\.m4a/);
});

test('rejects an audio reference with no public source', () => {
  const dist = mutatedArtifact('unknown-audio', (target) => {
    rewriteHtml(target, (html) => html.replace('assets/audio/wheel_exclude.m4a', 'assets/audio/ghost.m4a'));
  });
  assert.throws(() => assertProductionArtifact(dist), /audio reference has no app\/client\/public source/);
});
