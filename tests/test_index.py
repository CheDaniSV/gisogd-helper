import httpx
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from gisogd.index import Index, START, allowed_url, extract, page_url
from gisogd.crawl import crawl, crawl_lock, Fetcher

HTML = '''<html><head><meta charset="utf-8"></head><body><nav>МЕНЮ</nav>
<a href="test.html">Next</a><a href="https://evil.test/">External</a>
<article><section id="top"><h1>Импорт данных</h1><p>Общие сведения</p>
<section id="csv"><h2>Загрузка CSV<a class="headerlink">#</a></h2>
<p>Нажмите <img src="_images/save.png" alt="Сохранить"> для сохранения.</p>
<table><tr><th>Поле</th><th>Значение</th></tr><tr><td>SRID</td><td>3857</td></tr></table>
<details><summary>Ошибка</summary><p>Проверьте кодировку файла.</p></details>
<img src="https://evil.test/a.png"></section></section></article></body></html>'''

class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name)/'test.db'
        self.index = Index(self.path)
    def tearDown(self):
        self.index.db.close()
        self.tmp.cleanup()
    def test_extract(self):
        d = extract(HTML.encode(),START)
        self.assertEqual(d['title'],'Импорт данных')
        c = d['chunks'][1]
        self.assertEqual(c['anchor'],'csv')
        self.assertIn('SRID | 3857',c['text'])
        self.assertIn('Проверьте кодировку',c['text'])
        self.assertNotIn('МЕНЮ',str(d['chunks']))
        self.assertEqual(len(c['images']),1)
        self.assertEqual(d['links'],[START+'test.html'])
    def test_search_update_delete(self):
        d = extract(HTML,START)
        self.assertTrue(self.index.save(d,{'etag':'v1'}))
        self.assertFalse(self.index.save(d,{'etag':'v1'}))
        self.assertTrue(self.index.search('кодировку'))
        self.index.missing(START)
        self.assertTrue(self.index.search('кодировку'))
        self.index.touch(START)
        self.assertEqual(self.index.page(START)['missing'],0)
        d = extract(HTML.replace('кодировку','разделитель'),START)
        self.index.save(d,{})
        self.assertFalse(self.index.search('кодировку'))
        self.assertTrue(self.index.search('разделитель'))
        self.index.missing(START); self.index.missing(START)
        self.assertFalse(self.index.search('разделитель'))
    def test_urls(self):
        for url in ['http://help.gemsdev.ru/user/','https://evil.test/',
                    'https://help.gemsdev.ru.evil.test/','https://x@help.gemsdev.ru/',
                    'https://help.gemsdev.ru:444/','//127.0.0.1/x']:
            with self.assertRaises(ValueError): allowed_url(url)
        self.assertEqual(page_url('index.html#abc'),START)
        with self.assertRaises(ValueError): page_url('/user/search.html?q=x')
    def test_missing_article_preserves(self):
        self.index.save(extract(HTML,START),{})
        with self.assertRaises(ValueError): extract('<html>maintenance</html>',START)
        self.assertTrue(self.index.search('CSV'))
    def test_query_syntax_is_data(self):
        self.index.save(extract(HTML,START),{})
        self.assertEqual(self.index.search('" OR * :'),[])
        self.assertEqual(self.index.search(''),[])
    def test_lock(self):
        with crawl_lock(self.path):
            with self.assertRaises(RuntimeError):
                with crawl_lock(self.path): pass
        with crawl_lock(self.path): pass
    def test_conditional_and_error(self):
        self.index.save(extract(HTML,START),{'etag':'v1'})
        calls=[]
        def fake_get(_,url,headers=None,robots=None):
            calls.append((url,headers))
            if url.endswith('robots.txt'): return 404,{},b''
            if url == START: return 304,{},b''
            raise TimeoutError('timeout')
        with patch.object(Fetcher,'get',fake_get):
            result=crawl(self.path)
        self.assertEqual(result['unchanged'],1)
        self.assertEqual(calls[1][1],{'If-None-Match':'v1'})
        self.assertEqual(len(result['errors']),1)
        self.assertTrue(self.index.search('кодировку'))
    def test_external_redirect_is_blocked(self):
        fetch = Fetcher()
        requests = []
        def handler(request):
            requests.append(str(request.url))
            return httpx.Response(302, headers={'location':'https://evil.test/'})
        fetch.client.close()
        fetch.client = httpx.Client(transport=httpx.MockTransport(handler))
        try:
            with patch('socket.getaddrinfo', return_value=[(2,1,6,'',('8.8.8.8',443))]):
                with self.assertRaises(ValueError): fetch.get(START)
            self.assertEqual(len(requests),1)
        finally: fetch.close()

    def test_robots_failure_aborts(self):
        with patch.object(Fetcher,'get',return_value=(403,{},b'')):
            with self.assertRaises(RuntimeError): crawl(self.path)

if __name__ == '__main__': unittest.main()
