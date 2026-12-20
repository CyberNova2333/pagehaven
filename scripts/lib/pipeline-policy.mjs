// SPDX-License-Identifier: AGPL-3.0-only
// This file is part of Pagehaven · 页间 and is licensed under GNU AGPLv3 with Additional Terms (see LICENSE and LICENSE-ADDITIONAL_TERMS-zh-CN.md; ref: LICENSE-ADDITIONAL_TERMS-en.md).
import { DEPLOY_TARGETS, DEFAULT_RELEASE_TARGETS } from '@gallery/platform';
import { isDeepStrictEqual } from 'node:util';

export const MAIN_ONLY = "github.ref == 'refs/heads/main'";
export const PRODUCTION_ONLY = "env.DEPLOY_ENV == 'production' && env.DEPLOY_TARGET != 'none'";
const SETUP_SIGNING = 'bash scripts/ci/setup-signing-openssh.sh';
const REQUIRED_WORKFLOWS = ['checks.yml', 'release.yml', 'archive.yml', 'docs-pages.yml', 'demo-pages.yml'];
const LEGACY_SECRET_PATTERN = /PUBLISH_SECRETS_YML|DEPLOY_SECRETS_YML|run-with-secrets/;

// 唯一自动发布例外：固定到已审核版本的公共文档快照工作流。
 // 精确约束事件、路径、job、权限和秘密映射；业务发布守卫不变。
 const APPROVED_DOCS_WORKFLOW = {
  "name": "文档站自动快照发布",
  "permissions": {
    "contents": "read"
  },
  "concurrency": {
    "group": "docs-pages",
    "cancel-in-progress": false
  },
  "jobs": {
    "snapshot": {
      "name": "发布文档站快照",
      "if": "github.ref == 'refs/heads/main'",
      "permissions": {
        "contents": "write"
      },
      "uses": "CyberNova2333/cybernova-docs/.github/workflows/build-snapshot.yml@c61d02ab92cd9b6ffe77bea0fd44290384a840f9",
      "with": {
        "skip_publish": "${{ github.event_name == 'workflow_dispatch' && inputs.skip_deploy }}"
      },
      "secrets": {
        "DOCS_DISPATCH_APP_CLIENT_ID": "${{ secrets.DOCS_DISPATCH_APP_CLIENT_ID }}",
        "DOCS_DISPATCH_APP_PRIVATE_KEY": "${{ secrets.DOCS_DISPATCH_APP_PRIVATE_KEY }}",
        "DOCS_DISPATCH_TOKEN": "${{ secrets.DOCS_DISPATCH_TOKEN }}"
      }
    }
  },
  "on": {
    "push": {
      "branches": [
        "main"
      ],
      "paths": [
        "docs-site/**",
        "docs/**",
        "repo-docs/**",
        "README.md",
        "README.en.md",
        "ASSETS_LICENSES.md",
        "LICENSE*",
        "LICENSES/**",
        "licenses/**",
        "THIRD*NOTICES*",
        ".github/workflows/docs-pages.yml"
      ]
    },
    "workflow_dispatch": {
      "inputs": {
        "skip_deploy": {
          "description": "仅构建并校验文档，不更新公开快照",
          "required": false,
          "type": "boolean",
          "default": false
        }
      }
    }
  }
};

export function checkDocsSnapshotWorkflow(workflow) {
  return isDeepStrictEqual(workflow, APPROVED_DOCS_WORKFLOW)
    ? []
    : ['docs-pages.yml：必须符合已审核的固定 SHA 文档快照契约；禁止其他自动发布、权限扩大或秘密继承'];
}

// 独立样本站仍只允许 main 手动入口、固定 Action 及隔离的 Pages 发布任务。
const APPROVED_DEMO_WORKFLOW = {
  "name": "发布公开样本站",
  "permissions": {
    "contents": "read"
  },
  "concurrency": {
    "group": "pagehaven-demo-pages",
    "cancel-in-progress": false
  },
  "jobs": {
    "build": {
      "if": "github.ref == 'refs/heads/main'",
      "runs-on": "ubuntu-latest",
      "timeout-minutes": 25,
      "permissions": {
        "contents": "read"
      },
      "steps": [
        {
          "uses": "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
          "with": {
            "ref": "${{ github.sha }}",
            "persist-credentials": false
          }
        },
        {
          "uses": "pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1"
        },
        {
          "uses": "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
          "with": {
            "node-version": 22,
            "cache": "pnpm",
            "cache-dependency-path": "pnpm-lock.yaml"
          }
        },
        {
          "name": "安装锁定依赖",
          "run": "pnpm install --frozen-lockfile"
        },
        {
          "name": "构建仅含原创样例的公开体验站",
          "run": "node scripts/export-demo.mjs --out \"$RUNNER_TEMP/pagehaven-demo\""
        },
        {
          "name": "安装浏览器",
          "run": "pnpm exec playwright install --with-deps chromium"
        },
        {
          "name": "校验公开样本站",
          "env": {
            "PUBLIC_DEMO_DIR": "${{ runner.temp }}/pagehaven-demo"
          },
          "run": "node --test scripts/test/public-demo.test.mjs"
        },
        {
          "uses": "actions/upload-pages-artifact@56afc609e74202658d3ffba0e8f6dda462b719fa",
          "if": "${{ !inputs.skip_deploy }}",
          "with": {
            "path": "${{ runner.temp }}/pagehaven-demo"
          }
        }
      ]
    },
    "deploy": {
      "if": "github.ref == 'refs/heads/main' && !inputs.skip_deploy",
      "needs": "build",
      "runs-on": "ubuntu-latest",
      "timeout-minutes": 15,
      "permissions": {
        "pages": "write",
        "id-token": "write"
      },
      "environment": {
        "name": "github-pages",
        "url": "${{ steps.deployment.outputs.page_url }}"
      },
      "steps": [
        {
          "uses": "actions/deploy-pages@d6db90164ac5ed86f2b6aed7e0febac5b3c0c03e",
          "id": "deployment"
        }
      ]
    }
  },
  "on": {
    "workflow_dispatch": {
      "inputs": {
        "skip_deploy": {
          "description": "仅构建和校验样本站",
          "required": false,
          "type": "boolean",
          "default": false
        }
      }
    }
  }
};

export function expression(value) {
  return String(value ?? '').trim().replace(/^\$\{\{\s*|\s*\}\}$/g, '').trim();
}

export function hasDeploymentCommand(text) {
  return /publish:r2|release:activate|deploy:|scripts[\\/]deploy\.mjs|(?:wrangler|esa-cli|edgeone)\b[^\n]*\bdeploy\b|actions\/deploy-pages@/.test(text);
}

function sameValues(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    [...actual].sort().every((value, i) => value === [...expected].sort()[i]);
}

function orderedSteps(steps, commands, label, problems) {
  let previous = -1;
  for (const command of commands) {
    const index = steps.findIndex((step, i) => i > previous && step?.run === command);
    if (index < 0) {
      problems.push(label + '：缺少或顺序错误的独立步骤 ' + command);
      continue;
    }
    if (steps[index].if !== undefined || steps[index]['continue-on-error'] !== undefined) {
      problems.push(label + '：' + command + ' 不能条件跳过或继续失败');
    }
    previous = index;
  }
}

function checkAutomaticWorkflow(workflow, problems) {
  const label = 'checks.yml';
  const push = workflow.on?.push;
  if (!push || !sameValues(Object.keys(push), ['branches']) || !sameValues(push.branches, ['main'])) {
    problems.push(label + '：自动检查必须覆盖 main 的全部 push，不能限制路径或增加其他分支、标签');
  }
  const jobs = workflow.jobs ?? {};
  if (!sameValues(Object.keys(jobs), ['check'])) problems.push(label + '：必须有且仅有 check 检查任务');
  const job = jobs.check;
  if (!job || job.if !== undefined || job['continue-on-error'] !== undefined || job.needs !== undefined || job.uses !== undefined) {
    problems.push(label + '：检查任务不能缺失、条件跳过、允许失败或转交其他工作流');
  }
  const steps = Array.isArray(job?.steps) ? job.steps : [];
  orderedSteps(steps, [
    SETUP_SIGNING,
    'pnpm install --frozen-lockfile',
    'pnpm --dir docs-site install --frozen-lockfile',
    'pnpm audit --audit-level=moderate',
    'pnpm --dir docs-site audit --audit-level=moderate',
    'pnpm run check', 'pnpm test', 'pnpm run build', 'pnpm run check',
  ], label, problems);
  if (hasDeploymentCommand(JSON.stringify(jobs))) problems.push(label + '：自动检查中禁止发布或部署');
  if (hasSecretsExpression(workflow)) problems.push(label + '：自动检查不能读取发布密钥');
  for (const step of steps) {
    if (step.uses && !/^(?:actions\/(?:checkout|setup-node)|pnpm\/action-setup)@/.test(step.uses)) {
      problems.push(label + '：自动检查包含未核对的 Action ' + step.uses);
    }
  }
}

// 只识别 Actions 表达式里的上下文引用；普通文本和单引号字符串不是秘密引用。
function hasSecretsExpression(value) {
  if (value && typeof value === 'object') return Object.values(value).some(hasSecretsExpression);
  if (typeof value !== 'string') return false;
  for (let index = value.indexOf('${{'); index !== -1; index = value.indexOf('${{', index)) {
    index += 3;
    let source = '';
    let quoted = false;
    while (index < value.length) {
      if (value[index] === "'") {
        if (quoted && value[index + 1] === "'") { index += 2; continue; }
        quoted = !quoted;
        source += ' ';
        index += 1;
        continue;
      }
      if (!quoted && value.startsWith('}}', index)) { index += 2; break; }
      if (!quoted) source += value[index];
      index += 1;
    }
    if (/(?:^|[^\w.-])secrets(?![\w-])/i.test(source.replace(/\s*\.\s*/g, '.'))) return true;
  }
  return false;
}

function checkReleaseWorkflow(workflow, problems) {
  const label = 'release.yml';
  const inputs = workflow.on?.workflow_dispatch?.inputs ?? {};
  if (!sameValues(inputs.target?.options, ['none', 'all', ...DEPLOY_TARGETS]) || inputs.target?.type !== 'choice') {
    problems.push(label + '：手动发布选项必须覆盖全部注册目标、none 与 all');
  }
  if (!sameValues(inputs.deploy_env?.options, ['production', 'preview']) || inputs.deploy_env?.type !== 'choice') {
    problems.push(label + '：发布环境必须显式选择 production 或 preview');
  }
  const releaseJob = workflow.jobs?.release;
  if (expression(releaseJob?.environment) !== 'inputs.deploy_env') {
    problems.push(label + '：发布任务必须绑定 GitHub environment: ${{ inputs.deploy_env }}');
  }
  for (const [scope, env] of [['工作流', workflow.env], ['发布任务', releaseJob?.env]]) {
    if (hasSecretsExpression(env)) {
      problems.push(label + '：禁止在' + scope + '级 env 注入 secrets，必须按步骤最小授权');
    }
  }
  const steps = releaseJob?.steps ?? [];
  const deployIndexes = [];
  for (const target of DEPLOY_TARGETS) {
    const command = 'pnpm run deploy:' + target;
    const matches = steps.filter((step) => step.run === command);
    const expected = "env.DEPLOY_TARGET == '" + target + "'" + (DEFAULT_RELEASE_TARGETS.includes(target) ? " || env.DEPLOY_TARGET == 'all'" : '');
    if (matches.length !== 1 || expression(matches[0]?.if) !== expected || matches[0]?.['continue-on-error'] !== undefined) {
      problems.push(label + '：' + target + ' 部署步骤缺失、允许失败或选择条件错误');
    }
    if (matches[0]) deployIndexes.push(steps.indexOf(matches[0]));
  }
  const beforeUpload = [
    SETUP_SIGNING,
    'pnpm run build', 'pnpm run check',
    'pnpm run verify:manifest',
    'pnpm run release:prepare',
    'pnpm run publish:r2',
  ];
  orderedSteps(steps, beforeUpload, label, problems);
  const noSecretCommands = new Set([SETUP_SIGNING, 'pnpm install --frozen-lockfile', 'pnpm run build', 'pnpm run check']);
  for (const step of steps) {
    if (noSecretCommands.has(step?.run) && hasSecretsExpression(step.env)) {
      problems.push(label + '：' + step.run + ' 准备、安装与构建检查步骤禁止注入发布密钥');
    }
  }
  const upload = steps.findIndex((step) => step.run === beforeUpload.at(-1));
  const activation = steps.findIndex((step) => step.run === 'pnpm run release:activate');
  const status = steps.findIndex((step) => step.run === 'pnpm run status');
  if (deployIndexes.some((index) => index <= upload || index >= activation) || activation < 0 || status <= activation) {
    problems.push(label + '：必须先上传，再完成目标部署，然后启用生产版本并生成状态');
  }
  for (const index of [activation, status]) {
    if (index < 0 || expression(steps[index]?.if) !== PRODUCTION_ONLY || steps[index]?.['continue-on-error'] !== undefined) {
      problems.push(label + '：生产启用与状态步骤必须成功阻断，且排除预览和仅上传');
    }
  }
}

// 遍历实际工作流目录，新增自动入口同样受约束；不再从另一套配置推断 GitHub 行为。
export function checkGithubWorkflows(workflows) {
  const problems = [];
  for (const name of REQUIRED_WORKFLOWS) {
    if (!workflows[name]) problems.push(name + '：缺少必需工作流');
  }
  for (const [name, workflow] of Object.entries(workflows)) {
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
      problems.push(name + '：工作流必须是对象');
      continue;
    }
    if (LEGACY_SECRET_PATTERN.test(JSON.stringify(workflow))) {
      problems.push(name + '：禁止残留旧版 YAML 秘密包或 run-with-secrets.mjs 包装器');
    }
    if (name === 'demo-pages.yml') {
      if (!isDeepStrictEqual(workflow, APPROVED_DEMO_WORKFLOW)) problems.push('demo-pages.yml：必须符合已审核的手动样本站发布契约');
      continue;
    }
    if (name === 'docs-pages.yml') {
      problems.push(...checkDocsSnapshotWorkflow(workflow));
      continue;
    }
    const events = workflow.on && typeof workflow.on === 'object' && !Array.isArray(workflow.on) ? Object.keys(workflow.on) : [];
    if (!sameValues(events, name === 'checks.yml' ? ['push', 'workflow_dispatch'] : ['workflow_dispatch'])) {
      problems.push(name + '：只允许手动入口，自动 main push 检查只能由 checks.yml 承担');
    }
    if (name === 'checks.yml') {
      checkAutomaticWorkflow(workflow, problems);
      continue;
    }
    if (name !== 'release.yml' && hasSecretsExpression(workflow)) {
      problems.push(name + '：非发布工作流不得读取 secrets');
    }
    const jobs = workflow.jobs;
    if (!jobs || typeof jobs !== 'object' || !Object.keys(jobs).length) {
      problems.push(name + '：缺少可执行任务');
      continue;
    }
    if (!workflow.concurrency?.group || workflow.concurrency?.['cancel-in-progress'] !== false) {
      problems.push(name + '：手动操作必须串行运行，不能取消已经进行的发布或归档');
    }
    for (const [id, job] of Object.entries(jobs)) {
      if (expression(job?.if) !== MAIN_ONLY) problems.push(name + '/' + id + '：手动操作必须限制在 main');
      if (job?.['continue-on-error'] !== undefined || job?.uses !== undefined) problems.push(name + '/' + id + '：不能忽略任务失败或转交未核对的工作流');
      for (const step of job?.steps ?? []) {
        if (step.uses && !/^[^@]+@[a-f0-9]{40}$/.test(step.uses)) {
          problems.push(name + '/' + id + '：手动工作流的 Action 必须固定到 40 位 commit SHA：' + step.uses);
        }
        if (step.uses?.startsWith('actions/checkout@') && step.with?.ref !== '${{ github.sha }}') {
          problems.push(name + '/' + id + '：检出必须固定到触发 SHA，不能随 main 后续移动');
        }
      }
    }
    if (name === 'release.yml') checkReleaseWorkflow(workflow, problems);
  }
  return problems;
}
