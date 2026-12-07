import json
import tempfile
import unittest
from pathlib import Path
from fastapi.testclient import TestClient

from gisogd.api import create_app
from gisogd.crawl import crawl_lock
from gisogd.index import Index
from gisogd.index_status import index_overview


class IndexStatusTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'docs.db'
        index = Index(self.path)
        index.db.close()

    def tearDown(self):
        self.tmp.cleanup()

    def test_empty_and_cli_running_are_visible_without_admin(self):
        self.assertEqual(index_overview(self.path, {'state':'idle'})['state'], 'empty')
        with crawl_lock(self.path):
            status = index_overview(self.path, {'state':'idle'})
            self.assertEqual(status['state'], 'running')
            self.assertEqual(status['pages'], 0)
        with TestClient(create_app(self.path, 'private-admin', schedule=False)) as client:
            self.assertEqual(client.get('/api/health').json()['index']['state'], 'empty')
            self.assertEqual(client.get('/api/index/status').status_code, 401)

    def test_api_progress_and_private_details_are_not_exposed(self):
        state = {'state':'running', 'progress':{'checked':42,'current_url':'private-url'},
                 'error':'private-path', 'last_success_at':'2026-12-01T10:00:00+00:00'}
        public = index_overview(self.path, state)
        self.assertEqual(public['checked'], 42)
        self.assertEqual(public['last_success_at'], state['last_success_at'])
        self.assertNotIn('private', json.dumps(public))

    def test_cli_completion_partial_and_previous_full_success(self):
        result_path = Path(str(self.path)+'.status.json')
        finished = '2026-12-02T10:00:00+00:00'
        result_path.write_text(json.dumps({'finished_at':finished,'partial':False,'errors':[]}),encoding='utf-8')
        public = index_overview(self.path, {'state':'idle'})
        self.assertEqual(public['state'], 'completed')
        self.assertEqual(public['last_success_at'], finished)
        result_path.write_text(json.dumps({'finished_at':'2026-12-03T10:00:00+00:00','partial':True,'errors':[]}),encoding='utf-8')
        public = index_overview(self.path, {'state':'idle','last_success_at':finished})
        self.assertEqual(public['state'], 'partial')
        self.assertEqual(public['last_success_at'], finished)

    def test_torn_legacy_status_does_not_break_public_health(self):
        Path(str(self.path)+'.status.json').write_text('{',encoding='utf-8')
        self.assertEqual(index_overview(self.path, {'state':'idle'})['state'], 'empty')
