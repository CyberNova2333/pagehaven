"""平台名单的完整分页与缓存发布。"""
import hashlib
import json
import os
import tempfile


def collect_pages(read_page):
    items, seen = [], set()
    page = 1
    while True:
        status, rows = read_page(page)
        if status != 'resolved':
            return (status if page == 1 else 'error'), []
        if not isinstance(rows, list):
            return 'error', []
        items.extend(rows)
        if len(rows) < 100:
            return 'resolved', items
        digest = hashlib.sha256(json.dumps(rows, sort_keys=True).encode()).digest()
        if digest in seen:
            return 'error', []
        seen.add(digest)
        page += 1


def write_private_json(path, value):
    fd, staged = tempfile.mkstemp(dir=os.path.dirname(os.path.abspath(path)))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(value, stream, ensure_ascii=False)
        os.replace(staged, path)
    finally:
        if os.path.exists(staged):
            os.unlink(staged)
