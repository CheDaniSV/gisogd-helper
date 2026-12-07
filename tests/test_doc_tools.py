import json
import tempfile
import unittest
from pathlib import Path

from gisogd.doc_tools import DocumentationTools, collect_sources
from gisogd.index import Index


class DocumentationToolTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'docs.db'
        index = Index(self.path)
        index.save({'url': 'https://help.gemsdev.ru/user/import.html', 'title': 'Импортер', 'links': [],
                    'chunks': [{'anchor': 'limits', 'heading': 'Ограничения',
                                'text': 'Введение. ' * 700 + 'Одновременно можно импортировать не более 5 задач.',
                                'images': []}]}, {})
        index.db.close()
        self.tools = DocumentationTools(self.path)

    def tearDown(self):
        self.tmp.cleanup()

    def test_search_is_not_evidence_and_read_reaches_tail(self):
        found = self.tools.run('search_docs', json.dumps({'query': 'одновременно'}))['results'][0]
        self.assertIn('не более 5 задач', found['excerpt'])
        self.assertGreater(found['match_offset'], 4000)
        self.assertEqual(self.tools.sources, [])
        read = self.tools.run('read_section', json.dumps({'reference': found['reference'], 'offset': found['match_offset']}))
        self.assertIn('не более 5 задач', read['body'])
        self.assertEqual(len(self.tools.sources), 1)
        self.assertEqual(read['source_id'], 1)

    def test_tool_allowlist_and_unseen_references(self):
        for name, args in [('fetch', {'url': 'https://other.example'}),
                           ('read_section', {'reference': 'https://help.gemsdev.ru/user/import.html'}),
                           ('read_section', {'reference': '1'}), ('search_docs', {'query': 'x' * 301})]:
            self.assertIn('error', self.tools.run(name, json.dumps(args)))
        self.assertIn('error', self.tools.run('search_docs', '{'))
        self.assertIn('error', self.tools.run('search_docs', '[]'))
        self.assertEqual(self.tools.sources, [])

    def test_reads_have_bounded_budget_and_deduplicate(self):
        self.tools.run('search_docs', '{"query":"импортер"}')
        self.tools.run('read_section', '{"reference":"1"}')
        self.tools.run('read_section', '{"reference":"1"}')
        self.assertEqual(len(self.tools.sources), 1)
        for offset in range(1, 10):
            self.tools.run('read_section', json.dumps({'reference': '1', 'offset': offset}))
        self.assertLessEqual(sum(len(s['body']) for s in self.tools.sources), 24000)
        self.assertIn('error', self.tools.run('read_section', '{"reference":"1","offset":-1}'))

    def test_model_can_reformulate_after_no_hits_and_choose_section(self):
        class Model:
            calls = 0

            def complete(model, *args, **kwargs):
                actions = [('search_docs', {'query': 'несуществующееслово'}),
                           ('search_docs', {'query': 'одновременно'}),
                           ('read_section', {'reference': '1', 'offset': 6800})]
                model.calls += 1
                if model.calls == 2:
                    self.assertEqual(json.loads(kwargs['messages'][-1]['content'])['results'], [])
                if model.calls > len(actions):
                    return {'role': 'assistant', 'content': None, 'tool_calls': []}
                name, arguments = actions[model.calls - 1]
                return {'role': 'assistant', 'content': None, 'tool_calls': [{
                    'id': str(model.calls), 'type': 'function',
                    'function': {'name': name, 'arguments': json.dumps(arguments)}}]}

        sources, calls = collect_sources(self.path, 'Есть ли лимит задач импорта?', [], None, Model())
        self.assertEqual(calls, 4)
        self.assertIn('не более 5 задач', sources[0]['body'])

    def test_repeated_search_stops_at_round_budget(self):
        class Model:
            def complete(self, *args, **kwargs):
                return {'role': 'assistant', 'content': None, 'tool_calls': [{
                    'id': str(len(kwargs['messages'])), 'type': 'function',
                    'function': {'name': 'search_docs', 'arguments': '{"query":"импортер"}'}}]}

        sources, calls = collect_sources(self.path, 'Импортер', [], None, Model())
        self.assertEqual(calls, 4)
        self.assertEqual(sources, [])


    def test_finish_flag_skips_extra_model_turn(self):
        class Model:
            count = 0
            def complete(self, *args, **kwargs):
                self.count += 1
                name, arguments = ('search_docs', {'query':'одновременно'}) if self.count == 1 else ('read_section', {'reference':'1', 'offset':6800, 'finish':True})
                return {'role':'assistant', 'content':None, 'tool_calls':[{'id':str(self.count), 'type':'function', 'function':{'name':name, 'arguments':json.dumps(arguments)}}]}
        sources, calls = collect_sources(self.path, 'Лимит задач?', [], None, Model())
        self.assertEqual(calls, 2)
        self.assertTrue(sources)
