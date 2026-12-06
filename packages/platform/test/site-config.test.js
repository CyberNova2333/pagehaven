import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import yaml from 'js-yaml';
import { generateAll, parseSiteConfig } from '../src/index.js';

const source = yaml.load(await readFile(new URL('../../../site.config.yaml', import.meta.url), 'utf8'));

test('手机操作界面默认开启，可显式关闭，拒绝非布尔值且不改变平台产物', async () => {
  const config = structuredClone(source);
  delete config.features.mobile_reader;
  assert.equal(parseSiteConfig(yaml.dump(config)).features.mobile_reader, true);
  const baseline = await generateAll(parseSiteConfig(yaml.dump(config)));
  for (const enabled of [true, false]) {
    config.features.mobile_reader = enabled;
    const parsed = parseSiteConfig(yaml.dump(config));
    assert.equal(parsed.features.mobile_reader, enabled);
    assert.deepEqual(await generateAll(parsed), baseline);
  }
  for (const invalid of ['true', 'false', 0, 1, null]) {
    config.features.mobile_reader = invalid;
    assert.throws(() => parseSiteConfig(yaml.dump(config)), /features\.mobile_reader/);
  }
});

test('旧配置未声明增强分页时保持关闭，显式布尔值可开启或关闭', () => {
  const config = structuredClone(source);
  delete config.features.comimi_reader;
  assert.equal(parseSiteConfig(yaml.dump(config)).features.comimi_reader, false);
  for (const enabled of [true, false]) {
    config.features.comimi_reader = enabled;
    assert.equal(parseSiteConfig(yaml.dump(config)).features.comimi_reader, enabled);
  }
});

test('增强分页开关拒绝字符串、数字和空值，避免配置误开启', () => {
  for (const invalid of ['true', 'false', 0, 1, null]) {
    const config = structuredClone(source);
    config.features.comimi_reader = invalid;
    assert.throws(() => parseSiteConfig(yaml.dump(config)), /features\.comimi_reader/);
  }
});

test('增强分页不改变平台响应头、重定向或配置生成物', async () => {
  const config = structuredClone(source);
  config.features.comimi_reader = false;
  const baseline = await generateAll(parseSiteConfig(yaml.dump(config)));
  config.features.comimi_reader = true;
  assert.deepEqual(await generateAll(parseSiteConfig(yaml.dump(config))), baseline);
  assert.deepEqual(Object.keys(baseline).sort(), ['_headers', '_redirects', 'edgeone.json', 'esa.jsonc', 'wrangler.jsonc']);
});

test('旧配置缺少品牌与外观设置时沿用原站点外观，部分外观也补齐默认值', () => {
  const config = structuredClone(source);
  delete config.site.logo;
  delete config.site.tagline;
  delete config.appearance;
  const parsed = parseSiteConfig(yaml.dump(config));
  assert.equal(parsed.site.logo, '/favicon.svg');
  assert.equal(parsed.site.tagline, '在页间，遇见好故事');
  assert.deepEqual(parsed.appearance, { theme: 'paper', accent: '', font: 'serif', show_search: true, show_library: true });
  config.appearance = { theme: 'plum' };
  assert.deepEqual(parseSiteConfig(yaml.dump(config)).appearance, { ...parsed.appearance, theme: 'plum' });
});

test('站点外观接受受限的颜色、字体、Logo 与空页脚，不改变三平台配置产物', async () => {
  const config = parseSiteConfig(yaml.dump(source));
  const baseline = await generateAll(config);
  for (const theme of ['paper', 'ocean', 'plum']) {
    const custom = structuredClone(config);
    custom.site.logo = 'https://assets.example.org/site-logo';
    custom.site.tagline = '';
    custom.appearance = { theme, accent: '#Aa33CC', font: 'sans', show_search: false, show_library: false };
    const parsed = parseSiteConfig(yaml.dump(custom));
    assert.deepEqual(parsed.appearance, custom.appearance);
    assert.equal(parsed.site.tagline, '');
    assert.deepEqual(await generateAll(parsed), baseline);
  }
  config.site.logo = '/branding/site-logo.svg';
  assert.equal(parseSiteConfig(yaml.dump(config)).site.logo, '/branding/site-logo.svg');
});

test('品牌与外观设置拒绝脚本地址、路径绕过、任意 CSS、错误类型及未知键', () => {
  const cases = [
    ['site', 'logo', 'javascript:alert(1)'], ['site', 'logo', 'data:image/svg+xml,test'],
    ['site', 'logo', 'http://assets.example.org/logo.svg'], ['site', 'logo', '//assets.example.org/logo.svg'],
    ['site', 'logo', 'https://name:password@assets.example.org/logo.svg'],
    ['site', 'logo', '/branding/../logo.svg'], ['site', 'logo', '/branding/%2e%2e/logo.svg'],
    ['site', 'logo', 'https://assets.example.org/%0alogo.svg'], ['site', 'logo', '/logo.png'],
    ['site', 'tagline', 'x'.repeat(161)], ['site', 'tagline', '第一行\n第二行'],
    ['appearance', 'theme', 'custom'], ['appearance', 'font', 'external-font'],
    ['appearance', 'accent', '#fff'], ['appearance', 'accent', 'red'],
    ['appearance', 'accent', '#123456; background:url(https://assets.example.org/a)'],
    ['appearance', 'show_search', 'false'], ['appearance', 'show_library', 0],
    ['appearance', 'extra', true],
  ];
  for (const [section, field, value] of cases) {
    const config = parseSiteConfig(yaml.dump(source));
    config[section][field] = value;
    assert.throws(() => parseSiteConfig(yaml.dump(config)), undefined, `${section}.${field}: ${JSON.stringify(value)}`);
  }
});

test('旧配置缺少 rag 与新特性开关时默认关闭并补齐配置默认值，且不改变平台产物', async () => {
  const config = structuredClone(source);
  delete config.features.rag;
  delete config.features.semantic_search;
  delete config.rag;
  const parsed = parseSiteConfig(yaml.dump(config));
  assert.equal(parsed.features.rag, false);
  assert.equal(parsed.features.semantic_search, false);
  assert.equal(parsed.rag.prefix, 'rag/');
  assert.equal(parsed.rag.window_pages, 2);
  assert.equal(parsed.rag.window_stride, 1);
  assert.equal(parsed.rag.embedding.provider, 'local-hash');
  assert.equal(parsed.rag.embedding.dim, 256);

  const baseline = await generateAll(parsed);
  const enabled = structuredClone(parsed);
  enabled.features.rag = true;
  enabled.features.semantic_search = true;
  assert.deepEqual(await generateAll(parseSiteConfig(yaml.dump(enabled))), baseline);
});

test('rag 配置拒绝非法前缀、步长大于窗口、非安全端点与缺失自托管资源清单', () => {
  const invalidStride = structuredClone(source);
  invalidStride.rag.window_pages = 2;
  invalidStride.rag.window_stride = 3;
  assert.throws(() => parseSiteConfig(yaml.dump(invalidStride)), /window_stride/);

  const invalidPrefix = structuredClone(source);
  invalidPrefix.rag.prefix = '../rag/';
  assert.throws(() => parseSiteConfig(yaml.dump(invalidPrefix)), /rag\.prefix/);

  const invalidEndpoint = structuredClone(source);
  invalidEndpoint.rag.embedding.endpoint = 'http://example.org/v1/embeddings';
  assert.throws(() => parseSiteConfig(yaml.dump(invalidEndpoint)), /rag\.embedding\.endpoint/);

  const missingOnnx = structuredClone(source);
  missingOnnx.features.semantic_search = true;
  missingOnnx.rag.embedding.provider = 'onnx-cdn';
  assert.throws(() => parseSiteConfig(yaml.dump(missingOnnx)), /cdn_assets/);

  const outsidePrefix = structuredClone(source);
  const hash = 'a'.repeat(64);
  outsidePrefix.features.semantic_search = true;
  outsidePrefix.rag.embedding.provider = 'onnx-cdn';
  outsidePrefix.rag.embedding.cdn_assets = {
    runtimeJs: 'other/ort.mjs',
    runtimeJsSha256: hash,
    runtimeWasm: 'rag/ort.wasm',
    runtimeWasmSha256: hash,
    modelOnnx: 'rag/model.onnx',
    modelOnnxSha256: hash,
    vocabTxt: 'rag/vocab.txt',
    vocabTxtSha256: hash,
  };
  assert.throws(() => parseSiteConfig(yaml.dump(outsidePrefix)), /rag\.prefix/);

  const validOpenAi = structuredClone(source);
  validOpenAi.features.semantic_search = true;
  validOpenAi.rag.embedding.provider = 'openai-compatible';
  validOpenAi.rag.embedding.endpoint = 'http://127.0.0.1:8080/v1/embeddings';
  assert.equal(parseSiteConfig(yaml.dump(validOpenAi)).rag.embedding.provider, 'openai-compatible');

  for (const badPath of ['/', '/api/rag/']) {
    const invalidApiPath = structuredClone(source);
    invalidApiPath.rag.function_api_path = badPath;
    assert.throws(() => parseSiteConfig(yaml.dump(invalidApiPath)), /rag\.function_api_path/);
  }
});
