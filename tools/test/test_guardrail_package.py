import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
import urllib.request
import zipfile
from unittest.mock import patch


GUARD = Path(__file__).resolve().parents[2] / 'guardrails'


class GuardPackageTests(unittest.TestCase):
    def test_settings_merge_preserves_broken_input_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'settings.json'
            command = [sys.executable, GUARD / 'policy/install-settings.py', path]
            path.write_bytes(b'{"incomplete"')
            self.assertNotEqual(subprocess.run(command, capture_output=True).returncode, 0)
            self.assertEqual(path.read_bytes(), b'{"incomplete"')
            path.write_text('{"unrelated":true}', encoding='utf-8')
            subprocess.run(command, capture_output=True, check=True)
            first = path.read_bytes()
            self.assertTrue(json.loads(first)['unrelated'])
            subprocess.run(command, capture_output=True, check=True)
            self.assertEqual(path.read_bytes(), first)

    def test_list_cache_accepts_a_complete_large_list_and_discards_partial_results(self):
        spec = importlib.util.spec_from_file_location('list_cache', GUARD / 'hooks/list_cache.py')
        cache = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cache)
        rows = list(range(1001))
        self.assertEqual(cache.collect_pages(lambda p: ('resolved', rows[(p-1)*100:p*100])), ('resolved', rows))
        self.assertEqual(cache.collect_pages(lambda p: ('resolved', rows[:100]) if p == 1 else ('skipped', None)), ('error', []))
        self.assertEqual(cache.collect_pages(lambda _: ('resolved', rows[:100])), ('error', []))

    def test_repo_scan_checks_non_ascii_paths_and_reports_incomplete_work(self):
        with tempfile.TemporaryDirectory() as workspace:
            root = Path(workspace)
            policy, hooks, repo = root / 'policy', root / 'hooks', root / 'repo'
            for directory in (policy, hooks, repo):
                directory.mkdir()
            scan = hooks / 'scan-repo.py'
            shutil.copyfile(GUARD / 'hooks/scan-repo.py', scan)
            cache = root / 'names.json'
            cache.write_text(json.dumps({'expires_at': time.time() + 600, 'private': ['catalog']}), encoding='utf-8')
            (policy / 'policy.json').write_text(json.dumps({'forbidden_patterns': ['fixture-marker'],
                'secret_regexes': ['fixture-value'], 'private_cache': str(cache)}), encoding='utf-8')
            resolver = policy / 'check.py'
            resolver.write_text("PASS, VIOLATION, ERROR = 'pass', 'violation', 'error'\n"
                                "def cache_private(cache): return set(cache['private'])\n"
                                "def resolve_unknown(*args): return PASS, []\n", encoding='utf-8')

            def audit(target, *args):
                return subprocess.run([sys.executable, '-B', scan, target, *args], capture_output=True,
                                      encoding='utf-8', timeout=10)

            self.assertEqual(audit(repo).returncode, 2)
            env = {**os.environ, 'GIT_AUTHOR_NAME': 'Fixture', 'GIT_AUTHOR_EMAIL': 'test@example.org',
                   'GIT_COMMITTER_NAME': 'Fixture', 'GIT_COMMITTER_EMAIL': 'test@example.org'}

            def git(*args, data=None):
                return subprocess.run(['git', *args], cwd=repo, env=env, input=data,
                                      capture_output=True, check=True).stdout.strip()

            git('init', '-q')
            git('remote', 'add', 'origin', 'https://example.invalid/test/catalog.git')
            blob = git('hash-object', '-w', '--stdin', data=b'fixture-marker\nfixture-value\n')
            tree = git('mktree', '-z', data=b'100644 blob ' + blob + '\t目录-catalog.txt\0'.encode())
            commit = git('commit-tree', tree, '-m', 'Fixture')
            git('update-ref', 'HEAD', commit)
            for mode in ('--scan-current', '--scan-history'):
                result = audit(repo, mode)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn('fixture-marker', result.stdout)
                self.assertIn('目录-catalog.txt', result.stdout)
                self.assertNotIn('fixture-value', result.stdout)
            resolver.write_text('raise RuntimeError()\n', encoding='utf-8')
            self.assertEqual(audit(repo).returncode, 2)

    def test_api_transport_uses_only_the_requested_https_endpoint(self):
        spec = importlib.util.spec_from_file_location('api_transport', GUARD / 'hooks/api_transport.py')
        transport = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(transport)
        with patch.object(transport._opener, 'open') as send:
            request = urllib.request.Request('https://example.org/metadata')
            transport.open_api(request, timeout=3)
            send.assert_called_once_with(request, timeout=3)
            with self.assertRaises(ValueError):
                transport.open_api(urllib.request.Request('http://example.org/metadata'), timeout=3)
        handler, = [h for h in transport._opener.handlers if isinstance(h, urllib.request.HTTPRedirectHandler)]
        self.assertIsNone(handler.redirect_request(request, None, 302, '', {}, 'https://example.org/other'))

    @unittest.skipUnless(os.name == 'posix', 'POSIX 文件权限')
    def test_generated_helper_source_is_private_on_replacement(self):
        with tempfile.TemporaryDirectory() as workspace:
            root = Path(workspace)
            src, out = root / 'input.cpp', root / 'out.cpp'
            src.write_text('{"GH_TOKEN_1", "fixture"},', encoding='utf-8')
            out.write_text('old', encoding='utf-8')
            out.chmod(0o644)
            subprocess.run([sys.executable, GUARD / 'policy/build-secure-token.py', src, out],
                           check=True, capture_output=True, timeout=10)
            self.assertEqual(stat.S_IMODE(out.stat().st_mode), 0o600)
            self.assertIn('int main', out.read_text(encoding='utf-8'))

    @unittest.skipUnless(os.name == 'posix' and shutil.which('bash') and shutil.which('curl'), 'POSIX 安装器')
    def test_verified_zip_and_tgz_install_and_keep_existing_cache(self):
        with tempfile.TemporaryDirectory() as workspace:
            root = Path(workspace)
            source, dest, commands = root / 'source', root / 'install', root / 'commands'
            commands.mkdir()
            # 外部安装步骤由夹具接收，测试不接触 Git 配置、用户设置或平台 API。
            for command in ('git', 'ssh-keygen'):
                stub = commands / command
                stub.write_text('#!/bin/sh\nexit 0\n', encoding='utf-8')
                stub.chmod(0o700)
            for name in ('hooks/git/commit-msg', 'hooks/git/pre-commit', 'hooks/git/pre-push',
                         'hooks/refresh-private.py', 'policy/policy.json', 'policy/install-settings.py',
                         'policy/check.py', 'policy/doctor.py'):
                file = source / name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text('{}' if file.suffix == '.json' else '# fixture\n', encoding='utf-8')
            env = {**os.environ, 'GUARD_DIR': str(dest), 'GUARD_REPOS': '',
                   'PATH': str(commands) + os.pathsep + os.environ['PATH']}

            def install(url, digest):
                return subprocess.run(['bash', GUARD / 'policy/bootstrap.sh'], cwd=root,
                                      env={**env, 'HOOK_PACKAGE_URL': url, 'HOOK_PACKAGE_SHA256': digest},
                                      capture_output=True, timeout=10)

            # 缺摘要在网络请求前返回。
            self.assertNotEqual(install('https://example.invalid/package.zip', '').returncode, 0)
            for ext in ('zip', 'tgz'):
                package = root / ('package.' + ext)
                if ext == 'zip':
                    with zipfile.ZipFile(package, 'w') as archive:
                        for file in source.rglob('*'):
                            archive.write(file, file.relative_to(source))
                else:
                    with tarfile.open(package, 'w:gz') as archive:
                        archive.add(source, arcname='wrapped')
                digest = hashlib.sha256(package.read_bytes()).hexdigest()
                result = install(package.as_uri(), digest)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertTrue(os.access(dest / 'hooks/git/pre-push', os.X_OK))
                cache = dest / 'hooks/private-repos.json'
                if ext == 'zip':
                    cache.write_text('cached', encoding='utf-8')
                self.assertNotEqual(install(package.as_uri(), '0' * 64).returncode, 0)
                self.assertEqual(cache.read_text(encoding='utf-8'), 'cached')
