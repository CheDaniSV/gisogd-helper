import json
import unittest
import httpx
from gisogd.chat import Qwen, ModelSettings, ChatError

class ResponseErrors(unittest.TestCase):
    def run_model(self, provider, stream=False):
        model = Qwen(ModelSettings('https://example.test', 'test', 'test'), httpx.MockTransport(provider))
        return model.complete('', {}, effort='off', on_paragraph=(lambda p: None) if stream else None)

    def test_off_explicit(self):
        def provider(req):
            self.assertEqual(json.loads(req.content)['reasoning_effort'], 'off')
            return httpx.Response(200, json={'choices':[{'message':{'content':'{}'}}]})
        self.run_model(provider)

    def test_plain_answer_does_not_require_json(self):
        result=self.run_model(lambda req:httpx.Response(200,json={'choices':[{'message':{'content':'Обычный ответ без цитат.'}}]}))
        self.assertEqual(result['text'], 'Обычный ответ без цитат.')

    def test_length_reason_preserved(self):
        packet={'choices':[{'delta':{'content':'{"supported":false,"paragraphs":[]}'},'finish_reason':'length'}]}
        with self.assertRaises(ChatError) as caught:
            self.run_model(lambda req:httpx.Response(200,content=('data: '+json.dumps(packet)+'\n\n').encode()),True)
        self.assertEqual(caught.exception.model_status, 'available')
        self.assertIn('лимит токенов',caught.exception.message)

    def test_connection_errors_mark_unavailable(self):
        def provider(req):raise httpx.ConnectError('test')
        with self.assertRaises(ChatError) as caught:self.run_model(provider)
        self.assertEqual(caught.exception.model_status, 'unavailable')

    def test_internal_off_uses_provider_none_for_tools_and_probe(self):
        settings = ModelSettings('https://example.test', 'test', 'test', thinking='auto',
                                 reasoning_efforts=('none','minimal','low','medium','high','xhigh','max'))
        def provider(req):
            payload = json.loads(req.content)
            self.assertEqual(payload['reasoning_effort'], 'none')
            self.assertNotIn('chat_template_kwargs', payload)
            return httpx.Response(200,json={'choices':[{'message':{'content':'{}'}}]})
        model = Qwen(settings, httpx.MockTransport(provider))
        for phase in ('tools', 'probe', 'answer'):
            model.complete('', {}, phase=phase, effort='off')
        model.complete('', {}, effort='none')

    def test_stream_markdown_and_reasoning_filter(self):
        from gisogd.streaming import MarkdownDecoder
        events=[]
        decoder=MarkdownDecoder(events.append)
        text='<think>PRIVATE</think>Открыть [раздел](https://help.gemsdev.ru/user/a.html).\n\n![Экран](https://help.gemsdev.ru/user/_images/a.png)'
        for char in text:decoder.feed(char)
        decoder.finish()
        self.assertNotIn('PRIVATE',str(events))
        self.assertEqual(decoder.text,text.split('</think>')[1])
        self.assertGreater(len(events),10)
        self.assertTrue(all(e['_index']==0 for e in events))

    def test_pipeline_passes_urls_and_returns_unvalidated_markdown(self):
        from unittest.mock import patch
        from gisogd.chat import answer_question,ChatRequest
        from types import SimpleNamespace
        source={'title':'Раздел','heading':'Экран','body':'Текст','source_url':'https://help.gemsdev.ru/user/a.html#screen','images':[{'url':'https://help.gemsdev.ru/user/_images/a.png','alt':'Экран'}]}
        def complete(system,data,*args,**kwargs):
            self.assertEqual(data['documents'][0]['source_url'],source['source_url'])
            self.assertEqual(data['documents'][0]['images'],source['images'])
            return {'text':'Ответ без цитат и без схемы JSON.'}
        model=SimpleNamespace(settings=ModelSettings('https://example.test','test','test'),complete=complete)
        with patch('gisogd.doc_tools.collect_sources',return_value=([source],1)):
            result=answer_question('unused',ChatRequest(question='Вопрос'),model)
        self.assertEqual(result['answer'],'Ответ без цитат и без схемы JSON.')
        self.assertEqual(result['sources'],[])
        self.assertEqual(result['format'],'markdown')
