import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import yaml from 'js-yaml';

const workflow = yaml.load(await readFile(new URL('../../.github/workflows/docs-pages.yml', import.meta.url), 'utf8'));
const checks = yaml.load(await readFile(new URL('../../.github/workflows/checks.yml', import.meta.url), 'utf8'));

test('检查流水线：自动入口限 main push，同时保留手动检查', () => {
  assert.deepEqual(Object.keys(checks.on).sort(), ['push', 'workflow_dispatch']);
  assert.deepEqual(checks.on.push, { branches: ['main'] });
});

test('检查流水线：文档安装、moderate 审计与统一测试不能漏掉、跳过或吞错', () => {
  const job = checks.jobs.check;
  assert.equal(job.if, undefined, '检查任务不能条件跳过');
  assert.equal(job['continue-on-error'], undefined, '检查任务失败必须阻断');
  const commands = [
    'pnpm --dir docs-site install --frozen-lockfile',
    'pnpm --dir docs-site audit --audit-level=moderate',
    'pnpm test',
  ];
  let previous = -1;
  for (const command of commands) {
    const matches = job.steps.filter((step) => step.run === command);
    assert.equal(matches.length, 1, `必须有一个独立步骤执行 ${command}，不能追加吞错命令`);
    const index = job.steps.indexOf(matches[0]);
    assert.ok(index > previous, '必须先安装，再审计，最后执行统一测试');
    assert.equal(matches[0].if, undefined, `${command} 不能条件跳过`);
    assert.equal(matches[0]['continue-on-error'], undefined, `${command} 失败必须终止`);
    previous = index;
  }
});

test('文档快照：仅主分支文档变更或手动触发，显式最小权限', () => {
  assert.deepEqual(Object.keys(workflow.on).sort(), ['push', 'workflow_dispatch']);
  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(workflow.concurrency, { group: 'docs-pages', 'cancel-in-progress': false });
  assert.deepEqual(Object.keys(workflow.jobs), ['snapshot']);
  const snapshot = workflow.jobs.snapshot;
  assert.equal(snapshot.if, "github.ref == 'refs/heads/main'");
  assert.equal(snapshot.uses, "CyberNova2333/cybernova-docs/.github/workflows/build-snapshot.yml@debd3f02819e9a6d86cfa2c71da8c5b5c88dc21a");
  assert.deepEqual(snapshot.permissions, { contents: 'write' });
  assert.deepEqual(snapshot.with, {"skip_publish": "${{ github.event_name == 'workflow_dispatch' && inputs.skip_deploy }}"});
  assert.deepEqual(snapshot.secrets, {
  "DOCS_DISPATCH_APP_CLIENT_ID": "${{ secrets.DOCS_DISPATCH_APP_CLIENT_ID }}",
  "DOCS_DISPATCH_APP_PRIVATE_KEY": "${{ secrets.DOCS_DISPATCH_APP_PRIVATE_KEY }}",
  "DOCS_DISPATCH_TOKEN": "${{ secrets.DOCS_DISPATCH_TOKEN }}"
});
  assert.equal(snapshot['continue-on-error'], undefined);
  assert.equal(snapshot.steps, undefined);
});
