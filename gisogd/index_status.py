"""Public, read-only index summary; internal errors and paths stay private."""
import json
import sqlite3
from contextlib import closing
from pathlib import Path

from .crawl import crawl_lock


def index_overview(path, job):
    with closing(sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True)) as db:
        pages, last_checked = db.execute('SELECT count(*), max(checked) FROM pages').fetchone()
    try:
        crawl_result = json.loads(Path(str(path) + '.status.json').read_text(encoding='utf-8'))
        if not isinstance(crawl_result, dict):
            crawl_result = {}
    except (OSError, ValueError):
        crawl_result = {}

    # Also detect a CLI crawl, which has no API job/progress callback.
    running = job.get('state') == 'running'
    if not running:
        try:
            with crawl_lock(path):
                pass
        except RuntimeError:
            running = True

    state = job.get('state', 'idle')
    result = job.get('result') or {}
    finished = job.get('finished_at') or ''
    cli_finished = crawl_result.get('finished_at') or ''
    last_success = job.get('last_success_at') or ''
    if cli_finished:
        if not any(crawl_result.get(k) for k in ('partial', 'errors', 'cancelled')):
            last_success = max(last_success, cli_finished)
        if cli_finished >= finished:
            finished, result = cli_finished, crawl_result
            state = ('cancelled' if result.get('cancelled') else
                     'completed_with_errors' if result.get('errors') else
                     'partial' if result.get('partial') else 'completed')
    if running:
        state = 'running'
    elif state == 'idle':
        state = 'empty' if not pages else 'partial'
    return {'state': state, 'pages': pages, 'last_success_at': last_success or None,
            'last_run_at': finished or None, 'last_checked_at': last_checked,
            'checked': (job.get('progress') or {}).get('checked') if job.get('state') == 'running' else None}
