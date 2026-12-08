// @vitest-environment jsdom
import React from 'react';
import {beforeEach,afterEach,test,expect,vi} from 'vitest';
import {act,render,screen,fireEvent,cleanup,waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {App,MarkdownAnswer} from './main';
const response=(value:unknown,status=200)=>Promise.resolve({ok:status<400,status,json:async()=>value} as Response);
const status={state:'idle',pages:5,chunks:12,last_success_at:null,schedule:{enabled:true,next_run_at:null}};
beforeEach(()=>{
 localStorage.clear();
 Object.defineProperty(window,'matchMedia',{writable:true,value:()=>({matches:false})});
 HTMLElement.prototype.scrollIntoView=vi.fn();
 HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','')};
 HTMLDialogElement.prototype.close=function(){this.removeAttribute('open')};
 vi.stubGlobal('fetch',vi.fn((url:string)=>response(url.includes('health')?{status:'ok',model:{reasoning_efforts:['off','low','high','xhigh'],default_reasoning_effort:'high'}}:{answer:'В текущем индексе ничего не найдено.',sources:[],paragraphs:[],supported:false})));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals()});
test('the empty question field types a new hint every 30 seconds',async()=>{
 vi.useFakeTimers();
 const random=vi.spyOn(Math,'random').mockReturnValue(0.999);
 try{
  render(<App/>);
  const field=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Вопрос по документации'});
  const advance=async (ms:number)=>act(async()=>{vi.advanceTimersByTime(ms)});
  expect(field.placeholder).toBe('Г');
  await advance(1000);
  expect(field.placeholder).toBe('Где посмотреть историю согласования?');
  await advance(28999);
  expect(field.placeholder).toBe('Где посмотреть историю согласования?');
  await advance(1);
  expect(field.placeholder).toBe('К');
  await advance(1000);
  expect(field.placeholder).toBe('Как отправить документ на согласование?');
  expect(field.value).toBe('');
  fireEvent.change(field,{target:{value:'Мой вопрос'}});
  await advance(30000);
  expect(field.value).toBe('Мой вопрос');
  expect(field.placeholder).toBe('Как отправить документ на согласование?');
  fireEvent.change(field,{target:{value:''}});
  await advance(1000);
  expect(field.placeholder).toBe('Как запросить выписку из ЕГРН?');
 }finally{
  random.mockRestore();
  vi.useRealTimers();
 }
});

test('example hints pause in a started chat and resume in a new chat',async()=>{
 vi.useFakeTimers();
 try{
  render(<App/>);
  const field=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Вопрос по документации'});
  const advance=async (ms:number)=>act(async()=>{vi.advanceTimersByTime(ms)});
  await advance(1000);
  expect(field.placeholder).toMatch(/\?$/);

  await act(async()=>{
   fireEvent.change(field,{target:{value:'Мой вопрос'}});
   fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
  });
  expect(field.placeholder).toBe('Напишите сообщение');
  await advance(31000);
  expect(field.placeholder).toBe('Напишите сообщение');

  fireEvent.click(screen.getByRole('button',{name:'Новый чат'}));
  await advance(1000);
  expect(field.placeholder).toMatch(/\?$/);
  fireEvent.click(screen.getByRole('button',{name:'Мой вопрос'}));
  await advance(31000);
  expect(field.placeholder).toBe('Напишите сообщение');
 }finally{
  vi.useRealTimers();
 }
});

test('full hints appear with reduced motion and a new cycle avoids immediate repeats',async()=>{
 window.matchMedia=(query)=>({matches:query==='(prefers-reduced-motion: reduce)'} as MediaQueryList);
 vi.useFakeTimers();
 const random=vi.spyOn(Math,'random').mockReturnValue(0);
 try{
  render(<App/>);
  const field=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Вопрос по документации'});
  const hints:string[]=[];
  for(let i=0;i<34;i++){
   expect(field.placeholder).toMatch(/\?$/);
   hints.push(field.placeholder);
   if(i===33)random.mockReturnValue(0.999);
   await act(async()=>{vi.advanceTimersByTime(30000)});
  }
  expect(new Set(hints).size).toBe(34);
  expect(field.placeholder).not.toBe(hints.at(-1));
 }finally{
  random.mockRestore();
  vi.useRealTimers();
 }
});

test('theme toggle persists and no search is sent on startup',async()=>{
 render(<App/>);fireEvent.click(screen.getByRole('switch',{name:'Тёмная тема'}));
 expect(document.documentElement.dataset.theme).toBe('dark');expect(localStorage.getItem('gisogd-theme')).toBe('dark');
 await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(1));
});

test('switching themes sets the browser color to the target background immediately',async()=>{
 const color=document.createElement('meta');
 color.name='theme-color';
 const colors=document.createElement('style');
 colors.textContent=':root{--theme-bg:#ffffff;--bg:#808080}:root[data-theme=dark]{--theme-bg:#14191f}';
 document.head.append(color,colors);
 try{
  localStorage.setItem('gisogd-theme','dark');
  render(<App/>);
  expect(color.content).toBe('#14191f');
  const toggle=screen.getByRole('switch',{name:'Тёмная тема'});
  fireEvent.click(toggle);
  expect(color.content).toBe('#ffffff');
  fireEvent.click(toggle);
  expect(color.content).toBe('#14191f');
  await waitFor(()=>expect(fetch).toHaveBeenCalled());
 }finally{
  color.remove();
  colors.remove();
 }
});
test('chat displays answer with sources and stores history',async()=>{
 vi.mocked(fetch).mockImplementation((url)=>response(String(url).includes('/chat')?{answer:'Выберите CSV для импорта.',paragraphs:[{text:'Выберите CSV для импорта.',citations:[{source_id:1,quote:'Проверяемый фрагмент'}]}],supported:true,sources:[{id:1,...{title:'Инструкция',heading:'CSV',body:'Проверяемый фрагмент',source_url:'https://help.gemsdev.ru/user/test.html#csv',images:[]}}]}:{status:'ok'}));
 render(<App/>);fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'импорт координат'}});fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText('Выберите CSV для импорта.');
 expect(screen.getByRole('link',{name:/Инструкция — CSV/}).getAttribute('href')).toContain('#csv');
 await waitFor(()=>expect(localStorage.getItem('gisogd-chats')).toContain('импорт координат'));
});
test('empty results and transport errors are explicit',async()=>{
 render(<App/>);fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'Работа с картой'}});fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText(/В текущем индексе ничего/);
 vi.mocked(fetch).mockRejectedValueOnce(new Error('Нет соединения'));
 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'ещё вопрос'}});fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText('Нет соединения');
});

test('index status is shown only on the welcome screen',async()=>{
 vi.mocked(fetch).mockImplementation((url)=>response(String(url).includes('/health')
  ?{status:'ok',index:{...status,last_success_at:'2026-12-07T03:59:00Z'}}
  :{answer:'Ответ из документации',sources:[],paragraphs:[]}));
 render(<App/>);
 await waitFor(()=>expect(screen.getByRole('status').textContent).toContain('Последнее обновление:'));
 expect(document.querySelector('.sidebar-footer')).toBeNull();

 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'Где карта?'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 expect(screen.queryByRole('heading',{name:'Разберёмся в ГИСОГД'})).toBeNull();
 expect(screen.queryAllByRole('status').map(element=>element.textContent).join('')).not.toContain('Последнее обновление:');
 await screen.findByText('Ответ из документации');

 fireEvent.click(screen.getByRole('button',{name:'Новый чат'}));
 expect(screen.getByRole('status').textContent).toContain('Последнее обновление:');
 fireEvent.click(screen.getByRole('button',{name:'Где карта?'}));
 expect(screen.queryByRole('status')).toBeNull();
});
test('settings use Bearer token and send a limited run; closing clears token',async()=>{
 vi.mocked(fetch).mockImplementation((url)=>response(String(url).includes('/index/status')?status:{status:'ok'}));
 render(<App/>);fireEvent.click(screen.getByRole('button',{name:'Настройки'}));
 const tokenField=screen.getByLabelText('Токен администратора');
 expect(tokenField.hasAttribute('placeholder')).toBe(false);
 await userEvent.type(tokenField,'test-token{Enter}');
 await screen.findByText('5 / 12');fireEvent.click(screen.getByRole('button',{name:'Проверить 5 страниц'}));
 await waitFor(()=>expect(fetch).toHaveBeenCalledWith('/api/index/run',expect.objectContaining({body:'{"max_pages":5}',headers:expect.objectContaining({Authorization:'Bearer test-token'})})));
 fireEvent.click(screen.getByRole('button',{name:'Закрыть настройки'}));fireEvent.click(screen.getByRole('button',{name:'Настройки'}));expect((screen.getByLabelText('Токен администратора') as HTMLInputElement).value).toBe('');
 expect(JSON.stringify(localStorage)).not.toContain('test-token');
});
test('running index disables manual update',async()=>{
 vi.mocked(fetch).mockImplementation((url)=>response(String(url).includes('/index/status')?{...status,state:'running',progress:{checked:2,updated:1}}:{status:'ok'}));
 render(<App/>);fireEvent.click(screen.getByRole('button',{name:'Настройки'}));fireEvent.change(screen.getByLabelText('Токен администратора'),{target:{value:'test'}});fireEvent.click(screen.getByRole('button',{name:'Войти'}));
 await screen.findByText('Идёт индексация');expect((screen.getByRole('button',{name:'Обновить индекс'}) as HTMLButtonElement).disabled).toBe(true);
});

test('follow-up sends bounded history only from the active chat without authorization',async()=>{
 vi.mocked(fetch).mockImplementation((url)=>response(String(url).includes('/chat')?{answer:'Ответ из документации',sources:[],paragraphs:[],supported:false}:{status:'ok'}));
 render(<App/>);
 const field=screen.getByRole('textbox',{name:'Вопрос по документации'});
 fireEvent.change(field,{target:{value:'Первый вопрос'}});fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText('Ответ из документации');
 fireEvent.change(field,{target:{value:'А дальше?'}});fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await waitFor(()=>expect(screen.getAllByText('Ответ из документации')).toHaveLength(2));
 const calls=vi.mocked(fetch).mock.calls.filter(c=>c[0]==='/api/chat/stream');
 expect(JSON.parse(String(calls[1][1]?.body)).history).toEqual([{question:'Первый вопрос',answer:'Ответ из документации'}]);
 expect(calls[1][1]?.headers).toEqual({'Content-Type':'application/json'});
 fireEvent.click(screen.getByRole('button',{name:/Новый чат/}));
 fireEvent.change(field,{target:{value:'Другой вопрос'}});fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText('Ответ из документации');
 const last=vi.mocked(fetch).mock.calls.filter(c=>c[0]==='/api/chat/stream').at(-1);
 expect(JSON.parse(String(last?.[1]?.body)).history).toEqual([]);
});

test('multiple screenshots can be removed or reopened without storing image data',async()=>{
 const view=render(<App/>);
 const file=new File(['image bytes'],'screen.png',{type:'image/png'});
 const secondFile=new File(['second image'],'second.png',{type:'image/png'});
 const removedFile=new File(['removed image'],'removed.png',{type:'image/png'});
 fireEvent.change(screen.getByLabelText('Скриншот'),{target:{files:[file,secondFile,removedFile]}});
 expect(screen.getByRole('status',{name:'Загружаем скриншот'})).toBeTruthy();
 const previews=await screen.findAllByAltText('Прикреплённый скриншот');
 expect(previews).toHaveLength(3);
 const [preview]=previews;
 expect(preview.parentElement?.querySelector('.image-placeholder')).toBeTruthy();
 fireEvent.load(preview);
 expect(preview.parentElement?.querySelector('.image-placeholder')).toBeNull();
 fireEvent.click(screen.getAllByRole('button',{name:'Убрать скриншот'})[2]);
 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'Что за ошибка?'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText(/В текущем индексе ничего/);
 const call=vi.mocked(fetch).mock.calls.find(c=>c[0]==='/api/chat/stream');
 const images=JSON.parse(String(call?.[1]?.body)).images;
 expect(images).toEqual(['data:image/png;base64,aW1hZ2UgYnl0ZXM=','data:image/png;base64,c2Vjb25kIGltYWdl']);
 expect(localStorage.getItem('gisogd-chats')).not.toContain('base64');
 expect(screen.queryByRole('button',{name:'Убрать скриншот'})).toBeNull();
 const [thumbnail,secondThumbnail]=screen.getAllByRole('button',{name:'Открыть скриншот'});
 expect(secondThumbnail.title).toBe('second.png');
 expect(thumbnail.getAttribute('title')).toBe('screen.png');
 expect(screen.queryByText('screen.png')).toBeNull();
 fireEvent.click(thumbnail);
 expect(screen.getByRole('dialog',{name:'Просмотр изображения'})).toBeTruthy();
 expect(screen.getByAltText('Скриншот в полном размере').getAttribute('src')).toBe(images[0]);
 fireEvent.click(screen.getByRole('button',{name:'Закрыть изображение'}));
 expect(screen.queryByRole('dialog',{name:'Просмотр изображения'})).toBeNull();
 view.unmount();
 render(<App/>);
 fireEvent.click(screen.getByRole('button',{name:'Что за ошибка?'}));
 expect(screen.getByText('Вложения недоступны после перезагрузки')).toBeTruthy();
 expect(screen.queryByRole('button',{name:'Открыть скриншот'})).toBeNull();
});

test('a screenshot alone can be sent and regenerated without an empty text bubble',async()=>{
 const {container}=render(<App/>);
 const send=screen.getByRole<HTMLButtonElement>('button',{name:'Отправить вопрос'});
 expect(send.disabled).toBe(true);
 const image=new File(['image bytes'],'screen.png',{type:'image/png'});
 fireEvent.change(screen.getByLabelText('Скриншот'),{target:{files:[image]}});
 await screen.findByAltText('Прикреплённый скриншот');
 expect(send.disabled).toBe(false);
 fireEvent.click(send);
 const retry=await screen.findByRole<HTMLButtonElement>('button',{name:'Перегенерировать'});
 await waitFor(()=>expect(retry.disabled).toBe(false));
 expect(container.querySelector('.question-message')).toBeNull();
 expect(screen.getByRole('button',{name:'Скриншот'})).toBeTruthy();
 expect(screen.getByRole('button',{name:'Открыть скриншот'})).toBeTruthy();

 fireEvent.click(retry);
 await waitFor(()=>expect(retry.disabled).toBe(false));
 const requests=vi.mocked(fetch).mock.calls.filter(([url])=>url==='/api/chat/stream');
 expect(requests.map(([,init])=>JSON.parse(String(init?.body)))).toEqual([
  expect.objectContaining({question:'',images:['data:image/png;base64,aW1hZ2UgYnl0ZXM=']}),
  expect.objectContaining({question:'',images:['data:image/png;base64,aW1hZ2UgYnl0ZXM=']}),
 ]);
 expect(JSON.parse(localStorage.getItem('gisogd-chats')!)[0].messages[0].question).toBe('');
});

test('pasting an image attaches it while text paste keeps its default behavior',async()=>{
 render(<App/>);
 const field=screen.getByRole<HTMLTextAreaElement>('textbox',{name:'Вопрос по документации'});
 fireEvent.change(field,{target:{value:'Где находится объект?'}});
 expect(fireEvent.paste(field,{clipboardData:{files:[],items:[{kind:'string',type:'text/plain'}]}})).toBe(true);

 const image=new File(['image bytes'],'screenshot.png',{type:'image/png'});
 expect(fireEvent.paste(field,{clipboardData:{files:[],items:[
  {kind:'file',type:'image/png',getAsFile:()=>image},
 ]}})).toBe(false);
 await screen.findByAltText('Прикреплённый скриншот');
 expect(field.value).toBe('Где находится объект?');
 expect(fetch).not.toHaveBeenCalledWith('/api/chat/stream',expect.anything());

 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText(/В текущем индексе ничего/);
 const call=vi.mocked(fetch).mock.calls.find(([url])=>url==='/api/chat/stream');
 expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
  question:'Где находится объект?',
  images:[expect.stringMatching(/^data:image\/png;base64,/)],
 });
});

test('chat configuration errors are displayed without administrator-token advice',async()=>{
 vi.mocked(fetch).mockImplementation((url)=>response(String(url).includes('/chat')?{detail:'На сервере не задан QWEN_API_KEY.'}:{status:'ok'},String(url).includes('/chat')?503:200));
 render(<App/>);fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'Работа с картой'}});fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText('На сервере не задан QWEN_API_KEY.');
 expect(screen.queryByText(/Проверьте INDEX_ADMIN_TOKEN/)).toBeNull();
});

test('model outage shows documentation search and updates model state after recovery',async()=>{
 vi.mocked(fetch).mockImplementation((url)=>response(String(url).includes('health')?{status:'ok',model:{status:'unavailable'}}:{answer:'Модель недоступна. Найдены разделы документации.',paragraphs:[],supported:false,mode:'documentation',model_status:'unavailable',sources:[{title:'Импорт',heading:'CSV',body:'Фрагмент инструкции',source_url:'https://help.gemsdev.ru/user/test.html',images:[]}]}));
 render(<App/>);
 await screen.findByText('Модель недоступна');
 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'Импорт CSV'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByRole('link',{name:/Импорт — CSV/});
 expect(screen.getByText('Материалы документации')).toBeTruthy();
 expect(screen.queryByRole('alert')).toBeNull();
 vi.mocked(fetch).mockResolvedValueOnce(await response({answer:'Ответ модели',paragraphs:[],supported:false,mode:'model',model_status:'available',sources:[]}));
 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'А дальше?'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText('Ответ модели');
 fireEvent.click(screen.getByRole('button',{name:'Новый чат'}));
 expect(screen.getByRole('status').textContent).toBe('Qwen · Ответы по документации');
});

test('effort is public, uses server defaults, persists and is sent with the question',async()=>{
 render(<App/>);fireEvent.click(screen.getByRole('button',{name:'Настройки'}));
 const select=screen.getByRole('combobox',{name:'Уровень рассуждений'}) as HTMLSelectElement;
 await screen.findByRole('option',{name:'xhigh'});
 expect(select.value).toBe('');
 fireEvent.change(select,{target:{value:'xhigh'}});
 expect(localStorage.getItem('gisogd-effort')).toBe('xhigh');
 fireEvent.click(screen.getByRole('button',{name:'Закрыть настройки'}));
 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'Карта'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText(/В текущем индексе ничего/);
 const call=vi.mocked(fetch).mock.calls.find(c=>c[0]==='/api/chat/stream');
 expect(JSON.parse(String(call?.[1]?.body)).effort).toBe('xhigh');
 cleanup();render(<App/>);fireEvent.click(screen.getByRole('button',{name:'Настройки'}));
 await screen.findByRole('option',{name:'xhigh'});
 expect((screen.getByRole('combobox',{name:'Уровень рассуждений'}) as HTMLSelectElement).value).toBe('xhigh');
});

test('connection test calls the public model endpoint only on explicit click',async()=>{
 vi.mocked(fetch).mockImplementation((url)=>response(String(url)==='/api/model/test'?{status:'available',elapsed_ms:420}:{status:'ok'}));
 render(<App/>);fireEvent.click(screen.getByRole('button',{name:'Настройки'}));
 expect(vi.mocked(fetch).mock.calls.some(c=>c[0]==='/api/model/test')).toBe(false);
 fireEvent.click(screen.getByRole('button',{name:'Проверить подключение'}));
 await screen.findByText('Подключение работает · 0.4 с');
 const call=vi.mocked(fetch).mock.calls.find(c=>c[0]==='/api/model/test');
 expect(call?.[1]?.method).toBe('POST');expect(call?.[1]?.headers).toBeUndefined();
});

test('public index notice shows running and empty states without admin requests',async()=>{
 vi.mocked(fetch).mockResolvedValue(await response({status:'ok',index:{state:'running',pages:42}}));
 render(<App/>);await screen.findByText('Идёт индексация · В индексе страниц: 42');
 expect(vi.mocked(fetch).mock.calls.some(c=>String(c[0]).includes('/index/status'))).toBe(false);
 cleanup();vi.mocked(fetch).mockResolvedValue(await response({status:'ok',index:{state:'empty',pages:0}}));
 render(<App/>);await screen.findByText('Документация ещё не проиндексирована');
});

test('admin details require login and a response arriving after close cannot unlock them',async()=>{
 let resolveLogin: (r:Response)=>void=()=>{};
 vi.mocked(fetch).mockImplementation((url)=>String(url).includes('/index/status')?new Promise<Response>(resolve=>{resolveLogin=resolve}):response({status:'ok'}));
 render(<App/>);fireEvent.click(screen.getByRole('button',{name:'Настройки'}));
 expect(screen.queryByText(/Полный обход может занять время/)).toBeNull();
 fireEvent.change(screen.getByLabelText('Токен администратора'),{target:{value:'secret'}});
 expect(vi.mocked(fetch).mock.calls.some(c=>String(c[0]).includes('/index/status'))).toBe(false);
 fireEvent.click(screen.getByRole('button',{name:'Войти'}));
 fireEvent.click(screen.getByRole('button',{name:'Закрыть настройки'}));
 resolveLogin(await response(status));
 fireEvent.click(screen.getByRole('button',{name:'Настройки'}));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Войти'})).toBeTruthy());
 expect(screen.queryByText(/Полный обход может занять время/)).toBeNull();
 expect(screen.queryByRole('button',{name:'Обновить индекс'})).toBeNull();
});


test('compact sidebar persists and its controls remain accessible',async()=>{
 const view=render(<App/>);
 const toggle=screen.getByRole('button',{name:'Свернуть боковую панель'});
 expect(toggle.classList.contains('brand-icon')).toBe(true);
 fireEvent.click(toggle);
 expect(screen.getByRole('button',{name:'Развернуть боковую панель'})).toBe(toggle);
 expect(localStorage.getItem('gisogd-sidebar-collapsed')).toBe('true');
 expect(screen.getByRole('complementary').classList.contains('collapsed')).toBe(true);
 view.unmount();render(<App/>);
 expect(screen.getByRole('button',{name:'Развернуть боковую панель'}).getAttribute('aria-expanded')).toBe('false');
 fireEvent.click(screen.getByRole('switch',{name:'Тёмная тема'}));
 expect(document.documentElement.dataset.theme).toBe('dark');
 fireEvent.click(screen.getByRole('button',{name:'Настройки'}));
 expect(screen.getByRole('dialog')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Закрыть настройки'}));
 const edge=screen.getByRole('complementary').querySelector('.sidebar-edge')!;
 fireEvent.click(edge);
 expect(localStorage.getItem('gisogd-sidebar-collapsed')).toBe('false');
 fireEvent.click(edge);
 expect(localStorage.getItem('gisogd-sidebar-collapsed')).toBe('true');
 await waitFor(()=>expect(fetch).toHaveBeenCalled());
});


test('answer lists each source once at the end without excerpt cards',async()=>{
 vi.mocked(fetch).mockImplementation((url)=>response(String(url).includes('/chat')?{
 answer:'Первый абзац.\nВторой абзац.',supported:true,
 paragraphs:[{text:'Первый абзац.',citations:[{source_id:1,quote:'Подтверждающая цитата'}]},{text:'Второй абзац.',citations:[{source_id:1,quote:'Подтверждающая цитата'}]}],
 sources:[1,2].map(id=>({id,title:'Импортер данных',heading:'Авторизация',body:'Подтверждающая цитата',source_url:'https://help.gemsdev.ru/user/test.html#login',images:[]}))
 }:{status:'ok'}));
 render(<App/>);
 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'Как авторизоваться?'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText('Второй абзац.');
 expect(screen.getAllByRole('link',{name:/Импортер данных — Авторизация/})).toHaveLength(1);
 expect(document.querySelector('.model-answer details')).toBeNull();
 expect(screen.queryByText('Подтверждающая цитата')).toBeNull();
});


test('stream preserves the scroll position and paragraph DOM nodes',async()=>{
 let controller!:ReadableStreamDefaultController<Uint8Array>;
 const body=new ReadableStream<Uint8Array>({start(c){controller=c}});
 vi.mocked(fetch).mockImplementation(url=>String(url).includes('/chat')?Promise.resolve(new Response(body,{headers:{'Content-Type':'text/event-stream'}})):response({status:'ok'}));
 const view=render(<App/>);
 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'Импорт'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 const loading=screen.getByText('Ищем документацию и готовим ответ…');
 expect(loading.getAttribute('role')).toBe('status');
 const frames=Array.from(loading.querySelectorAll('.loading-pixels[aria-hidden="true"] .loading-frame'));
 expect(frames).toHaveLength(6);
 expect(new Set(frames.map(frame=>frame.innerHTML)).size).toBe(6);
 const viewport=view.container.querySelector<HTMLDivElement>('.chat-scroll')!;
 expect(viewport).toBeTruthy();
 const scrollIntoView=vi.mocked(HTMLElement.prototype.scrollIntoView);
 scrollIntoView.mockClear();
 viewport.scrollTop=120;
 fireEvent.scroll(viewport);
 const paragraph={text:'Первый проверенный абзац.',citations:[{source_id:1,quote:'Подтверждение'}]};
 const emit=(event:unknown)=>controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(event)+'\n\n'));
 emit({type:'paragraph_update',index:0,paragraph:{...paragraph,text:'Начало'}});
 const node=await screen.findByText('Начало');
 expect(loading.isConnected).toBe(false);
 expect(viewport.scrollTop).toBe(120);
 expect(scrollIntoView).not.toHaveBeenCalled();
 viewport.scrollTop=240;
 fireEvent.scroll(viewport);
 emit({type:'paragraph_update',index:0,paragraph});
 await screen.findByText(paragraph.text);
 expect(viewport.scrollTop).toBe(240);
 expect(screen.getByText(paragraph.text)).toBe(node);
 emit({type:'paragraph',index:0,paragraph});
 expect((screen.getByRole('button',{name:'Отправить вопрос'}) as HTMLButtonElement).disabled).toBe(true);
 emit({type:'done',result:{answer:paragraph.text,paragraphs:[paragraph],sources:[],supported:true,mode:'model'}});controller.close();
 await waitFor(()=>expect(localStorage.getItem('gisogd-chats')).toContain(paragraph.text));
 expect(screen.getByText(paragraph.text)).toBe(node);
 expect(viewport.scrollTop).toBe(240);
 expect(scrollIntoView).not.toHaveBeenCalled();
});


test('regenerate replaces only the last answer and excludes it from history',async()=>{
 let count=0;
 vi.mocked(fetch).mockImplementation(url=>response(String(url).includes('/chat')?{answer:`Ответ ${++count}`,paragraphs:[],sources:[],supported:true}:{status:'ok'}));
 render(<App/>);
 const input=screen.getByRole('textbox',{name:'Вопрос по документации'});
 const patterns:string[]=[];
 const readPattern=()=>screen.getByText('Ищем документацию и готовим ответ…').querySelector('.loading-pixels')!.innerHTML;
 for(const question of ['Первый вопрос','Последний вопрос']){
  fireEvent.change(input,{target:{value:question}});
  fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
  patterns.push(readPattern());
  await screen.findByText(`Ответ ${count}`);
 }
 expect(patterns[1]).not.toBe(patterns[0]);
 fireEvent.change(input,{target:{value:'Мой черновик'}});
 expect(screen.getAllByRole('button',{name:'Перегенерировать'})).toHaveLength(1);
 fireEvent.click(screen.getByRole('button',{name:'Перегенерировать'}));
 expect(readPattern()).not.toBe(patterns[1]);
 await screen.findByText('Ответ 3');
 expect(screen.queryByText('Ответ 2')).toBeNull();
 expect(screen.getAllByText('Последний вопрос').filter(el=>el.tagName==='P')).toHaveLength(1);
 expect((input as HTMLTextAreaElement).value).toBe('Мой черновик');
 const call=vi.mocked(fetch).mock.calls.filter(c=>c[0]==='/api/chat/stream').at(-1)!;
 const payload=JSON.parse(call[1]!.body as string);
 expect(payload.question).toBe('Последний вопрос');
 expect(payload.history).toEqual([{question:'Первый вопрос',answer:'Ответ 1'}]);
 await waitFor(()=>expect(JSON.parse(localStorage.getItem('gisogd-chats')!)[0].messages).toHaveLength(2));
});


test('message actions copy the question and answer separately',async()=>{
 const writeText=vi.fn().mockResolvedValue(undefined);
 Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
 vi.mocked(fetch).mockImplementation(url=>response(String(url).includes('/chat')?{answer:'Текст для копирования',paragraphs:[],sources:[],supported:true,metrics:{reasoning_effort:'high'}}:{status:'ok',model:{status:'unavailable'}}));
 render(<App/>);
 await waitFor(()=>expect(document.querySelector('.model-notice .unavailable')).not.toBeNull());
 const question='Как найти объект?\nУточнение по карте.';
 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:question}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 await screen.findByText('Текст для копирования');
 expect(screen.queryByLabelText('Источники ответа')).toBeNull();
 const copyQuestion=screen.getByRole('button',{name:'Скопировать сообщение'});
 fireEvent.click(copyQuestion);
 await waitFor(()=>expect(copyQuestion.title).toBe('Скопировано'));
 fireEvent.click(screen.getByRole('button',{name:'Скопировать ответ'}));
 await waitFor(()=>expect(writeText.mock.calls).toEqual([[question],['Текст для копирования']]));
 expect(document.querySelector('.answer-metrics')?.textContent).toMatch(/^high · [0-9.]+ с$/);
 expect(screen.queryByRole('tooltip')).toBeNull();
});


test('Markdown renders inline and block images, links, tables and plain answers without citations',()=>{
 const text='Открыть [раздел](https://help.gemsdev.ru/user/page.html). Иконка ![иконка](https://help.gemsdev.ru/user/_images/icon.png).\n\n![Экран](https://help.gemsdev.ru/user/_images/screen.png)\n\n| Поле | Значение |\n| --- | --- |\n| Имя | Тест |\n\nПросто ответ без источников.';
 render(<MarkdownAnswer text={text}/>);
 expect(screen.getByRole('link',{name:'раздел'}).getAttribute('href')).toContain('page.html');
 expect(screen.getAllByRole('img')).toHaveLength(2);
 expect(screen.getByRole('table')).toBeTruthy();
 expect(screen.getByText('Просто ответ без источников.')).toBeTruthy();
 const image=screen.getByRole('img',{name:'Экран'});
 expect(image.parentElement?.getAttribute('data-image-state')).toBe('loading');
 fireEvent.error(image);
 expect(image.parentElement?.getAttribute('data-image-state')).toBe('failed');
});

test('LaTeX is rendered in a sent question and in the Markdown answer',async()=>{
 const question='Как вывести $a^2+b^2=c^2$?';
 const answer='В строке $c=5$.\n\n$$\n\\frac{a}{b}\n$$\n\n`$x^2$`';
 vi.mocked(fetch).mockImplementation(url=>response(String(url).includes('/chat')?{
  answer,paragraphs:[],sources:[],supported:true,
 }:{status:'ok'}));
 const {container}=render(<App/>);
 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:question}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 expect(container.querySelector('.question .katex annotation')?.textContent).toBe('a^2+b^2=c^2');
 await screen.findByText('$x^2$');
 expect(container.querySelectorAll('.model-answer .katex')).toHaveLength(2);
 expect(container.querySelector('.model-answer .katex-display annotation')?.textContent).toBe('\\frac{a}{b}');
 expect(vi.mocked(fetch).mock.calls.some(([url,options])=>url==='/api/chat/stream'&&JSON.parse(String(options?.body)).question===question)).toBe(true);
});

test('Markdown does not execute HTML or javascript URLs',()=>{
 const {container}=render(<MarkdownAnswer text={'<script>alert(1)</script>\n\n[ссылка](javascript:alert)\n\n![рисунок](javascript:alert)'}/>);
 expect(container.querySelector('script')).toBeNull();
 expect(container.querySelector('[href^="javascript:"]')).toBeNull();
 expect(container.querySelector('[src^="javascript:"]')).toBeNull();
});

test('an image in a model answer opens in the viewer and can be zoomed',async()=>{
 const src='https://help.gemsdev.ru/user/_images/example.png';
 vi.mocked(fetch).mockImplementation(url=>response(String(url).includes('/chat')?{
  answer:`[![Пример экрана](${src})](${src})`,paragraphs:[],sources:[],supported:true,
 }:{status:'ok'}));
 render(<App/>);
 fireEvent.change(screen.getByRole('textbox',{name:'Вопрос по документации'}),{target:{value:'Где находится объект?'}});
 fireEvent.click(screen.getByRole('button',{name:'Отправить вопрос'}));
 fireEvent.click(await screen.findByRole('button',{name:'Открыть изображение: Пример экрана'}));
 const dialog=screen.getByRole('dialog',{name:'Просмотр изображения'});
 expect(dialog.querySelector('img')?.src).toBe(src);
 fireEvent.click(screen.getByRole('button',{name:'Приблизить'}));
 expect(dialog.querySelector<HTMLElement>('.image-viewer-canvas')?.style.width).toBe('150%');
 fireEvent.click(screen.getByRole('button',{name:'Уменьшить'}));
 expect(dialog.querySelector<HTMLElement>('.image-viewer-canvas')?.style.width).toBe('100%');
});
