#!/usr/bin/env bash
# bootstrap.sh —— 护栏铺设脚本(rev4)。两种用法：
#   A) 云端 Setup Script：填入 PKG_URL_DEFAULT 与从可信发布副本计算的 PKG_SHA256_DEFAULT。
#      (Setup Script 以 root、在仓库根目录运行；每个环境缓存只跑一次；环境变量不一定进得来，所以 URL 直接写死)
#   B) 本机(Droidspaces)：HOOK_PACKAGE_URL=file:///sdcard/guardrails-rev4-package.zip bash bootstrap.sh
#      再运行一次 = 升级(幂等；私有种子/映射表/缓存会保留)。
#
# 做的事(全部幂等，"不漏装、不重装")：
#   1. 下载并解包(zip 或 tgz)到 $GUARD，把脚本里写死的 /root/.claude/... 路径改写到 $GUARD
#   2. git 层：git config --global core.hooksPath -> $GUARD/hooks/git (所有仓库、含新 clone 的，自动生效；云端随快照保留)
#   3. Claude 层(仓库级)：向当前仓库(及 GUARD_REPOS 里列出的仓库)的 .claude/settings.json 合并 5 个 PreToolUse + SessionStart +
#      attribution.sessionUrl=false。按脚本文件名去重——仓库里已经提交过护栏 settings 的不会装第二遍；新写出的文件若未被 git 跟踪
#      则写进 .git/info/exclude，不污染 git status。云端只读仓库级 settings，这一步就是云端 Claude 层的全部。
#   4. Claude 层(用户级)：~/.claude/settings.json 同样合并一份(本机 CLI 用；云端会忽略，无害)
#   5. 依赖：ssh-keygen(R6 验签硬依赖)缺失时尽力 apt-get；python3/git/curl 缺失直接失败
#   6. 私有仓并集刷新(best-effort)：来源 = 种子文件 / GUARD_SEED_B64 / CNB_TOKEN(主来源) / 可选的 GitHub(GH_TOKEN_n、gh)。Setup Script 里拿不到环境变量
#      时这里会失败——没关系，仓库级 SessionStart hook 会在会话开始时(环境变量已就位)再刷；刷成功前守卫按 ERROR 拦一切写入/提交。
#   7. 跑 doctor 打印自检
#
# 云端环境还需要在 Environment 设置里配：
#   环境变量  CNB_TOKEN = CNB 访问令牌(名单主来源，只需读组织/仓库)； GUARD_SEED_B64 = `base64 -w0 private-seed.json`(owners/private/patterns)
#             可选：GH_TOKEN_1..N = 各 GitHub Owner 的 Metadata:Read PAT(只在仍有私有仓托管在 GitHub 时才需要)
#   网络白名单  CDN 域名 + api.cnb.cool (refresh/resolve 直连 CNB OpenAPI)；配了 GitHub 来源时再加 api.github.com
export PYTHONUTF8=1   # 中文 Windows / GBK 区域设置下让 python3 统一按 UTF-8 读写（标准流、open、子进程输出）
set -eu
# >>>>>>>>>>>>>>>>>>>>>>>>  改这一行：CDN 上的包地址(.zip 或 .tgz)  <<<<<<<<<<<<<<<<<<<<<<<<
PKG_URL_DEFAULT="${PKG_URL_DEFAULT:-https://YOUR-CDN.example/guardrails-rev4-package.zip}"
PKG_SHA256_DEFAULT=""
URL="${HOOK_PACKAGE_URL:-$PKG_URL_DEFAULT}"
EXPECTED="${HOOK_PACKAGE_SHA256:-$PKG_SHA256_DEFAULT}"
GUARD="${GUARD_DIR:-$HOME/.claude/guardrails}"
SETUP_VERSION="v4"
log(){ printf '[guardrails] %s\n' "$*"; }
die(){ log "失败: $*"; log "没有护栏就不该让 Agent 跑——请修好后重跑本脚本"; exit 1; }

# ---- 1. 依赖 ----
for b in python3 git curl; do command -v "$b" >/dev/null 2>&1 || die "缺少 $b"; done
if ! command -v ssh-keygen >/dev/null 2>&1; then
  log "缺少 ssh-keygen(R6 验签需要)，尝试安装 openssh-client…"
  (apt-get install -y openssh-client >/dev/null 2>&1 || (apt-get update >/dev/null 2>&1 && apt-get install -y openssh-client >/dev/null 2>&1)) \
    && log "openssh-client 已安装" || log "警告: 无法安装 openssh-client——签名相关检查会按保守拦截，请手动安装"
fi

# ---- 2. 下载 + 解包(保留本机私有文件与缓存) ----
case "$URL" in *YOUR-CDN.example*) die "PKG_URL_DEFAULT 还是占位符，请填 CDN 地址(或设置 HOOK_PACKAGE_URL)";; esac
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
case "$URL" in
  https://*) [[ "$EXPECTED" =~ ^[a-fA-F0-9]{64}$ ]] || die "远程包需要可信的 SHA-256 摘要"
    curl --proto '=https' --proto-redir '=https' -fsSL --max-time 120 -o "$TMP/pkg" -- "$URL" || die "远程包下载失败";;
  file:///*) curl --proto '=file' -fsS -o "$TMP/pkg" -- "$URL" || die "本地包读取失败";;
  *) die "安装地址必须是 HTTPS 或本地文件";;
esac
if [ -n "$EXPECTED" ]; then
  actual=$(python3 - "$TMP/pkg" <<'PY'
import hashlib, sys
h = hashlib.sha256()
with open(sys.argv[1], 'rb') as src:
    for chunk in iter(lambda: src.read(65536), b''):
        h.update(chunk)
print(h.hexdigest())
PY
  )
  [ "$actual" = "${EXPECTED,,}" ] || die "安装包 SHA-256 校验失败"
fi
mkdir -p "$TMP/x"
python3 - "$TMP/pkg" "$TMP/x" <<'PYTHON'
import shutil, stat, sys, tarfile, zipfile
from pathlib import Path, PurePosixPath

package, root = sys.argv[1], Path(sys.argv[2])

def unpack(name, directory, source):
    path = PurePosixPath(name)
    if path.is_absolute() or '..' in path.parts or '\\' in name or ':' in name:
        raise ValueError('安装包中的路径无效')
    target = root.joinpath(*path.parts)
    if directory:
        target.mkdir(parents=True, exist_ok=True)
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        with source, target.open('xb') as out:
            shutil.copyfileobj(source, out)

if zipfile.is_zipfile(package):
    with zipfile.ZipFile(package) as archive:
        for entry in archive.infolist():
            if stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError('安装包只接受普通文件与目录')
            unpack(entry.filename, entry.is_dir(), None if entry.is_dir() else archive.open(entry))
else:
    with tarfile.open(package, 'r:gz') as archive:
        for entry in archive:
            if not (entry.isdir() or entry.isfile()):
                raise ValueError('安装包只接受普通文件与目录')
            unpack(entry.name, entry.isdir(), None if entry.isdir() else archive.extractfile(entry))
PYTHON
mapfile -t entries < <(find "$TMP/x" -type f -path '*/policy/check.py')
[ "${#entries[@]}" -eq 1 ] || die "安装包必须包含一套护栏"
SRC=${entries[0]%/policy/check.py}
for path in hooks/git/pre-push hooks/git/commit-msg hooks/git/pre-commit hooks/refresh-private.py policy/policy.json policy/install-settings.py policy/doctor.py; do
  [ -f "$SRC/$path" ] || die "安装包缺少 $path"
done
for module in api_transport list_cache; do
  if grep -q "from $module import" "$SRC"/hooks/*-private.py && [ ! -f "$SRC/hooks/$module.py" ]; then
    die "安装包缺少名单模块 $module"
  fi
done
mkdir -p "$GUARD"
# 先在目标文件系统备齐两个目录和现有缓存，复制失败时旧钩子仍然可用。
lock="$GUARD/.install-lock"
mkdir -m 700 "$lock" || die "已有护栏安装任务，请检查安装锁"
trap 'rm -rf "$TMP"; rmdir "$lock"' EXIT
python3 - "$SRC" "$GUARD" <<'PYTHON'
import os, shutil, sys, tempfile
from pathlib import Path

source, dest = map(Path, sys.argv[1:])
with tempfile.TemporaryDirectory(dir=dest) as temp:
    stage = Path(temp)
    for name in ('hooks', 'policy'):
        shutil.copytree(source / name, stage / name)
    for pattern in ('policy/*', 'hooks/*.sh', 'hooks/*.py', 'hooks/git/*'):
        for file in stage.glob(pattern):
            if not file.is_file():
                continue
            content = file.read_bytes()
            for part in ('hooks', 'policy', 'private-seed.json', 'sanitize-map.json'):
                content = content.replace(('/root/.claude/' + part).encode(), os.fsencode(dest / part))
            content = content.replace(b'/root/.claude/settings.json', os.fsencode(Path.home() / '.claude/settings.json'))
            file.write_bytes(content)
            if file.suffix in ('.py', '.sh') or file.parent.name == 'git':
                file.chmod(file.stat().st_mode | 0o111)
    for name in ('private-repos.json', 'private-repos.json.resolve.json'):
        cache = dest / 'hooks' / name
        if cache.is_file():
            preserved = stage / 'hooks' / name
            shutil.copy2(cache, preserved)
            preserved.chmod(0o600)
    moved, installed = [], []
    try:
        for name in ('policy', 'hooks'):
            target = dest / name
            if target.exists():
                previous = stage / (name + '.previous')
                os.replace(target, previous)
                moved.append((previous, target))
            os.replace(stage / name, target)
            installed.append(name)
    except OSError:
        for name in reversed(installed):
            os.replace(dest / name, stage / name)
        for previous, target in reversed(moved):
            os.replace(previous, target)
        raise
if (source / 'README.md').is_file():
    shutil.copy2(source / 'README.md', dest / 'README.md')
PYTHON

# ---- 4. git 层 ----
git config --global core.hooksPath "$GUARD/hooks/git" || die "无法写 git 全局配置"
log "core.hooksPath -> $GUARD/hooks/git"

# ---- 5. Claude 层：仓库级(当前仓库 + GUARD_REPOS) + 用户级 ----
install_repo(){ # $1 = 仓库路径
  local top; top=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) || { log "跳过 $1(不是 git 仓库)"; return; }
  python3 "$GUARD/policy/install-settings.py" "$top/.claude/settings.json" --exclude-untracked || die "仓库级 settings 注入失败"
}
install_repo "$PWD"
IFS=':' read -r -a EXTRA <<< "${GUARD_REPOS:-}"; for r in "${EXTRA[@]:-}"; do [ -n "$r" ] && install_repo "$r"; done
python3 "$GUARD/policy/install-settings.py" || log "警告: 用户级 settings 注入失败(云端可忽略)"

# ---- 6. 私有仓并集(best-effort) ----
if python3 "$GUARD/hooks/refresh-private.py" >/dev/null 2>"$TMP/refresh.err"; then
  log "私有仓并集已刷新"
else
  log "私有仓并集暂未刷新。SessionStart 会重试，刷新成功前守卫按 ERROR 拦截写入和提交。"
fi

# ---- 7. 自检 ----
echo "$SETUP_VERSION $(date -u +%FT%TZ)" > "$GUARD/.setup-done"
if python3 "$GUARD/policy/doctor.py" > "$TMP/doctor.log"; then
  log "安装与自检完成($SETUP_VERSION) -> $GUARD"
else
  log "文件已安装，自检尚未通过。请运行 policy/doctor.py 核对运行条件。"
fi
