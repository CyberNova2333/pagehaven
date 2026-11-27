import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { chromium } from 'playwright';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DOCS = join(ROOT, 'docs-site');
const docsRequire = createRequire(join(DOCS, 'package.json'));
const routes = [
  '/',
  '/docs/',
  '/docs/deployment',
  '/docs/faq',
  '/docs/boundaries',
  '/docs/configuration',
  '/docs/interactions',
  '/docs/walkthrough',
  '/docs/architecture',
  '/docs/code-map',
  '/docs/changelog',
  '/api-reference/',
  '/en/',
  '/en/docs/',
  '/en/docs/deployment',
  '/en/docs/faq',
  '/en/docs/boundaries',
  '/en/docs/configuration',
  '/en/docs/interactions',
  '/en/docs/walkthrough',
  '/en/docs/architecture',
  '/en/docs/code-map',
  '/en/docs/changelog',
  '/en/api-reference/',
];

test('文档站：真实构建保留引用内容、静态链接与可查询的本地搜索索引', { timeout: 120_000 }, async (t) => {
  let manifest;
  try {
    manifest = docsRequire.resolve('vitepress/package.json');
  } catch {
    assert.fail('文档依赖未安装，请先运行 pnpm --dir docs-site install --frozen-lockfile；根目录 pnpm install 不安装独立文档项目');
  }
  const temp = await mkdtemp(join(tmpdir(), 'pagehaven-docs-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dist = join(temp, 'dist');
  // 确保临时产物中的搜索模块按 ESM 加载。
  await writeFile(join(temp, 'package.json'), '{"type":"module"}\n');
  const bin = join(dirname(manifest), docsRequire(manifest).bin.vitepress);
  const build = spawnSync(process.execPath, [bin, 'build', '--outDir', dist], {
    cwd: DOCS, encoding: 'utf8', timeout: 100_000, maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(build.status, 0, `${build.error ?? ''}\n${build.stdout}\n${build.stderr}`);

  const html = new Map();
  assert.ok(existsSync(join(dist, 'favicon.svg')));
  for (const route of routes) {
    const file = route === '/' ? 'index.html' : route.endsWith('/') ? `${route.slice(1)}index.html` : `${route.slice(1)}.html`;
    const content = await readFile(join(dist, file), 'utf8');
    assert.match(content, /<h1\b/, `${route} 应包含正文而非空外壳`);
    assert.match(content, /<link\b[^>]*rel="icon"[^>]*href="\/favicon\.svg"/);
    assert.doesNotMatch(content, /<!--\s*@include:/, `${route} 未解析引用正文`);
    html.set(route, content);
  }
  const resolveLink = (href, source) => {
    const url = new URL(href.replaceAll('&amp;', '&'), `https://docs.invalid${source}`);
    if (url.origin !== 'https://docs.invalid') return;
    const target = html.get(url.pathname) ?? (existsSync(join(dist, url.pathname)) ? 'standalone' : undefined);
    assert.ok(target, `${source} 中的 ${href} 没有对应静态文档页`);
    if (url.hash && target !== 'standalone') {
      const id = decodeURIComponent(url.hash.slice(1));
      assert.ok(target.includes(`id="${id}"`), `${source} 中的 ${href} 指向不存在的锚点`);
    }
  };
  for (const [route, content] of html) {
    for (const [, href] of content.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)) resolveLink(href, route);
  }
  assert.match(html.get('/'), /href="\/docs\//, '首页应包含进入文档站的链接');
  assert.match(html.get('/docs/architecture'), /架构/, '架构页面应包含架构说明');

  const chunks = join(dist, 'assets', 'chunks');
  // MiniSearch 属于 VitePress，不能依赖包管理器把传递依赖提升到文档项目根目录。
  const MiniSearch = createRequire(manifest)('minisearch');
  const files = await readdir(chunks);
  for (const [locale, query] of [['root', '架构'], ['en', 'architecture']]) {
    const indexes = files.filter((file) => new RegExp(`^@localSearchIndex${locale}\\..+\\.js$`).test(file));
    assert.equal(indexes.length, 1, `应生成 ${locale} 语言的本地搜索索引`);
    const { default: serialized } = await import(pathToFileURL(join(chunks, indexes[0])).href);
    const search = MiniSearch.loadJSON(serialized, { fields: ['title', 'titles', 'text'], storeFields: ['title', 'titles'] });
    const prefix = locale === 'en' ? '/en' : '';
    const results = search.search(query, { prefix: true });
    assert.ok(results.some((hit) => hit.id.startsWith(`${prefix}/docs/architecture#`)), `${locale} 搜索应能找到对应语言的架构说明`);
    for (const result of results) resolveLink(result.id, `${prefix}/`);
    const indexedRoutes = new Set(Object.values(JSON.parse(serialized).documentIds).map((id) => id.split('#')[0]));
    const localeRoutes = routes.filter((route) => route.startsWith('/en/') === (locale === 'en'));
    assert.deepEqual([...indexedRoutes].sort(), [...localeRoutes].sort(), `${locale} 索引应恰好覆盖该语言的全部 ${localeRoutes.length} 页，不混入另一语言`);
  }

  await t.test('不完整的深链仍能打开文档并选择下一个接口条目', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ locale: 'zh-CN' });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript(() => {
        for (const method of ['getItem', 'setItem', 'removeItem']) {
          globalThis.Storage.prototype[method] = () => { throw new Error('存储不可用'); };
        }
      });
      const files = new Set((await readdir(dist, { recursive: true })).map((name) => name.split(sep).join('/')));
      await page.route('**/*', (route) => {
        const url = new URL(route.request().url());
        let file = url.pathname.slice(1);
        if (url.pathname.endsWith('/')) file += 'index.html';
        return url.origin === 'https://docs.invalid' && files.has(file)
          ? route.fulfill({ path: join(dist, file) }) : route.fulfill({ status: 404 });
      });
      await page.goto('https://docs.invalid/api-reference/?lang=zh#unfinished%');
      await page.waitForURL('https://docs.invalid/api-reference/?lang=zh');
      await page.evaluate(() => { globalThis.location.hash = 'core-search-query'; });
      await page.waitForFunction(() => globalThis.document.querySelector('.apifox-signature-code')?.textContent.includes('queryLines'));
      await page.evaluate(() => { globalThis.location.hash = 'unfinished%'; });
      await page.waitForURL('https://docs.invalid/api-reference/?lang=zh');
      await page.getByRole('button', { name: '切换到质感模式', exact: true }).first().click();
      await page.getByRole('button', { name: '切换到简约模式', exact: true }).first().waitFor();
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
});
