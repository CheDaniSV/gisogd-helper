import base64
import io
import json
import tempfile
import unittest
from pathlib import Path

import httpx
from fastapi.testclient import TestClient
from PIL import Image

from gisogd.api import create_app
from gisogd.chat import MAX_BODY_BYTES, ChatRequest, ModelSettings, Qwen, answer_question
from gisogd.index import Index


class ChatTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'docs.db'
        self.settings = ModelSettings('https://model.example/api/v1', '/mnt/data/models/qwen38', 'private-key')
        self.calls = []
        self.evidence = 'Для импорта координат выберите файл CSV.'
        index = Index(self.path)
        index.save({'url': 'https://help.gemsdev.ru/user/test.html', 'title': 'Импорт', 'links': [],
                    'chunks': [{'anchor': 'csv', 'heading': 'CSV', 'text': self.evidence, 'images': []}]}, {})
        index.db.close()
        self.answer = 'Выберите файл CSV. [Инструкция](https://help.gemsdev.ru/user/test.html#csv)'

    def tearDown(self):
        self.tmp.cleanup()

    def transport(self, request):
        self.calls.append(json.loads(request.content))
        self.assertEqual(str(request.url), 'https://model.example/api/v1/chat/completions')
        self.assertEqual(request.headers['authorization'], 'Bearer private-key')
        self.assertEqual(self.calls[-1]['model'], self.settings.model)
        content = self.calls[-1]['messages'][1]['content']
        data = json.loads(content[0]['text'] if isinstance(content, list) else content)
        payload = self.calls[-1]
        if 'tools' in payload:
            tool_results = [m for m in payload['messages'] if m['role'] == 'tool']
            if not tool_results:
                name, args = 'search_docs', {'query': 'импорт CSV'}
            elif len(tool_results) == 1 and json.loads(tool_results[-1]['content']).get('results'):
                name, args = 'read_section', {'reference': '1'}
            else:
                return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'content': 'done'}}]})
            return httpx.Response(200, json={'choices': [{'finish_reason': 'tool_calls', 'message': {
                'tool_calls': [{'id': str(len(tool_results) + 1), 'type': 'function',
                                'function': {'name': name, 'arguments': json.dumps(args)}}],
                'reasoning': 'private tool reasoning'}}]})
        result = self.answer if 'documents' in data else {'query': 'импорт CSV'}
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {
            'content': result if isinstance(result, str) else json.dumps(result, ensure_ascii=False), 'reasoning': 'secret reasoning',
            'reasoning_content': 'more private reasoning'}}]})

    def client(self, transport=None, settings=None):
        return TestClient(create_app(self.path, '', schedule=False,
                                    model_settings=settings or self.settings,
                                    model_transport=httpx.MockTransport(transport or self.transport)))

    def test_public_chat_citations_history_and_no_secrets(self):
        with self.client() as client:
            response = client.post('/api/chat', json={'question': 'А как импортировать?',
                'history': [{'question': 'Координаты из CSV', 'answer': 'Предыдущий ответ'}]})
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result['answer'], self.answer)
        self.assertEqual(result['format'], 'markdown')
        self.assertEqual(result['sources'], [])
        self.assertNotIn('private-key', response.text)
        self.assertNotIn('secret reasoning', response.text)
        self.assertIn('Координаты из CSV', self.calls[0]['messages'][1]['content'])
        self.assertEqual([t['function']['name'] for t in self.calls[0]['tools']], ['search_docs', 'read_section'])
        self.assertEqual(len(self.calls), 4)

    def test_standalone_question_searches_and_reads_before_answer(self):
        with self.client() as client:
            self.assertEqual(client.get('/api/health').json()['model']['status'], 'unverified')
            result = client.post('/api/chat', json={'question': 'Импорт CSV', 'effort': 'off'}).json()
            self.assertEqual(client.get('/api/health').json()['model']['status'], 'available')
        self.assertEqual(result['answer'], self.answer)
        self.assertEqual(len(self.calls), 4)
        self.assertEqual(self.calls[-1]['max_tokens'], 3072)
        self.assertEqual(self.calls[0]['max_tokens'], 2048)
        self.assertEqual(self.calls[0]['chat_template_kwargs'], {'enable_thinking': False})

    def test_plain_answer_without_sources_is_not_rejected(self):
        index = Index(self.path)
        with index.db:
            index.db.execute('DELETE FROM chunks')
        index.db.close()
        self.answer = 'Ответ без обязательных цитат.'
        with self.client() as client:
            result = client.post('/api/chat', json={'question':'Импорт CSV'}).json()
        self.assertEqual(result['answer'], self.answer)
        self.assertEqual(result['sources'], [])

    def test_image_sent_as_normalized_bytes_and_remote_urls_refused(self):
        output = io.BytesIO()
        Image.new('RGB', (12, 12)).save(output, 'PNG')
        data = 'data:image/png;base64,' + base64.b64encode(output.getvalue()).decode()
        with self.client() as client:
            response = client.post('/api/chat', json={'question': 'Импорт CSV', 'image': data})
            self.assertEqual(response.status_code, 200)
            image = self.calls[0]['messages'][1]['content'][1]['image_url']['url']
            self.assertTrue(image.startswith('data:image/jpeg;base64,'))
            for invalid in ['https://other.example/picture.png', 'data:image/png;base64,YmFk']:
                response = client.post('/api/chat', json={'question': 'Импорт', 'image': invalid})
                self.assertEqual(response.status_code, 422)
        self.assertEqual(len(self.calls), 4)

    def test_multiple_images_are_normalized_and_sent_in_both_stages(self):
        inputs = []
        for color in ('red', 'blue'):
            output = io.BytesIO()
            Image.new('RGB', (12, 12), color).save(output, 'PNG')
            inputs.append('data:image/png;base64,' + base64.b64encode(output.getvalue()).decode())
        model = Qwen(self.settings, httpx.MockTransport(self.transport))
        request = ChatRequest(question='Импорт CSV', images=inputs)
        result = answer_question(self.path, request, model)
        self.assertEqual(result['answer'], self.answer)
        for call in self.calls:
            self.assertIn('Изучи все прикреплённые скриншоты', call['messages'][0]['content'])
            parts = call['messages'][1]['content']
            self.assertEqual(json.loads(parts[0]['text'])['question'], 'Импорт CSV')
            images = [part['image_url']['url'] for part in parts if part['type'] == 'image_url']
            self.assertEqual(len(images), 2)
            self.assertNotEqual(images[0], images[1])
            self.assertTrue(all(image.startswith('data:image/jpeg;base64,') for image in images))
        self.assertIn('search_docs и read_section', self.calls[-1]['messages'][0]['content'])

    def test_screenshot_alone_streams_with_an_internal_question(self):
        output = io.BytesIO()
        Image.new('RGB', (12, 12)).save(output, 'PNG')
        image = 'data:image/png;base64,' + base64.b64encode(output.getvalue()).decode()

        def transport(request):
            payload = json.loads(request.content)
            if not payload['stream']:
                return self.transport(request)
            self.calls.append(payload)
            chunk = {'choices': [{'delta': {'content': self.answer}, 'finish_reason': 'stop'}]}
            return httpx.Response(200, text=f'data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n')

        with self.client(transport=transport) as client:
            response = client.post('/api/chat/stream', json={'question': '', 'images': [image]})
        self.assertEqual(response.status_code, 200)
        events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]
        self.assertEqual(events[-1]['type'], 'done')
        self.assertNotIn('Посмотри прикреплённые скриншоты.', response.text)
        for call in self.calls:
            system, user, *_ = call['messages']
            self.assertIn('Изучи все прикреплённые скриншоты', system['content'])
            text, picture = user['content']
            self.assertEqual(json.loads(text['text'])['question'], 'Посмотри прикреплённые скриншоты.')
            self.assertTrue(picture['image_url']['url'].startswith('data:image/jpeg;base64,'))

    def test_no_key_limits_and_invalid_request_never_call_model(self):
        with self.client(settings=ModelSettings(self.settings.base_url, self.settings.model, '')) as client:
            response = client.post('/api/chat', json={'question': 'Импорт'})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['mode'], 'documentation')
            self.assertTrue(response.json()['sources'])
            self.assertEqual(client.get('/api/health').json()['model']['status'], 'unconfigured')
            self.assertEqual(client.post('/api/chat', json={'question': 'Импорт', 'image': 'invalid'}).status_code, 422)
        with self.client() as client:
            self.assertEqual(client.post('/api/chat', json={'question': '   '}).status_code, 422)
            self.assertEqual(client.post('/api/chat', json={'question': 'x' * 4001}).status_code, 422)
            self.assertEqual(client.post('/api/chat', json={'question': 'CSV', 'history': [{}] * 7}).status_code, 422)
            response = client.post('/api/chat', content=b'x' * (MAX_BODY_BYTES + 1), headers={'Content-Type': 'application/json'})
            self.assertEqual(response.status_code, 413)
        self.assertEqual(self.calls, [])

    def test_provider_errors_are_sanitized_and_redirect_not_followed(self):
        for code, expected in [(401, 502), (429, 429), (302, 502)]:
            def provider(request):
                return httpx.Response(code, headers={'location': 'https://other.example'}, text='private-key')
            with self.client(transport=provider) as client:
                response = client.post('/api/chat', json={'question': 'Импорт CSV'})
                self.assertEqual(response.status_code, expected)
                self.assertNotIn('private-key', response.text)
                if code != 429:
                    self.assertIn(f'HTTP {code}', response.json()['detail']['message'])
                    self.assertEqual(client.get('/api/health').json()['model']['status'], 'error')

    def test_timeout_and_incomplete_or_invalid_model_response(self):
        def timeout(request):
            raise httpx.ReadTimeout('private diagnostic')
        with self.client(transport=timeout) as client:
            response = client.post('/api/chat', json={'question': 'CSV'})
            self.assertEqual(response.status_code, 504)
            self.assertEqual(response.json()['detail']['model_status'], 'unknown')
            self.assertNotIn('private diagnostic', response.text)
        for payload in [{'choices': []}, {'choices': [{'finish_reason': 'length', 'message': {'content': '{}'}}]},
                        {'choices': [{'message': {'tool_calls': 'invalid'}}]}]:
            with self.client(transport=lambda request: httpx.Response(200, json=payload)) as client:
                result = client.post('/api/chat', json={'question': 'CSV'}).json()
                self.assertIn('detail', result)

    def test_thinking_options_and_closed_thinking_content(self):
        def provider(request):
            payload = json.loads(request.content)
            self.assertEqual(payload['reasoning_effort'], 'high')
            self.assertNotIn('chat_template_kwargs', payload)
            return httpx.Response(200, json={'choices': [{'message': {
                'content': '<think>private thoughts</think>\n' + self.answer}}]})
        settings = ModelSettings(self.settings.base_url, self.settings.model, self.settings.api_key, thinking='auto')
        result = Qwen(settings, httpx.MockTransport(provider)).complete('JSON only', {})
        self.assertEqual(result['text'], self.answer)
        self.assertNotIn('private thoughts', json.dumps(result))

    def test_effort_defaults_to_high_and_is_isolated_per_request(self):
        with self.client() as client:
            for effort in (None, 'off', 'low', 'xhigh', 'high'):
                body = {'question': 'Импорт CSV'}
                if effort is not None:
                    body['effort'] = effort
                response = client.post('/api/chat', json=body)
                self.assertEqual(response.json()['answer'], self.answer)
                payload = self.calls[-1]
                effective = effort or 'high'
                self.assertEqual(payload['chat_template_kwargs']['enable_thinking'], effective != 'off')
                if effective == 'off':
                    self.assertEqual(payload['reasoning_effort'], 'off')
                else:
                    self.assertEqual(payload['reasoning_effort'], effective)
                    self.assertGreaterEqual(payload['max_tokens'], {'low':4096, 'high':8192, 'xhigh':16384}[effective])
            self.assertEqual(client.post('/api/chat', json={'question':'CSV', 'effort':'invalid'}).status_code, 422)
        self.assertEqual(len(self.calls), 20)

    def test_connection_probe_public_short_and_not_triggered_by_health(self):
        captured = []
        def provider(request):
            captured.append(json.loads(request.content))
            return httpx.Response(200, json={'choices':[{'message':{'content':'{"connected":true}'}}]})
        with self.client(transport=provider) as client:
            client.get('/api/health')
            self.assertEqual(captured, [])
            response = client.post('/api/model/test')
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['status'], 'available')
            self.assertEqual(client.get('/api/health').json()['model']['status'], 'available')
            self.assertEqual(client.post('/api/model/test').status_code, 429)
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]['max_tokens'], 128)
        self.assertFalse(captured[0]['chat_template_kwargs']['enable_thinking'])

    def test_connection_probe_reports_real_failure_without_secret(self):
        def provider(request):
            return httpx.Response(401, text='private-key')
        with self.client(transport=provider) as client:
            response = client.post('/api/model/test')
            self.assertEqual(response.status_code, 502)
            self.assertIn('HTTP 401', response.json()['detail'])
            self.assertNotIn('private-key', response.text)
            self.assertEqual(client.get('/api/health').json()['model']['status'], 'error')


    def test_stream_emits_markdown_before_done_and_hides_reasoning(self):
        def provider(request):
            payload = json.loads(request.content)
            if not payload.get('stream'):
                return self.transport(request)
            text = self.answer
            packets = [{'choices':[{'delta':{'reasoning':'PRIVATE'}}]}]
            packets += [{'choices':[{'delta':{'content':text[i:i+7]}}]} for i in range(0,len(text),7)]
            packets += [{'choices':[{'delta':{},'finish_reason':'stop'}]}]
            body = ''.join('data: '+json.dumps(p,ensure_ascii=False)+'\n\n' for p in packets)+'data: [DONE]\n\n'
            return httpx.Response(200,content=body.encode(),headers={'Content-Type':'text/event-stream'})
        with self.client(transport=provider) as client:
            response=client.post('/api/chat/stream',json={'question':'Импорт CSV','effort':'off'})
        events=[json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]
        self.assertEqual(events[0]['type'], 'paragraph_update')
        self.assertEqual(events[-1]['type'], 'done')
        self.assertEqual(events[-1]['result']['answer'], self.answer)
        self.assertNotIn('PRIVATE',response.text)

    def test_general_chat_without_documents_streams_inside_paragraph(self):
        answer = 'Привет! Это длинный текст для проверки потока.'
        def provider(request):
            payload = json.loads(request.content)
            if 'tools' in payload:
                return httpx.Response(200, json={'choices': [{'message': {'content': 'done'}}]})
            if not payload.get('stream'):
                return httpx.Response(200, json={'choices': [{'message': {'content': answer}}]})
            text = answer
            packets = [{'choices': [{'delta': {'content': char}}]} for char in text]
            packets.append({'choices': [{'delta': {}, 'finish_reason': 'stop'}]})
            return httpx.Response(200, content=''.join('data: '+json.dumps(p)+'\n\n' for p in packets).encode())
        with self.client(transport=provider) as client:
            regular = client.post('/api/chat', json={'question': 'Как дела? Напиши длинный текст'}).json()
            response = client.post('/api/chat/stream', json={'question': 'Как дела? Напиши длинный текст'})
        self.assertEqual(regular['answer'], answer)
        self.assertEqual(regular['sources'], [])
        events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]
        updates = [e for e in events if e['type'] == 'paragraph_update']
        self.assertGreater(len(updates), 10)
        self.assertLess(len(updates[0]['paragraph']['text']), len(regular['answer']))
        self.assertTrue(all(e['index'] == 0 for e in updates))
        self.assertEqual(events[-1]['type'], 'done')
        self.assertEqual(events[-1]['result']['answer'], regular['answer'])

if __name__ == '__main__':
    unittest.main()
