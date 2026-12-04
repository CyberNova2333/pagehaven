import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import yaml from 'js-yaml';
import { DEPLOY_TARGETS } from '@gallery/platform';
import { checkGithubWorkflows, hasDeploymentCommand, MAIN_ONLY } from '../lib/pipeline-policy.mjs';

const root = new URL('../../', import.meta.url);
const directory = new URL('.github/workflows/', root);
const workflows = Object.fromEntries(await Promise.all((await readdir(directory)).filter((name) => /\.ya?ml$/.test(name))
  .map(async (name) => [name, yaml.load(await readFile(new URL(name, directory), 'utf8'))])));

test('实际 GitHub 工作流通过守卫，注册部署命令与按钮同步', async () => {
  assert.deepEqual(checkGithubWorkflows(workflows), []);
  const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  for (const target of DEPLOY_TARGETS) assert.equal(pkg.scripts['deploy:' + target], 'node scripts/deploy.mjs ' + target);
});

test('发布识别覆盖当前、未来目标与 Action，不误拒绝业务构建测试', () => {
  for (const command of [...DEPLOY_TARGETS, 'future-platform'].map((target) => 'pnpm run deploy:' + target)
    .concat(['node scripts/deploy.mjs workers', 'pnpm dlx wrangler deploy', 'esa-cli deploy', 'edgeone makers deploy dist',
      'pnpm run publish:r2', 'pnpm run release:activate', 'actions/deploy-pages@v4'])) {
    assert.equal(hasDeploymentCommand(command), true, command);
  }
  assert.equal(hasDeploymentCommand('pnpm run build && pnpm run check && pnpm test'), false);
});

test('真实工作流的自动入口越界、附加文件和不完整配置均被拒绝', async (t) => {
  const cases = {
    '缺少检查工作流': (candidate) => { delete candidate['checks.yml']; },
    '其他分支自动检查': (candidate) => { candidate['checks.yml'].on.push.branches.push('topic'); },
    '检查只看文档路径': (candidate) => { candidate['checks.yml'].on.push.paths = ['docs-site/**']; },
    '检查被改为 reusable workflow': (candidate) => { candidate['checks.yml'].on = { workflow_call: {} }; },
    '定时发布': (candidate) => { candidate['release.yml'].on.schedule = [{ cron: '* * * * *' }]; },
    '新增自动部署工作流': (candidate) => { candidate['extra.yaml'] = { on: { push: {} }, jobs: {} }; },
    '发布任务无 main 限制': (candidate) => { delete candidate['release.yml'].jobs.release.if; },
    '发布检出移动分支': (candidate) => { candidate['release.yml'].jobs.release.steps[0].with.ref = 'main'; },
    '归档取消在途执行': (candidate) => { candidate['archive.yml'].concurrency['cancel-in-progress'] = true; },
    '自动检查增加部署步骤': (candidate) => { candidate['checks.yml'].jobs.check.steps.push({ run: 'pnpm run deploy:workers' }); },
    '自动检查使用部署 Action': (candidate) => { candidate['checks.yml'].jobs.check.steps.push({ uses: 'actions/deploy-pages@v4' }); },
    '自动检查读取发布秘密': (candidate) => { candidate['checks.yml'].env = { SECRET: '${{ secrets.R2_SECRET_ACCESS_KEY }}' }; },
    '残留旧秘密包装器': (candidate) => { candidate['release.yml'].jobs.release.steps[5].run = 'node scripts/ci/run-with-secrets.mjs'; },
    '发布未绑定环境': (candidate) => { delete candidate['release.yml'].jobs.release.environment; },
    '样本站自动触发': (candidate) => { candidate['demo-pages.yml'].on.push = { branches: ['main'] }; },
    '样本站使用生产发布秘密': (candidate) => { candidate['demo-pages.yml'].jobs.build.steps[3].env = { TOKEN: 'secrets.PRODUCTION_TOKEN' }; },
    '样本站发布缺少构建依赖': (candidate) => { delete candidate['demo-pages.yml'].jobs.deploy.needs; },
    '样本站发布扩大权限': (candidate) => { candidate['demo-pages.yml'].jobs.deploy.permissions.contents = 'write'; },
    '文档工作流使用移动引用': (candidate) => { candidate['docs-pages.yml'].jobs.snapshot.uses = 'CyberNova2333/cybernova-docs/.github/workflows/build-snapshot.yml@main'; },
    '文档工作流使用未审核 SHA': (candidate) => { candidate['docs-pages.yml'].jobs.snapshot.uses = 'CyberNova2333/cybernova-docs/.github/workflows/build-snapshot.yml@' + 'a'.repeat(40); },
    '文档工作流增加 PR 事件': (candidate) => { candidate['docs-pages.yml'].on.pull_request = {}; },
    '文档工作流秘密继承': (candidate) => { candidate['docs-pages.yml'].jobs.snapshot.secrets = 'inherit'; },
    '文档工作流扩大权限': (candidate) => { candidate['docs-pages.yml'].jobs.snapshot.permissions.pages = 'write'; },
    '文档工作流扩大触发路径': (candidate) => { candidate['docs-pages.yml'].on.push.paths.push('**'); },
    '文档工作流增加任意任务': (candidate) => { candidate['docs-pages.yml'].jobs.extra = { steps: [{ run: 'pnpm run deploy:workers' }] }; },
    '签名工具准备步骤注入发布密钥': (candidate) => { candidate['release.yml'].jobs.release.steps.find((s) => s.run === 'bash scripts/ci/setup-signing-openssh.sh').env = { KEY: '${{ secrets.RELEASE_SIGNING_KEY }}' }; },
    '构建步骤注入发布密钥': (candidate) => { candidate['release.yml'].jobs.release.steps.find((s) => s.run === 'pnpm run build').env = { TOKEN: '${{ secrets.R2_SECRET_ACCESS_KEY }}' }; },
    '检查任务条件跳过': (candidate) => { candidate['checks.yml'].jobs.check.if = MAIN_ONLY; },
    '检查任务允许失败': (candidate) => { candidate['checks.yml'].jobs.check['continue-on-error'] = true; },
  };
  for (const [name, change] of Object.entries(cases)) {
    await t.test(name, () => {
      const candidate = structuredClone(workflows);
      change(candidate);
      assert.ok(checkGithubWorkflows(candidate).length, name);
    });
  }
});

test('发布秘密不从工作流或任务 env 继承，也不能注入签名准备、依赖安装与构建检查', async (t) => {
  const locations = {
    '工作流': (workflow, env) => { workflow.env = env; },
    '任务': (workflow, env) => { workflow.jobs.release.env = env; },
    ...Object.fromEntries(['bash scripts/ci/setup-signing-openssh.sh', 'pnpm install --frozen-lockfile', 'pnpm run build', 'pnpm run check']
      .map((command) => [command, (workflow, env) => { workflow.jobs.release.steps.find((step) => step.run === command).env = env; }])),
  };
  const forbidden = {
    '属性引用': { KEY: '${{ secrets.RELEASE_SIGNING_KEY }}' },
    '索引引用': { KEY: "${{ secrets['RELEASE_SIGNING_KEY'] }}" },
    '完整上下文映射': '${{ secrets }}',
    '上下文序列化': { KEY: '${{ toJSON(secrets) }}' },
    '大小写': { KEY: '${{ SeCrEtS.RELEASE_SIGNING_KEY }}' },
    '多行表达式': { KEY: '${{\n secrets.RELEASE_SIGNING_KEY\n }}' },
    '字符串内结束符及转义引号': { KEY: "${{ format('can''t }}', secrets.RELEASE_SIGNING_KEY) }}" },
    '后续表达式': { KEY: "${{ 'public' }}${{ toJSON(secrets) }}" },
  };
  const allowed = {
    '普通文本': { NOTE: 'secrets.RELEASE_SIGNING_KEY / secrets' },
    '引用字符串': { NOTE: "${{ 'secrets.RELEASE_SIGNING_KEY' }}" },
    '转义引号与结束符': { NOTE: "${{ format('can''t }} secrets') }}" },
    '普通变量': { NOTE: '${{ vars . secrets }}' },
    '带连字符属性': { SUFFIX: '${{ vars.release-secrets }}', PREFIX: '${{ vars.secrets-label }}' },
    '公开映射表达式': '${{ fromJSON(vars.PUBLIC_ENV) }}',
  };
  for (const [location, assign] of Object.entries(locations)) {
    for (const [name, env] of Object.entries(forbidden)) {
      await t.test(location + ' / 拒绝 ' + name, () => {
        const candidate = structuredClone(workflows);
        assign(candidate['release.yml'], env);
        assert.ok(checkGithubWorkflows(candidate).length, name);
      });
    }
    for (const [name, env] of Object.entries(allowed)) {
      await t.test(location + ' / 保留 ' + name, () => {
        const candidate = structuredClone(workflows);
        assign(candidate['release.yml'], env);
        assert.deepEqual(checkGithubWorkflows(candidate), [], name);
      });
    }
  }
});

test('重复的依赖安装步骤也逐一检查秘密，普通环境变量仍可使用', () => {
  const candidate = structuredClone(workflows);
  const steps = candidate['release.yml'].jobs.release.steps;
  const first = steps.find((step) => step.run === 'pnpm install --frozen-lockfile');
  const repeated = { ...first, env: { NOTE: '${{ vars.PUBLIC_VALUE }}' } };
  steps.splice(steps.indexOf(first) + 1, 0, repeated);
  assert.deepEqual(checkGithubWorkflows(candidate), [], '重复安装与普通变量本身不违反凭据隔离');
  repeated.env.RELEASE_SIGNING_KEY = '${{ secrets.RELEASE_SIGNING_KEY }}';
  assert.ok(checkGithubWorkflows(candidate).some((problem) =>
    problem.includes('pnpm install --frozen-lockfile') && problem.includes('发布密钥')),
  '不能只检查第一个同名命令而漏掉后续安装步骤');
});

test('检查与归档也拒绝实际秘密上下文，允许文档性普通文本', async (t) => {
  for (const file of ['checks.yml', 'archive.yml']) {
    for (const env of ['${{ secrets }}', { KEY: '${{ toJSON(SeCrEtS) }}' },
      { KEY: "${{ format('can''t }}', secrets.RELEASE_SIGNING_KEY) }}" }]) {
      await t.test(file + ' / ' + JSON.stringify(env), () => {
        const candidate = structuredClone(workflows);
        candidate[file].env = env;
        assert.ok(checkGithubWorkflows(candidate).length);
      });
    }
    const candidate = structuredClone(workflows);
    candidate[file].env = { NOTE: 'secrets.RELEASE_SIGNING_KEY', EXAMPLE: "${{ 'secrets' }}" };
    assert.deepEqual(checkGithubWorkflows(candidate), []);
  }
});

test('检查和上传之前的关键步骤必须独立、顺序执行并阻断失败', async (t) => {
  for (const file of ['checks.yml', 'release.yml']) {
    const id = file === 'checks.yml' ? 'check' : 'release';
    const commands = file === 'checks.yml'
      ? ['pnpm install --frozen-lockfile', 'pnpm --dir docs-site install --frozen-lockfile', 'pnpm audit --audit-level=moderate', 'pnpm --dir docs-site audit --audit-level=moderate', 'pnpm test']
      : ['pnpm run build', 'pnpm run check', 'pnpm run publish:r2'];
    for (const command of ['bash scripts/ci/setup-signing-openssh.sh', ...commands]) {
      for (const mode of ['missing', 'skip', 'continue', 'swallow', 'reorder']) {
        await t.test(file + ' / ' + command + ' / ' + mode, () => {
          const candidate = structuredClone(workflows);
          const steps = candidate[file].jobs[id].steps;
          const index = steps.findIndex((step) => step.run === command);
          assert.ok(index >= 0);
          if (mode === 'missing') steps.splice(index, 1);
          if (mode === 'skip') steps[index].if = 'false';
          if (mode === 'continue') steps[index]['continue-on-error'] = true;
          if (mode === 'swallow') steps[index].run += ' || true';
          if (mode === 'reorder') steps.push(...steps.splice(index, 1));
          assert.ok(checkGithubWorkflows(candidate).length, mode);
        });
      }
    }
  }
});

test('发布目标、上传部署启用顺序及预览隔离不能被工作流变更绕过', async (t) => {
  const cases = {
    '缺少目标选项': (w) => { w.on.workflow_dispatch.inputs.target.options.pop(); },
    '重复目标': (w) => { w.on.workflow_dispatch.inputs.target.options.push('all'); },
    '把旧 Pages 纳入 all': (w) => { w.jobs.release.steps.find((s) => s.name === 'deploy:cloudflare').if += " || env.DEPLOY_TARGET == 'all'"; },
    '部署吞错': (w) => { w.jobs.release.steps.find((s) => s.name === 'deploy:workers')['continue-on-error'] = true; },
    '预览也启用生产': (w) => { delete w.jobs.release.steps.find((s) => s.run === 'pnpm run release:activate').if; },
    '跳过部署直接启用': (w) => {
      const steps = w.jobs.release.steps;
      const at = steps.findIndex((s) => s.run === 'pnpm run release:activate');
      steps.unshift(...steps.splice(at, 1));
    },
  };
  for (const [name, change] of Object.entries(cases)) {
    await t.test(name, () => {
      const candidate = structuredClone(workflows);
      change(candidate['release.yml']);
      assert.ok(checkGithubWorkflows(candidate).length, name);
    });
  }
});
