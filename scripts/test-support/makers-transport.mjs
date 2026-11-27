// 仅供部署子进程回归。保留 SDK 的目录打包、API 请求、轮询和结果解析，将两条网络路径接到本机。
const api = new URL(process.env.EDGEONE_API_BASE_URL);
if (api.protocol !== 'http:' || api.hostname !== '127.0.0.1') throw new Error('测试需要回环服务器');
const send = globalThis.fetch;
globalThis.fetch = (url, options) => {
  const address = new URL(url);
  if (address.href !== api.href && address.href !== process.env.TEST_MAKERS_SDK_ENDPOINT) {
    throw new Error('未预期的测试请求');
  }
  return send(api, options);
};

const runtime = new URL('./runtime.js', import.meta.resolve('@edgeone/makers-sdk'));
const { setCosUploadForTesting } = await import(runtime);
setCosUploadForTesting(async ({ archive }) => {
  const response = await send(new URL('/archive', api), { method: 'POST', body: archive, redirect: 'error' });
  return { outcome: 'response', httpStatus: response.status, headers: {}, body: {} };
});
