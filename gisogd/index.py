"""Documentation extraction and transactional SQLite FTS5 index."""
import hashlib
import json
import re
import sqlite3
from datetime import datetime, timezone
from urllib.parse import urljoin, urlsplit, urlunsplit
from lxml import html

ORIGIN = 'https://help.gemsdev.ru'
START = ORIGIN + '/user/'


def allowed_url(value, base=START):
    url = urlsplit(urljoin(base, value))
    if (url.scheme != 'https' or url.hostname != 'help.gemsdev.ru'
            or url.username or url.password or url.port not in (None, 443)
            or '\\' in value):
        raise ValueError('URL outside documentation allowlist')
    return urlunsplit(('https', 'help.gemsdev.ru', url.path or '/', url.query, ''))


def page_url(value, base=START):
    url = allowed_url(value, base)
    parts = urlsplit(url)
    if parts.query or not parts.path.startswith('/user/'):
        raise ValueError('Not a documentation page')
    if not (parts.path.endswith('.html') or parts.path == '/user/'):
        raise ValueError('Not HTML')
    if parts.path.endswith(('/search.html', '/genindex.html')):
        raise ValueError('Search/navigation page')
    return START if parts.path == '/user/index.html' else url


def extract(source, url):
    doc = html.fromstring(source)
    articles = doc.xpath('//article')
    if not articles:
        raise ValueError('Article missing; preserving previous index')
    article = articles[0]
    for node in article.xpath('.//script|.//style|.//nav|.//a[contains(@class,"headerlink")]'):
        node.drop_tree()
    title_nodes = article.xpath('.//h1')
    if not title_nodes:
        raise ValueError('Article title missing')
    clean = lambda text: ' '.join(text.split())
    title = clean(title_nodes[0].text_content())
    links = set()
    for href in doc.xpath('//a/@href'):
        try:
            links.add(page_url(href, url))
        except ValueError:
            pass
    chunks, blocks, pictures = [], [], []
    heading, anchor = title, ''

    def flush():
        if blocks or pictures:
            chunks.append({'heading': heading, 'anchor': anchor,
                           'text': '\n'.join(blocks), 'images': pictures.copy()})
        blocks.clear()
        pictures.clear()

    def walk(node):
        nonlocal heading, anchor
        tag = node.tag if isinstance(node.tag, str) else ''
        if re.fullmatch('h[1-6]', tag):
            flush()
            heading = clean(node.text_content())
            anchor = node.get('id') or node.getparent().get('id', '')
            return
        if tag == 'img':
            try:
                src = allowed_url(node.get('src', ''), url)
                pictures.append({'url': src, 'alt': node.get('alt', '')})
                blocks.append('[Изображение: ' + node.get('alt', '') + ']')
            except ValueError:
                pass
            return
        if tag == 'table':
            for row in node.xpath('.//tr'):
                blocks.append(' | '.join(clean(c.text_content()) for c in row.xpath('./th|./td')))
            return
        if node.text and node.text.strip():
            blocks.append(clean(node.text))
        for child in node:
            walk(child)
            if child.tail and child.tail.strip():
                blocks.append(clean(child.tail))
    walk(article)
    flush()
    if not chunks:
        raise ValueError('Empty article')
    return {'url': url, 'title': title, 'chunks': chunks, 'links': sorted(links)}


class Index:
    def __init__(self, path):
        self.db = sqlite3.connect(path)
        self.db.row_factory = sqlite3.Row
        self.db.executescript('''
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS pages(
          url TEXT PRIMARY KEY, title TEXT, digest TEXT, etag TEXT,
          modified TEXT, checked TEXT, links TEXT, missing INTEGER DEFAULT 0);
        CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING fts5(
          url UNINDEXED, anchor UNINDEXED, title, heading, body, images UNINDEXED,
          tokenize='unicode61');
        ''')

    def page(self, url):
        return self.db.execute('SELECT * FROM pages WHERE url=?', (url,)).fetchone()

    def touch(self, url):
        with self.db:
            self.db.execute('UPDATE pages SET checked=?,missing=0 WHERE url=?', (self.now(), url))

    @staticmethod
    def now():
        return datetime.now(timezone.utc).isoformat()

    def save(self, data, headers):
        url = data['url']
        digest = hashlib.sha256(json.dumps(data, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
        old = self.page(url)
        changed = not old or old['digest'] != digest
        with self.db:
            if changed:
                self.db.execute('DELETE FROM chunks WHERE url=?', (url,))
                self.db.executemany('INSERT INTO chunks VALUES (?,?,?,?,?,?)', [
                    (url,c['anchor'],data['title'],c['heading'],c['text'],json.dumps(c['images'],ensure_ascii=False))
                    for c in data['chunks']])
            self.db.execute('INSERT OR REPLACE INTO pages VALUES (?,?,?,?,?,?,?,0)',
                (url,data['title'],digest,headers.get('etag'),headers.get('last-modified'),
                 self.now(),json.dumps(data['links'])))
        return changed

    def missing(self, url):
        # Require two separate crawl runs with 404/410 before deleting content.
        with self.db:
            self.db.execute('UPDATE pages SET missing=missing+1 WHERE url=?', (url,))
            old = self.page(url)
            if old and old['missing'] >= 2:
                self.db.execute('DELETE FROM chunks WHERE url=?', (url,))
                self.db.execute('DELETE FROM pages WHERE url=?', (url,))

    def search(self, query, limit=8):
        words = re.findall(r'[^\W_]+', query.lower(), re.UNICODE)[:24]
        if not words:
            return []
        # Prefix match handles some word endings; Russian morphology is not yet implemented.
        match = ' OR '.join('"' + word + '"*' for word in words)
        rows = self.db.execute('''SELECT url,anchor,title,heading,body,images,
            bm25(chunks,0,0,4,3,1,0) AS score FROM chunks WHERE chunks MATCH ?
            ORDER BY score LIMIT ?''', (match, max(1,min(limit,30))))
        return [dict(row) | {'images':json.loads(row['images'])} for row in rows]
