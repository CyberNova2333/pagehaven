#!/usr/bin/env python3
# scan-repo.py <repo-path> [--scan-current] [--scan-history]
#   默认/--scan-current: HEAD 当前树文本文件 + 全历史提交消息。
#   --scan-history: 每个历史提交的所有树文本文件(重量级,仅在确需查"历史上曾出现违规"时显式用)。
# rev4 修复:
#   * 无 origin 远端时 selfname='' 曾使 `'' not in h` 永远为假 => 任何命中都被丢掉 => 永远报"干净"(fail open)。
#   * 私有仓名改为读 private-repos.json 动态缓存(与 check.py 同源)，缓存不可用 => 退出 2 并明说。
#   * 不再按扩展名白名单挑文件(漏 .gitmodules/Dockerfile/无扩展名文件)，改为二进制嗅探(前 8KB 含 NUL 即跳过)。
#   * 命中里的凭据脱敏，不把 token 打进终端/会话。
import sys, os, re, json, subprocess, time
from urllib.parse import urlsplit
# 中文 Windows / GBK 区域设置下 Python 默认按本地编码读写标准流：统一走 UTF-8，
# 否则读到的中文会乱码或抛错（抛错多半落进 fail-open 分支），输出 ✘ 等字符也会崩。
for _s in (sys.stdin, sys.stdout, sys.stderr):
    if hasattr(_s, 'reconfigure'):
        _s.reconfigure(encoding='utf-8', errors='replace')
P_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'policy', 'policy.json')
P = json.load(open(P_PATH, encoding='utf-8'))
RX = re.compile('|'.join(P['forbidden_patterns']), re.I)
SECRETS = [re.compile(x) for x in P['secret_regexes']]
CRED = re.compile(r'(?i)^(ghp|gho|ghs|ghu|ghr)_|^github_pat_')

repo = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith('--') else '.'
mode = 'history' if '--scan-history' in sys.argv[1:] else 'current'


def git(*args, timeout=300, binary=False, optional=False):
    try:
        r = subprocess.run(['git', '-C', repo, *args], capture_output=True, timeout=timeout)
        if r.returncode:
            if optional:
                return ''
            raise ValueError
        return r.stdout if binary else r.stdout.decode('utf-8', 'replace')
    except (OSError, ValueError, subprocess.TimeoutExpired):
        print('# Git 无法完成 ' + args[0] + '，审计中止', file=sys.stderr)
        sys.exit(2)


def mask(s):
    if CRED.search(s) or any(r.search(s) for r in SECRETS):
        return '(凭据已脱敏)'
    return s


# 私有仓名: 与 check.py 同源
try:
    cache = json.load(open(P['private_cache'], encoding='utf-8'))
    exp = cache.get('expires_at', 0)
    if cache.get('status') == 'error' or not isinstance(exp, (int, float)):
        raise ValueError('cache status')
    PRIV = sorted({str(n).casefold() for n in cache.get('private', [])}, key=len, reverse=True)
    _pats = [str(x) for x in cache.get('patterns', [])]
    RX4 = re.compile('|'.join(_pats), re.I) if _pats else None
    if time.time() > exp:
        raise ValueError('cache expired')
except Exception as e:
    print('# 私有仓缓存不可用(%s): 无法做 R1 审计，退出' % type(e).__name__, file=sys.stderr); sys.exit(2)


def scanbytes(s, tag):
    hits = [tag + ': ' + mask(m.group(0)) for m in RX.finditer(s)]
    hits += [tag + ' SECRET: ' + mask(m.group(0)) for r in SECRETS for m in r.finditer(s)]
    low = s.casefold()
    hits += [tag + ' 私有仓名: ' + p for p in PRIV if p not in own_names and p in low]
    if RX4:
        hits += [tag + ' 业务标识: ' + m.group(0) for m in RX4.finditer(s)]
    return hits


def is_text(b):
    return b'\0' not in b[:8192]


url = git('remote', 'get-url', 'origin', optional=True).strip()
remote_path = urlsplit(url).path if '://' in url else url.split(':', 1)[-1]
parts = remote_path.rstrip('/').removesuffix('.git').casefold().split('/')
own_names = {parts[-1], '/'.join(parts[-2:])} - {''}

hits = []
msgs = git('log', '--all', '--format=%B')
corpus = [msgs]
hits.extend(scanbytes(msgs, 'MSG'))
commits = git('rev-list', '--all').splitlines() if mode == 'history' else ['HEAD']
for commit in commits:
    tree = git('ls-tree', '-rz', commit, binary=True)
    for record in tree.split(b'\0'):
        if not record:
            continue
        header, raw_path = record.split(b'\t', 1)
        _, kind, oid = header.split()
        name = os.fsdecode(raw_path)
        label = name
        for pattern in SECRETS:
            label = pattern.sub('(凭据已脱敏)', label)
        tag = 'FILE(%r@%s)' % (label, commit[:9])
        corpus.append(name)
        hits.extend(scanbytes(name, tag))
        if kind != b'blob':
            continue
        body = git('cat-file', 'blob', oid.decode('ascii'), binary=True)
        if is_text(body):
            text = body.decode('utf-8', 'replace')
            corpus.append(text)
            hits.extend(scanbytes(text, tag))
# R1 补充: 缓存里没有的 xxx-xxx 裸名 / 已知 owner 下的 owner/repo，交给引擎 --net 即时查(预算超出则整体刷新一次)
incomplete = False
try:
    import importlib.util
    spec = importlib.util.spec_from_file_location('guardcheck', os.path.join(os.path.dirname(os.path.abspath(P_PATH)), 'check.py'))
    gc = importlib.util.module_from_spec(spec); spec.loader.exec_module(gc); gc.NET = True
    alltext = '\n'.join(corpus)
    st, note = gc.resolve_unknown(alltext, cache, gc.cache_private(cache) | own_names)
    if st == gc.VIOLATION:
        hits += ['RESOLVE ' + n for n in note]
    elif st != gc.PASS:
        incomplete = True
        print('# 即时查询未完成: ' + ' '.join(note), file=sys.stderr)
except Exception as e:
    incomplete = True
    print('# 即时查询失败(%s)，只报告静态/缓存命中' % type(e).__name__, file=sys.stderr)
seen = sorted(set(hits))
if seen:
    sys.stdout.write('\n'.join(seen[:60]) + '\n'); print('# 命中数:', len(seen), file=sys.stderr); sys.exit(2 if incomplete else 1)
if incomplete:
    sys.exit(2)
print('# 干净：%s 模式无命中' % mode, file=sys.stderr)
