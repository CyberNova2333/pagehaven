// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { loadSiteConfig } from './lib/config.mjs';
import { ROOT } from './lib/paths.mjs';
import { R2_ENV_KEYS } from './lib/r2.mjs';
import { parseSiteConfig } from '@gallery/platform';

const run = promisify(execFile);
const sample = join(ROOT, 'scripts', 'demo');
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.wasm': 'application/wasm', '.sqlite': 'application/vnd.sqlite3',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8',
};

// Only expose known reader files and the exact objects referenced by this build.
async function filesForDemo(dist, out) {
  const files = new Map();
  for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const url = file.slice(dist.length).split(sep).join('/');
    files.set(url, file);
    if (url.endsWith('/index.html')) files.set(url.slice(0, -'index.html'.length), file);
  }
  const { imageKeys, db, rag } = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
  for (const key of imageKeys) {
    const hash = /-([a-f0-9]{12})\.webp$/.exec(key)[1];
    const file = join(sample, 'art', hash + '.webp');
    const digest = createHash('sha256').update(await readFile(file)).digest('hex');
    if (!digest.startsWith(hash)) throw new Error('样张与图片摘要不符：' + key);
    files.set('/' + key, file);
  }
  for (const key of [db.key, db.chunks]) files.set('/' + key, join(out, 'db', basename(key)));
  if (rag) for (const key of [rag.key, rag.chunks]) files.set('/' + key, join(out, 'rag', basename(key)));
  return files;
}

/** 解析单段 HTTP Range: bytes=a-b / bytes=a- / bytes=-n；非法区间返回 { invalid: true }。 */
export function parseByteRange(header, total) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '')) return null;
  if (total <= 0) return { invalid: true };
  let start;
  let end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? total - 1 : Math.min(total - 1, Number(match[2]));
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= total || start > end) {
      return { invalid: true };
    }
  }
  return { start, end };
}

async function buildDemo({ rangeSearch = false, rag = false, semanticSearch = false, dataDir = join(sample, 'data'), publicDemo = false, mobileReader, comimiReader } = {}) {
  const work = await mkdtemp(join(tmpdir(), 'pagehaven-demo-'));
  const dist = join(work, 'dist');
  const out = join(work, 'out');
  const env = { ...process.env, BUILD_WORK_DIR: work, DATA_DIR: dataDir, DIST_DIR: dist,
    OUT_DIR: out, CONFIG_FILE: join(work, 'demo.yaml'), DEPLOY_ENV: 'preview', RELEASE_VERSION: 'local-demo' };
  for (const name of R2_ENV_KEYS) delete env[name];
  try {
    const config = publicDemo
      ? parseSiteConfig(await readFile(join(ROOT, 'site.config.yaml'), 'utf8'))
      : await loadSiteConfig();
    if (publicDemo) {
      Object.assign(config.site, { domain: 'pagehaven.cbnv.me', title: '页间 · Pagehaven 在线体验', tagline: '原创样例书库 · 体验阅读与台词检索' });
      config.images.hosts = ['pagehaven.cbnv.me'];
      config.features.search_function = false;
      config.redirects = [];
      config.seo.indexnow_key = '';
      config.deploy.github.cname = true;
    }
    config.site.logo = '/favicon.svg';
    Object.assign(config.features, { text_layer: true, range_search: Boolean(rangeSearch), platform_config: false });
    if (!publicDemo) {
      config.features.rag = Boolean(rag);
      config.features.semantic_search = Boolean(semanticSearch);
      if (typeof mobileReader === 'boolean') config.features.mobile_reader = mobileReader;
      if (typeof comimiReader === 'boolean') config.features.comimi_reader = comimiReader;
    }
    Object.assign(config.appearance, { show_search: true, show_library: true });
    await writeFile(env.CONFIG_FILE, JSON.stringify(config));
    const steps = ['config', 'manifest', 'db', ...(semanticSearch && !publicDemo ? ['rag'] : []), 'site', 'index', 'sitemap'];
    for (const step of steps) {
      const args = [join(ROOT, 'scripts', 'build-' + step + '.mjs')];
      if (step === 'site') args.push('--same-origin-assets');
      await run(process.execPath, args, { cwd: ROOT, env });
    }
    const files = await filesForDemo(dist, out);
    return { work, files };
  } catch (error) {
    await rm(work, { recursive: true, force: true });
    throw error;
  }
}

/** 公开构建只接受固定原创样例，不接受生产数据目录、对象存储或外部配置。 */
export async function exportPublicDemo(destination) {
  const target = resolve(destination);
  const { stdout } = await run('git', ['rev-parse', 'HEAD'], { cwd: ROOT });
  const sourceCommit = stdout.trim();
  if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error('缺少可核对的源提交');
  const { work, files } = await buildDemo({ publicDemo: true });
  let created = false;
  try {
    await mkdir(target); // 不覆盖任何已有目录
    created = true;
    for (const [url, file] of files) {
      if (url.endsWith('/')) continue; // HTTP 路由别名不是独立文件
      const dest = resolve(target, '.' + url);
      if (!url.startsWith('/') || !dest.startsWith(target + sep)) throw new Error('非法公开产物路径');
      await mkdir(resolve(dest, '..'), { recursive: true });
      await copyFile(file, dest);
      if (url.endsWith('.html')) {
        const html = await readFile(dest, 'utf8');
        const footer = '<p>公开原创样例 · <a href="https://docs.cbnv.me/pagehaven/">项目文档</a> · <a href="/licenses/public-demo.html">许可与对应源码</a></p>';
        if (html.includes('</footer>')) await writeFile(dest, html.replace('</footer>', footer + '</footer>'));
      }
    }
    for (const name of ['LICENSE', 'LICENSE-ADDITIONAL_TERMS-zh-CN.md', 'LICENSE-ADDITIONAL_TERMS-en.md', 'ASSETS_LICENSES.md']) {
      await copyFile(join(ROOT, name), join(target, 'licenses', name + '.txt'));
    }
    const source = 'https://github.com/CyberNova2333/pagehaven/tree/' + sourceCommit;
    await writeFile(join(target, 'licenses', 'public-demo.html'), '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="robots" content="noindex"><title>页间公开样例许可</title><h1>许可与对应源码</h1><p>Copyright © CyberNova and respective rights holders. 样例图片及台词为原创，按原项目 AGPLv3 许可；保留适用附加条款和各独立资产许可。</p><p><a href="' + source + '">对应源提交</a></p><ul><li><a href="LICENSE.txt">AGPLv3</a></li><li><a href="LICENSE-ADDITIONAL_TERMS-zh-CN.md.txt">附加条款</a></li><li><a href="LICENSE-ADDITIONAL_TERMS-en.md.txt">Additional Terms</a></li><li><a href="ASSETS_LICENSES.md.txt">资产与署名</a></li></ul><p><a href="/">返回体验站</a></p></html>');
    await writeFile(join(target, 'demo-info.json'), JSON.stringify({ schema: 1, mode: 'native', sourceCommit, sample: 'beacon' }) + '\n');
    console.log('公开样本站构建完成：' + target);
  } catch (error) {
    if (created) await rm(target, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function startDemo({ host = '127.0.0.1', port = 4321, rangeSearch = false, rag = false, semanticSearch = false, dataDir = join(sample, 'data'), mobileReader, comimiReader } = {}) {
  const { work, files } = await buildDemo({ rangeSearch, rag, semanticSearch, dataDir, mobileReader, comimiReader });
  try {
    const server = createServer(async (req, res) => {
      const file = files.get(req.url.split('?')[0]);
      if (!file || !['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(file ? 405 : 404).end();
        return;
      }
      try {
        const body = await readFile(file);
        const contentType = mime[extname(file)] || 'application/octet-stream';
        const range = req.method === 'GET' ? parseByteRange(req.headers.range, body.length) : null;
        if (range?.invalid) {
          res.writeHead(416, { 'Content-Range': `bytes */${body.length}` }).end();
          return;
        }
        if (range) {
          const slice = body.subarray(range.start, range.end + 1);
          res.writeHead(206, {
            'Content-Type': contentType,
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${range.start}-${range.end}/${body.length}`,
            'Content-Length': slice.length,
          });
          res.end(slice);
          return;
        }
        res.writeHead(200, { 'Content-Type': contentType, 'Accept-Ranges': 'bytes', 'Content-Length': body.length });
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch {
        res.writeHead(500).end();
      }
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, host, resolve));
    let closing;
    return { port: server.address().port, close() {
      // 浏览器可能留有尚未发出 HTTP 请求的预连接，退出预览时也要释放它。
      closing ??= new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      }).then(() => rm(work, { recursive: true, force: true }));
      return closing;
    } };
  } catch (error) {
    await rm(work, { recursive: true, force: true });
    throw error;
  }
}

/** 解析 demo CLI 参数，兼容 pnpm `pnpm run demo -- --range` 透传的前导 `--`。 */
export function parseDemoArgs(rawArgs = process.argv.slice(2)) {
  const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;
  const { values } = parseArgs({
    args,
    options: {
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '4321' },
      range: { type: 'boolean', default: false },
      rag: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (!/^\d+$/.test(values.port) || Number(values.port) > 65535) {
    throw new Error('--port 必须是 0–65535 之间的整数');
  }
  return { ...values, port: Number(values.port) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const values = parseDemoArgs();
  if (values.help) {
    console.log('用法：pnpm run demo -- [--host 127.0.0.1] [--port 4321] [--range] [--rag]');
    console.log('  --range  启用 features.range_search，以 Worker + HTTP 206 分块检索模式运行本地样本站');
    console.log('  --rag    启用 features.rag 与 features.semantic_search，启用剧情检索与问答工作台');
    process.exit(0);
  }
  console.log(`正在构建《潮汐手记》与本地台词库${values.range ? '（按块 Range 检索模式）' : ''}${values.rag ? '（含 RAG 工作台）' : ''}……`);
  const demo = await startDemo({ host: values.host, port: values.port, rangeSearch: values.range, rag: values.rag, semanticSearch: values.rag });
  console.log(`样本站已就绪${values.range ? '（按块 Range 模式）' : ''}，打开端口 ${demo.port} 或 http://localhost:${demo.port}/ ，在搜索页试试「灯塔」。`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => demo.close());
}
