"""Single-threaded, conditional crawler restricted to the documentation origin."""
import ipaddress
import json
import os
import socket
import time
from collections import deque
from contextlib import contextmanager
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.robotparser import RobotFileParser
import httpx
from .index import START, ORIGIN, Index, allowed_url, extract, page_url

AGENT = 'GISOGDHelper/0.1'
MAX_BYTES = 8 * 1024 * 1024


@contextmanager
def crawl_lock(path):
    # OS file lock is released automatically if the process crashes.
    lock = open(str(path) + '.lock', 'a+b')
    try:
        if os.name == 'nt':
            import msvcrt
            if os.fstat(lock.fileno()).st_size == 0:
                lock.write(b'0'); lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        lock.close()
        raise RuntimeError('Index update already running')
    try:
        yield
    finally:
        lock.close()


class Fetcher:
    def __init__(self, delay=2):
        self.delay = max(1, delay)
        self.last = 0
        self.client = httpx.Client(timeout=25, follow_redirects=False, trust_env=False,
                                   headers={'User-Agent': AGENT})

    def close(self):
        self.client.close()

    def get(self, url, headers=None, robots=None):
        for redirect in range(6):
            url = allowed_url(url)
            if robots and not robots.can_fetch(AGENT, url):
                raise ValueError('robots.txt disallows URL')
            # Deployment must also enforce public egress at the network layer to
            # eliminate the DNS resolution/connect race (DNS rebinding).
            addresses = socket.getaddrinfo('help.gemsdev.ru', 443, type=socket.SOCK_STREAM)
            if not addresses or any(not ipaddress.ip_address(a[4][0]).is_global for a in addresses):
                raise ValueError('Non-public destination')
            for attempt in range(3):
                time.sleep(max(0, self.delay - (time.monotonic() - self.last)))
                self.last = time.monotonic()
                with self.client.stream('GET', url, headers=headers or {}) as r:
                    if r.status_code in (429, 503):
                        if attempt == 2:
                            r.raise_for_status()
                        retry = r.headers.get('retry-after', '')
                        try:
                            seconds = float(retry)
                        except ValueError:
                            try:
                                seconds = (parsedate_to_datetime(retry) - datetime.now(timezone.utc)).total_seconds()
                            except (ValueError,TypeError):
                                seconds = 5 * 2**attempt
                        if seconds > 300:
                            raise RuntimeError('Long Retry-After; retry crawl later')
                        time.sleep(max(0,seconds))
                        continue
                    if r.status_code in (301,302,303,307,308):
                        url = allowed_url(r.headers['location'], url)
                        headers = {}  # validators belong to the original resource
                        break
                    content = bytearray()
                    for block in r.iter_bytes():
                        content.extend(block)
                        if len(content) > MAX_BYTES:
                            raise ValueError('Response too large')
                    return r.status_code, dict(r.headers), bytes(content)
            else:
                raise RuntimeError('Retry limit reached')
        raise RuntimeError('Redirect limit reached')


def crawl(path, max_pages=None, delay=2, progress=None, stop=None):
    with crawl_lock(path):
        index, fetch = Index(path), Fetcher(delay)
        stats = dict(checked=0, updated=0, unchanged=0, missing=0, errors=[])
        try:
            code, headers, body = fetch.get(ORIGIN + '/robots.txt')
            robots = RobotFileParser()
            if code == 200:
                robots.parse(body.decode('utf-8',errors='replace').splitlines())
            elif code in (404,410):
                robots.parse([])
            else:
                raise RuntimeError(f'Cannot verify robots.txt: HTTP {code}')
            fetch.delay = max(fetch.delay, robots.crawl_delay(AGENT) or 0)
            rate = robots.request_rate(AGENT)
            if rate:
                fetch.delay = max(fetch.delay, rate.seconds / rate.requests)
            queue = deque([START] + [r[0] for r in index.db.execute('SELECT url FROM pages')])
            seen = set()
            while queue and (max_pages is None or stats['checked'] < max_pages):
                if stop is not None and stop.is_set():
                    stats['cancelled'] = True
                    break
                url = queue.popleft()
                if url in seen:
                    continue
                seen.add(url)
                stats['checked'] += 1
                old = index.page(url)
                validators = {}
                if old and old['etag']: validators['If-None-Match'] = old['etag']
                if old and old['modified']: validators['If-Modified-Since'] = old['modified']
                try:
                    code, headers, body = fetch.get(url, validators, robots)
                    if code == 304 and old:
                        index.touch(url)
                        queue.extend(json.loads(old['links']))
                        stats['unchanged'] += 1
                    elif code in (404,410):
                        index.missing(url)
                        stats['missing'] += 1
                    elif code == 200 and 'text/html' in headers.get('content-type',''):
                        data = extract(body, url)
                        changed = index.save(data, headers)
                        stats['updated' if changed else 'unchanged'] += 1
                        queue.extend(data['links'])
                    else:
                        raise RuntimeError(f'Unexpected HTTP {code} or content type')
                except Exception as exc:
                    stats['errors'].append({'url':url,'error':str(exc)})
                print(json.dumps({'url':url,'checked':stats['checked']},ensure_ascii=False),flush=True)
                if progress:
                    progress(dict(stats, current_url=url))
            stats['partial'] = any(url not in seen for url in queue)
            stats['finished_at'] = index.now()
            Path(str(path)+'.status.json').write_text(json.dumps(stats,ensure_ascii=False,indent=2),encoding='utf-8')
            return stats
        finally:
            fetch.close()
            index.db.close()
