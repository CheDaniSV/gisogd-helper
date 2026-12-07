"""Local API; run one Uvicorn worker. No crawl is triggered at startup."""
import copy
import json
import os
import secrets
import threading
import queue
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from pydantic import BaseModel, Field
from dotenv import load_dotenv
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse

from .crawl import crawl, crawl_lock
from .index import Index
from .index_status import index_overview
from .chat import ChatBodyLimit, ChatError, ChatRequest, ModelSettings, Qwen, answer_question, documentation_fallback, prepare_image

load_dotenv(Path(__file__).resolve().parent.parent / '.env', override=False, encoding='utf-8-sig')


def now():
    return datetime.now(timezone.utc).isoformat()


class IndexJobs:
    def __init__(self, path, runner=crawl):
        self.path = Path(path).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.status_path = Path(str(self.path) + '.jobs.json')
        self.runner = runner
        self.lock = threading.RLock()
        self.stop = threading.Event()
        self.thread = None
        self.state = {'state': 'idle', 'last_success_at': None, 'progress': None}
        if self.status_path.exists():
            self.state.update(json.loads(self.status_path.read_text(encoding='utf-8')))
            if self.state['state'] == 'running':
                self.state.update(state='interrupted', error='Previous server stopped during indexing')
                self.persist()

    def persist(self):
        tmp = self.status_path.with_suffix('.tmp')
        tmp.write_text(json.dumps(self.state, ensure_ascii=False, indent=2), encoding='utf-8')
        os.replace(tmp, self.status_path)

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.state)

    def progress(self, value):
        with self.lock:
            self.state['progress'] = copy.deepcopy(value)
            self.persist()

    def start(self, max_pages=None, source='manual'):
        with self.lock:
            if self.stop.is_set() or (self.thread and self.thread.is_alive()):
                return False
            self.state.update(state='running', source=source, started_at=now(),
                              finished_at=None, error=None, progress=None, result=None)
            self.persist()
            self.thread = threading.Thread(target=self.run, args=(max_pages,), daemon=False)
            self.thread.start()
            return True

    def run(self, max_pages):
        try:
            result = self.runner(self.path, max_pages=max_pages, progress=self.progress, stop=self.stop)
            with self.lock:
                state = ('cancelled' if result.get('cancelled') else
                         'completed_with_errors' if result.get('errors') else
                         'partial' if result.get('partial') else 'completed')
                self.state.update(state=state, result=result, finished_at=now())
                if state == 'completed':
                    self.state['last_success_at'] = self.state['finished_at']
                self.persist()
        except Exception as exc:
            with self.lock:
                self.state.update(state='failed', error=str(exc), finished_at=now())
                self.persist()

    def close(self):
        self.stop.set()
        if self.thread:
            self.thread.join()  # crawler exits after the current request/retries


class IndexRequest(BaseModel):
    max_pages: int | None = Field(default=None, ge=1, le=10000)


def create_app(db_path=None, admin_token=None, schedule=True, runner=crawl, model_settings=None, model_transport=None):
    path = Path(db_path or os.getenv('GISOGD_DB', 'documentation.db')).resolve()
    token = admin_token if admin_token is not None else os.getenv('INDEX_ADMIN_TOKEN', '')
    hour = int(os.getenv('INDEX_HOUR_UTC', '16'))
    if not 0 <= hour <= 23:
        raise ValueError('INDEX_HOUR_UTC must be 0..23')
    schedule = schedule and os.getenv('INDEX_SCHEDULE_ENABLED', 'true').lower() == 'true'

    @asynccontextmanager
    async def lifespan(app):
        path.parent.mkdir(parents=True, exist_ok=True)
        # A separate lock prevents multiple API processes from owning the scheduler.
        with crawl_lock(str(path) + '.server'):
            jobs = IndexJobs(path, runner)
            app.state.jobs = jobs
            index = Index(path)
            index.db.close()
            scheduler = BackgroundScheduler(timezone='UTC')
            app.state.scheduler = scheduler
            if schedule:
                scheduler.add_job(lambda: jobs.start(source='scheduled'), 'cron', hour=hour,
                                  minute=0, id='daily-index', max_instances=1, coalesce=True)
                scheduler.start()
            try:
                yield
            finally:
                if scheduler.running:
                    scheduler.shutdown(wait=True)
                jobs.close()

    app = FastAPI(title='GISOGD Helper API', version='0.3.0', lifespan=lifespan)
    app.add_middleware(ChatBodyLimit)
    settings = model_settings or ModelSettings.from_env()
    model = Qwen(settings, model_transport)
    chat_slots = threading.BoundedSemaphore(4)
    model_state = {'status': 'unverified' if settings.api_key else 'unconfigured', 'checked_at': None}
    model_state_lock = threading.Lock()
    overview_lock = threading.Lock()
    overview_cache = {'at': 0, 'value': None}
    probe_lock = threading.Lock()
    probe_last = [0.0]

    def record_model(status):
        with model_state_lock:
            model_state.update(status=status, checked_at=now())

    @app.post('/api/model/test')
    def test_model():
        try:
            settings.validate()
            if not probe_lock.acquire(blocking=False):
                raise ChatError(429, 'Проверка подключения уже выполняется.')
            try:
                if time.monotonic() - probe_last[0] < 10:
                    raise ChatError(429, 'Повторите проверку через несколько секунд.')
                if not chat_slots.acquire(blocking=False):
                    raise ChatError(429, 'Помощник занят. Повторите проверку позже.')
                started = time.monotonic()
                probe_last[0] = started
                try:
                    result = model.complete('Reply briefly: OK',
                                            {'test': 'connection'}, phase='probe', effort='off')
                    if not result.get('text', '').strip():
                        raise ChatError(502, 'Модель ответила, но проверочный ответ имеет неверный формат.')
                    record_model('available')
                    return {'status': 'available', 'elapsed_ms': round((time.monotonic() - started) * 1000)}
                finally:
                    chat_slots.release()
            finally:
                probe_lock.release()
        except ChatError as exc:
            if exc.status != 429:
                record_model('unconfigured' if not settings.api_key else exc.model_status)
            raise HTTPException(exc.status, exc.message) from None

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        # Avoid echoing submitted images, chat contents or secrets in error responses.
        return JSONResponse(status_code=422, content={'detail': 'Неверный формат или размер запроса.'})

    @app.post('/api/chat')
    def chat(body: ChatRequest):
        return perform_chat(body)

    def perform_chat(body: ChatRequest, on_paragraph=None):
        try:
            # Validate input before considering a documentation-only fallback.
            if not body.question.strip():
                raise ChatError(422, 'Введите вопрос по документации.')
            settings.validate()
            if not chat_slots.acquire(blocking=False):
                raise ChatError(429, 'Помощник занят. Повторите запрос немного позже.')
            try:
                result = answer_question(path, body, model, on_paragraph)
                record_model('available')
                return result
            finally:
                chat_slots.release()
        except ChatError as exc:
            if exc.status in (502, 503, 504):
                try:
                    for image in body.image_inputs:
                        prepare_image(image)
                except ChatError as image_error:
                    raise HTTPException(image_error.status, image_error.message) from None
                status = 'unconfigured' if not settings.api_key else exc.model_status
                record_model(status)
                import logging
                logging.getLogger('uvicorn.error').warning('Chat failed status=%s code=%s reason=%s', status, exc.status, exc.message)
                if status in ('available', 'unknown', 'error') or on_paragraph is not None:
                    raise HTTPException(exc.status, {'message': exc.message, 'model_status': status}) from None
                return documentation_fallback(path, body, exc.message, status)
            raise HTTPException(exc.status, exc.message) from None

    @app.post('/api/chat/stream')
    def stream_chat(body: ChatRequest):
        events = queue.Queue()
        cancelled = threading.Event()

        def paragraph(value):
            if cancelled.is_set():
                raise ChatError(499, 'Запрос отменён.')
            value = dict(value)
            index = value.pop('_index', 0)
            partial = value.pop('_partial', False)
            events.put({'type': 'paragraph_update' if partial else 'paragraph',
                        'index': index, 'paragraph': value})

        def work():
            try:
                result = perform_chat(body, paragraph)
                events.put({'type': 'done', 'result': result})
            except HTTPException as exc:
                detail = exc.detail if isinstance(exc.detail, dict) else {'message': str(exc.detail)}
                events.put({'type': 'error', **detail})
            except Exception:
                events.put({'type': 'error', 'message': 'Передача ответа прервалась. Повторите запрос.'})
            finally:
                events.put(None)

        def stream():
            worker = threading.Thread(target=work, daemon=True)
            worker.start()
            try:
                yield ': connected\n\n'
                while True:
                    try:
                        event = events.get(timeout=5)
                    except queue.Empty:
                        yield ': waiting\n\n'
                        continue
                    if event is None:
                        break
                    yield 'data: ' + json.dumps(event, ensure_ascii=False) + '\n\n'
            finally:
                cancelled.set()
        return StreamingResponse(stream(), media_type='text/event-stream',
                                 headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})

    def require_admin(authorization: str | None = Header(default=None)):
        if not token:
            raise HTTPException(503, 'Set INDEX_ADMIN_TOKEN on the server to enable administration')
        if not secrets.compare_digest((authorization or '').encode(), ('Bearer ' + token).encode()):
            raise HTTPException(401, 'Invalid administrator token', headers={'WWW-Authenticate': 'Bearer'})

    @app.get('/api/health')
    def health():
        # Last observed model state, not an outbound inference on each browser heartbeat.
        with model_state_lock:
            model_info = model_state.copy()
            model_info.update(reasoning_efforts=list(settings.reasoning_efforts), default_reasoning_effort=settings.reasoning_effort)
        with overview_lock:
            if time.monotonic() - overview_cache['at'] > 2 or overview_cache['value'] is None:
                overview_cache.update(at=time.monotonic(), value=index_overview(path, app.state.jobs.snapshot()))
            overview = overview_cache['value'].copy()
        return {'status': 'ok', 'model': model_info, 'index': overview}

    @app.get('/api/search')
    def search(q: str = Query(min_length=1, max_length=500), limit: int = Query(default=8, ge=1, le=30)):
        index = Index(path)
        try:
            results = index.search(q, limit)
            for result in results:
                result['source_url'] = result['url'] + ('#' + quote(result['anchor']) if result['anchor'] else '')
            return {'results': results, 'grounded_answer': False}
        finally:
            index.db.close()

    @app.get('/api/index/status', dependencies=[Depends(require_admin)])
    def status():
        state = app.state.jobs.snapshot()
        job = app.state.scheduler.get_job('daily-index') if schedule else None
        state['schedule'] = {'enabled': schedule, 'hour_utc': hour,
                             'next_run_at': job.next_run_time.isoformat() if job else None}
        index = Index(path)
        try:
            state['pages'] = index.db.execute('SELECT count(*) FROM pages').fetchone()[0]
            state['chunks'] = index.db.execute('SELECT count(*) FROM chunks').fetchone()[0]
        finally:
            index.db.close()
        return state

    @app.post('/api/index/run', status_code=202, dependencies=[Depends(require_admin)])
    def run(body: IndexRequest):
        if not app.state.jobs.start(body.max_pages):
            raise HTTPException(409, 'Index update already running or server shutting down')
        return {'accepted': True}

    return app


app = create_app()
