import tempfile
import threading
import unittest
from pathlib import Path
from fastapi.testclient import TestClient
from gisogd.api import IndexJobs, create_app


class APITests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'docs.db'
        self.auth = {'Authorization': 'Bearer test-secret'}

    def tearDown(self):
        self.tmp.cleanup()

    def test_api_progress_auth_and_duplicate(self):
        entered, release = threading.Event(), threading.Event()
        def runner(path, **kw):
            kw['progress']({'checked': 1, 'updated': 1})
            entered.set()
            release.wait(5)
            return {'checked': 1, 'errors': [], 'partial': True}
        app = create_app(self.path, 'test-secret', schedule=False, runner=runner)
        with TestClient(app) as client:
            try:
                self.assertEqual(client.get('/api/health').status_code, 200)
                self.assertEqual(client.get('/api/search', params={'q':'CSV'}).json()['results'], [])
                self.assertEqual(client.post('/api/index/run', json={}).status_code, 401)
                self.assertEqual(client.post('/api/index/run', json={'max_pages':0}, headers=self.auth).status_code, 422)
                self.assertEqual(client.post('/api/index/run', json={'max_pages':5}, headers=self.auth).status_code, 202)
                self.assertTrue(entered.wait(3))
                state = client.get('/api/index/status', headers=self.auth).json()
                self.assertEqual(state['state'], 'running')
                self.assertEqual(state['progress']['checked'], 1)
                self.assertEqual(client.post('/api/index/run', json={}, headers=self.auth).status_code, 409)
            finally:
                release.set()
                if app.state.jobs.thread: app.state.jobs.thread.join(3)
            self.assertEqual(app.state.jobs.snapshot()['state'], 'partial')
            self.assertIsNone(app.state.jobs.snapshot()['last_success_at'])

    def test_fatal_error_persisted_and_success_retained(self):
        def good(path, **kw): return {'partial':False, 'errors':[]}
        jobs = IndexJobs(self.path, good)
        jobs.start(); jobs.thread.join(3)
        previous = jobs.snapshot()['last_success_at']
        self.assertIsNotNone(previous)
        def bad(path, **kw): raise RuntimeError('robots unavailable')
        jobs.runner = bad
        jobs.start(); jobs.thread.join(3)
        restored = IndexJobs(self.path).snapshot()
        self.assertEqual(restored['state'], 'failed')
        self.assertEqual(restored['last_success_at'], previous)
        self.assertIn('robots', restored['error'])

    def test_schedule_does_not_run_on_startup(self):
        def forbidden(*args, **kwargs): raise AssertionError('Unexpected crawl')
        app = create_app(self.path, 'test-secret', schedule=True, runner=forbidden)
        with TestClient(app) as client:
            status = client.get('/api/index/status', headers=self.auth).json()
            self.assertEqual(status['state'], 'idle')
            self.assertTrue(status['schedule']['enabled'])
            self.assertIsNotNone(status['schedule']['next_run_at'])
            job = app.state.scheduler.get_job('daily-index')
            self.assertEqual(job.trigger.timezone.key if hasattr(job.trigger.timezone,'key') else str(job.trigger.timezone), 'UTC')

    def test_disabled_admin(self):
        with TestClient(create_app(self.path, '', schedule=False)) as client:
            self.assertEqual(client.post('/api/index/run', json={}).status_code, 503)


if __name__ == '__main__': unittest.main()
