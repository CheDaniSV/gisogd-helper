import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import {BookOpen, Copy, Check, Plus, MessageSquare, Settings, Moon, Sun, ArrowUp, ArrowUpRight, Layers, Search, X, Menu, RefreshCw, Paperclip, Trash2, CircleHelp, PanelLeftClose, PanelLeftOpen, Image as ImageIcon, ImageOff} from 'lucide-react';
import '@fontsource/roboto/cyrillic-400.css';
import '@fontsource/roboto/latin-400.css';
import '@fontsource/roboto/cyrillic-500.css';
import '@fontsource/roboto/latin-500.css';
import '@fontsource/roboto/cyrillic-700.css';
import '@fontsource/roboto/latin-700.css';
import './style.css';

type Source={id?:number;title:string;heading:string;body:string;source_url:string;images:{url:string;alt:string}[]};
type Paragraph={text:string;images?:{url:string;alt:string}[];citations:{source_id:number;quote:string}[]};
type Attachment={id:string;name:string;data:string};
type ViewableImage={src:string;alt:string};
type Message={id:string;question:string;results:Source[];answer?:string;paragraphs?:Paragraph[];supported?:boolean;attachmentName?:string;attachmentNames?:string[];attachments?:Attachment[];mode?:string;error?:string;elapsedMs?:number;reasoningEffort?:string};
const maxAttachments=4;
type Effort=string;
type PublicIndex={state:string;pages:number;last_success_at:string|null;last_checked_at:string|null;last_run_at:string|null;checked:number|null};
type Chat={id:string;title:string;messages:Message[]};
type Status={state:string;pages:number;chunks:number;error?:string;last_success_at:string|null;progress?:{checked:number;updated:number;current_url?:string};result?:{errors:{url:string;error:string}[]};schedule:{enabled:boolean;next_run_at:string|null}};
const id=()=>typeof crypto.randomUUID==='function'?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
function readChats():Chat[]{try {const x=JSON.parse(localStorage.getItem('gisogd-chats')||'[]');return Array.isArray(x)?x.filter(c=>typeof c.id==='string'&&typeof c.title==='string'&&Array.isArray(c.messages)):[]}catch{return []}}
function safeUrl(s:string){try{const u=new URL(s);return u.protocol==='https:'&&u.hostname==='help.gemsdev.ru'&&!u.username&&!u.password&&(!u.port||u.port==='443')?u.href:undefined}catch{return undefined}}
const date=(v:string|null|undefined)=>v?new Date(v).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'Ещё не выполнялось';
class APIError extends Error {constructor(message:string,public status:number){super(message)}}
async function request(path:string, init?:RequestInit){
 const r=await fetch(path,init);
 if(!r.ok){
  if(path==='/api/chat'||path==='/api/model/test'){const data=await r.json().catch(()=>({}));throw new APIError(typeof data.detail==='string'?data.detail:`Ошибка ответа модели (${r.status}).`,r.status)}
  if(r.status===401)throw new APIError('Неверный токен администратора.',401);
  if(r.status===409)throw new APIError('Индексация уже выполняется.',409);
  if(r.status===503)throw new APIError('Управление недоступно. Проверьте INDEX_ADMIN_TOKEN на сервере.',503);
  throw new APIError(`Сервер вернул ошибку ${r.status}. Проверьте, запущен ли FastAPI.`,r.status)
 }
 try{return await r.json()}catch{throw Error('Не удалось получить ответ API. Проверьте запуск FastAPI.')}}

async function streamAnswer(init:RequestInit,onParagraph:(p:Paragraph,index?:number)=>void){
 const r=await fetch('/api/chat/stream',init);
 if(!r.ok){const data=await r.json().catch(()=>({}));throw Error(data.detail?.message||data.detail||`Ошибка сервера (${r.status}).`)}
 if(!r.headers?.get('content-type')?.includes('text/event-stream'))return r.json();
 if(!r.body)throw Error('Сервер не открыл поток ответа.');
 const reader=r.body.getReader(),decoder=new TextDecoder();let buffer='',result:any;
 try{
  while(true){
   const {value,done}=await reader.read();buffer+=decoder.decode(value,{stream:!done});
   let boundary;
   while((boundary=buffer.indexOf('\n'))>=0){
    const line=buffer.slice(0,boundary).trim();buffer=buffer.slice(boundary+1);
    if(!line.startsWith('data:'))continue;
    const event=JSON.parse(line.slice(5));
    if(event.type==='paragraph'||event.type==='paragraph_update')onParagraph(event.paragraph,event.index);
    else if(event.type==='done')result=event.result;
    else if(event.type==='error')throw Object.assign(Error(event.message),{modelStatus:event.model_status});
   }
   if(done)break;
  }
  if(!result)throw Error('Соединение прервалось до завершения ответа. Повторите запрос.');
  return result;
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}

function indexNotice(index:PublicIndex|null){
 if(!index)return '';
 if(index.state==='running')return `Идёт индексация · В индексе страниц: ${index.pages}`;
 if(['failed','completed_with_errors','interrupted','cancelled'].includes(index.state))return 'Обновление индекса не завершено'+(index.last_success_at?` · Последнее полное: ${date(index.last_success_at)}`:index.pages?' · Доступна часть документации':' · Документация пока недоступна');
 if(!index.pages)return 'Документация ещё не проиндексирована';
 if(index.state==='partial')return 'Индекс обновлён частично'+(index.last_run_at?` · ${date(index.last_run_at)}`:'');
 if(index.last_success_at)return `Последнее обновление: ${date(index.last_success_at)}`;
 return 'Полная индексация ещё не завершена'+(index.last_checked_at?` · Последнее обновление: ${date(index.last_checked_at)}`:'');
}

function ImageFrame(props:React.ComponentPropsWithoutRef<'img'>){
 const [state,setState]=useState<'loading'|'ready'|'failed'>('loading');
 const image=useRef<HTMLImageElement>(null);

 useLayoutEffect(()=>{
  if(image.current?.complete&&image.current.naturalWidth)setState('ready');
 },[]);

 return <span className="image-frame" data-image-state={state}>
  <img {...props} ref={image} onLoad={()=>setState('ready')} onError={()=>setState('failed')}/>
  {state!=='ready'&&<span className="image-placeholder" aria-hidden="true" title={state==='failed'?'Не удалось загрузить изображение':undefined}>
   {state==='failed'?<ImageOff size={16}/>:<ImageIcon size={16}/>}
  </span>}
 </span>;
}

function AttachmentThumbnail({attachment,onOpen}:{attachment:Attachment;onOpen:()=>void}){
 return <button type="button" className="attachment-thumbnail" title={attachment.name} aria-label="Открыть скриншот" onClick={onOpen}>
  <ImageFrame src={attachment.data} alt="Прикреплённый скриншот"/>
 </button>;
}

function AnswerImage({onOpen,...props}:React.ComponentPropsWithoutRef<'img'> & {onOpen?:()=>void}){
 const image=<ImageFrame {...props} loading="lazy" referrerPolicy="no-referrer"/>;
 return onOpen?<button type="button" className="answer-image-button" aria-label={props.alt?`Открыть изображение: ${props.alt}`:'Открыть изображение'} onClick={onOpen}>{image}</button>:image;
}

const mathRenderer:[typeof rehypeKatex, Parameters<typeof rehypeKatex>[0]]=[
 rehypeKatex,{trust:false,maxExpand:300,maxSize:25},
];

export const MarkdownAnswer=React.memo(function MarkdownAnswer({text,onOpenImage}:{text:string;onOpenImage?:(image:ViewableImage)=>void}){
 return <ReactMarkdown remarkPlugins={[remarkGfm,remarkMath]} rehypePlugins={[mathRenderer]} skipHtml components={{
  a:({node,children,...props})=>onOpenImage&&node?.children.some(child=>child.type==='element'&&child.tagName==='img')
   ?<>{children}</>:<a {...props} target="_blank" rel="noopener noreferrer">{children}</a>,
  img:({node,src,alt,...props})=>src?<AnswerImage key={src} {...props} src={src} alt={alt} onOpen={onOpenImage?()=>onOpenImage({src,alt:alt||'Изображение из ответа'}):undefined}/>:null,
  table:({node,...props})=><div className="markdown-table"><table {...props}/></div>
 }}>{text}</ReactMarkdown>
});

function QuestionText({text}:{text:string}){
 if(!/(^|[^\\])\$[\s\S]+\$/.test(text))return <p className="question-text">{text}</p>;
 return <div className="question-text">
  <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[mathRenderer]} skipHtml components={{
   a:({children})=><>{children}</>,
   img:({alt})=><>{alt}</>,
  }}>{text}</ReactMarkdown>
 </div>;
}

function ModelAnswer({message:m,onOpenImage}:{message:Message;onOpenImage:(image:ViewableImage)=>void}){
 const sources=m.results.filter((s,i,all)=>safeUrl(s.source_url)&&all.findIndex(other=>safeUrl(other.source_url)===safeUrl(s.source_url))===i);
 return <div className="model-answer">
  <MarkdownAnswer text={m.paragraphs?.length?m.paragraphs.map(p=>p.text).join('\n\n'):m.answer||''} onOpenImage={onOpenImage}/>
  {m.paragraphs?.flatMap(p=>p.images||[]).map((img,i)=>{
   const src=safeUrl(img.url);
   const alt=img.alt||'Иллюстрация из документации';
   return src&&<div className="answer-image" key={src+i}><AnswerImage src={src} alt={alt} onOpen={()=>onOpenImage({src,alt})}/></div>;
  })}
  {sources.length>0&&<div className="answer-sources" aria-label="Источники ответа"><span>Источники:</span>{sources.map(s=><a key={s.source_url} href={safeUrl(s.source_url)} target="_blank" rel="noreferrer">{s.title}{s.heading&&s.heading!==s.title?` — ${s.heading}`:''}<ArrowUpRight size={14}/></a>)}</div>}
 </div>
}

function ImageViewer({image,onClose}:{image:ViewableImage;onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null);
 const [zoom,setZoom]=useState(1);
 const viewport=useRef<HTMLDivElement>(null);

 useLayoutEffect(()=>{
  const element=dialog.current;
  element?.showModal();
  return ()=>element?.close();
 },[]);

 function changeZoom(nextZoom:number){
  setZoom(nextZoom);
  if(nextZoom===1&&viewport.current){
   viewport.current.scrollTop=0;
   viewport.current.scrollLeft=0;
  }
 }

 return <dialog ref={dialog} className="attachment-dialog" aria-label="Просмотр изображения"
  onCancel={event=>{event.preventDefault();onClose()}} onClick={event=>{if(event.target===event.currentTarget)onClose()}}>
  <div className="attachment-view">
   <div className="image-viewer-toolbar">
    <button type="button" className="icon-button" aria-label="Уменьшить" disabled={zoom===1} onClick={()=>changeZoom(zoom-.5)}>−</button>
    <button type="button" className="image-zoom-level" aria-label={`Сбросить масштаб, сейчас ${zoom*100}%`} onClick={()=>changeZoom(1)}>{zoom*100}%</button>
    <button type="button" className="icon-button" aria-label="Приблизить" disabled={zoom===3} onClick={()=>changeZoom(zoom+.5)}>+</button>
    <button type="button" className="icon-button image-viewer-close" aria-label="Закрыть изображение" onClick={onClose}><X size={21}/></button>
   </div>
   <div ref={viewport} className="image-viewer-viewport" tabIndex={0} aria-label="Изображение с прокруткой">
    <div className="image-viewer-canvas" style={{width:`${zoom*100}%`,height:`${zoom*100}%`}}>
     <ImageFrame src={image.src} alt={image.alt} referrerPolicy="no-referrer"/>
    </div>
   </div>
  </div>
 </dialog>;
}

function CopyButton({text,label}:{text:string;label:string}){
 const [copied,setCopied]=useState(false),[copyError,setCopyError]=useState(false);
 useEffect(()=>{setCopied(false);setCopyError(false)},[text]);
 async function copy(){
  try{
   if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text);
   else{const el=document.createElement('textarea');el.value=text;el.style.position='fixed';el.style.opacity='0';document.body.appendChild(el);const focus=document.activeElement as HTMLElement|null;try{el.select();if(!document.execCommand('copy'))throw Error('copy failed')}finally{el.remove();focus?.focus()}}
   setCopied(true);setCopyError(false);
  }catch{setCopied(false);setCopyError(true)}
 }
 return <>
  <button type="button" className="icon-button copy-button" aria-label={label} title={copied?'Скопировано':label} onClick={copy}>{copied?<Check size={12}/>:<Copy size={12}/>}</button>
  {copyError&&<span className="copy-error" role="alert">Не удалось скопировать текст.</span>}
 </>;
}

function AnswerActions({message:m,retry,disabled}:{message:Message;retry?:()=>void;disabled:boolean}){
 const stats=[m.reasoningEffort,m.elapsedMs!==undefined?(m.elapsedMs/1000).toFixed(1)+' с':null].filter(Boolean).join(' · ');
 return <div className="answer-actions">
  {retry&&<button className="icon-button regenerate" aria-label="Перегенерировать" title="Перегенерировать" disabled={disabled} onClick={retry}><RefreshCw size={10}/></button>}
  {m.answer&&<CopyButton text={m.answer} label="Скопировать ответ"/>}
  <span className="answer-metrics">{stats}</span>
 </div>
}

// Each frame is a 5 by 5 pixel grid.
const loadingPatterns = [
 [ // Spark
  ['.....','..#..','.###.','..#..','.....'],
  ['..#..','..#..','#####','..#..','..#..'],
  ['..#..','.....','#.#.#','.....','..#..'],
  ['#...#','.....','..#..','.....','#...#'],
  ['.....','.#.#.','.....','.#.#.','.....'],
  ['.....','.....','..#..','.....','.....'],
 ],
 [ // Orbit
  ['.###.','.....','..#..','.....','.....'],
  ['...#.','....#','..#.#','.....','.....'],
  ['.....','.....','..#.#','....#','...#.'],
  ['.....','.....','..#..','.....','.###.'],
  ['.....','.....','#.#..','#....','.#...'],
  ['.#...','#....','#.#..','.....','.....'],
 ],
 [ // Wave
  ['.....','##...','..#..','...##','.....'],
  ['.....','.##..','#..#.','....#','.....'],
  ['.....','..##.','.#..#','#....','.....'],
  ['.....','...##','..#..','##...','.....'],
  ['.....','#....','.#..#','..##.','.....'],
  ['.....','....#','#..#.','.##..','.....'],
 ],
 [ // Hourglass
  ['#####','.###.','..#..','.....','#####'],
  ['#####','.#.#.','..#..','..#..','#####'],
  ['#####','.....','..#..','.##..','#####'],
  ['#####','.....','..#..','.###.','#####'],
  ['..#..','..#..','#####','..#..','..#..'],
  ['#####','.##..','..#..','.....','#####'],
 ],
 [ // Equalizer
  ['.....','..#..','..#.#','#.#.#','#.#.#'],
  ['..#..','..#.#','..#.#','#.#.#','#.#.#'],
  ['....#','#...#','#.#.#','#.#.#','#.#.#'],
  ['#....','#....','#...#','#.#.#','#.#.#'],
  ['.....','#....','#.#..','#.#.#','#.#.#'],
  ['.....','.....','..#..','..#.#','#.#.#'],
 ],
 [ // Comet
  ['.....','.....','.....','...#.','..###'],
  ['.....','.....','..#..','.###.','..#..'],
  ['.....','...#.','..##.','..#..','.....'],
  ['....#','...##','..#..','.....','.....'],
  ['...##','..#.#','.#...','.....','.....'],
  ['....#','.....','..#..','.#...','..#..'],
 ],
];

function AnswerLoading({pattern}:{pattern:number}){
 const frames=loadingPatterns[pattern];
 return <div className="loading" role="status">
  <span className="loading-pixels" aria-hidden="true">
   {frames.map((frame,index)=><span className="loading-frame" key={index} style={{animationDelay:`${(index-frames.length)*160}ms`}}>
    {frame.flatMap((row,y)=>Array.from(row,(pixel,x)=>pixel==='#'
     ?<span key={y*5+x} style={{gridRow:y+1,gridColumn:x+1}}/>:null))}
   </span>)}
  </span>
  Ищем документацию и готовим ответ…
 </div>;
}

const questionExamples = [
 'Как загрузить координаты объекта из CSV?',
 'Как найти объект на карте?',
 'Как добавить слой на карту?',
 'Как выгрузить данные в SHP?',
 'Как найти участок по кадастровому номеру?',
 'Как перейти к точке по координатам?',
 'Как сменить подложку карты?',
 'Как скрыть слой на карте?',
 'Как изменить порядок слоёв?',
 'Как нарисовать объект на карте?',
 'Как изменить границы объекта?',
 'Как распечатать фрагмент карты?',
 'Как посмотреть состояние территории на дату?',
 'Как отфильтровать записи в таблице?',
 'Как найти документ по номеру?',
 'Как скачать документ с карты?',
 'Как прикрепить файл к карточке объекта?',
 'Как восстановить объект из корзины?',
 'Как разместить документ в ГИСОГД?',
 'Как изменить размещённый документ?',
 'Как отменить действие документа?',
 'Как загрузить геометрию из SHP?',
 'Как выгрузить слой в SHP?',
 'Как выгрузить таблицу в Excel?',
 'Где найти заявления с Госуслуг?',
 'Как зарегистрировать входящее письмо?',
 'Как подготовить отказ по заявлению?',
 'Как оформить ГПЗУ?',
 'Как внести в реестр разрешение на строительство?',
 'Как внести в реестр разрешение на ввод?',
 'Как перевести запись реестра в архив?',
 'Как запросить выписку из ЕГРН?',
 'Как отправить документ на согласование?',
 'Где посмотреть историю согласования?',
];

function updateQuestionOverflow(field:HTMLTextAreaElement){
 // Caret navigation can leave a few pixels of line spacing outside the viewport.
 const edgeTolerance=4;
 field.toggleAttribute('data-fade-top',field.scrollTop>edgeTolerance);
 field.toggleAttribute('data-fade-bottom',field.scrollHeight-field.clientHeight-field.scrollTop>edgeTolerance);
}

function resizeQuestionInput(field:HTMLTextAreaElement){
 const scrollTop=field.scrollTop;
 field.style.height='auto';
 field.style.height=`${field.scrollHeight}px`;
 field.scrollTop=scrollTop;
 updateQuestionOverflow(field);
}

function QuestionInput({ref,value,showExamples,...props}:React.ComponentPropsWithoutRef<'textarea'> & {ref:React.RefObject<HTMLTextAreaElement|null>;showExamples:boolean}){
 const [placeholder,setPlaceholder]=useState('');
 const hintCycle=useRef({remaining:questionExamples,previous:''});
 const isEmpty=value==='';

 useLayoutEffect(()=>{
  if(ref.current)resizeQuestionInput(ref.current);
 },[ref,value]);

 useEffect(()=>{
  const field=ref.current;
  if(!field||typeof ResizeObserver==='undefined')return;

  let width=field.getBoundingClientRect().width;
  const observer=new ResizeObserver(()=>{
   const nextWidth=field.getBoundingClientRect().width;
   if(nextWidth===width)return;
   width=nextWidth;
   resizeQuestionInput(field);
  });
  observer.observe(field,{box:'border-box'});
  return ()=>observer.disconnect();
 },[ref]);

 useEffect(()=>{
  if(!showExamples||!isEmpty)return;

  const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
  let typingTimer:number|undefined;

  function showExample(){
   window.clearInterval(typingTimer);
   const {remaining,previous}=hintCycle.current;
   const pool=remaining.length?remaining:questionExamples;
   const choices=pool.filter(example=>example!==previous);
   const example=choices[Math.floor(Math.random()*choices.length)];
   hintCycle.current={remaining:pool.filter(hint=>hint!==example),previous:example};
   if(reducedMotion.matches){
    setPlaceholder(example);
    return;
   }

   let length=1;
   setPlaceholder(example.slice(0,length));
   typingTimer=window.setInterval(()=>{
    setPlaceholder(example.slice(0,++length));
    if(length===example.length)window.clearInterval(typingTimer);
   },25);
  }

  showExample();
  const rotationTimer=window.setInterval(showExample,30000);

  return ()=>{
   window.clearInterval(typingTimer);
   window.clearInterval(rotationTimer);
  };
 },[isEmpty,showExamples]);

 return <textarea {...props} ref={ref} value={value} placeholder={showExamples?placeholder:'Напишите сообщение'} onScroll={event=>updateQuestionOverflow(event.currentTarget)}/>;
}

export function App(){
 const [chats,setChats]=useState<Chat[]>(readChats),[active,setActive]=useState<string|null>(null),[draft,setDraft]=useState(''),[busy,setBusy]=useState(false),[settings,setSettings]=useState(false),[mobile,setMobile]=useState(false),[filter,setFilter]=useState('');
 const [theme,setTheme]=useState(()=>localStorage.getItem('gisogd-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'));
 const [collapsed,setCollapsed]=useState(()=>{try{return localStorage.getItem('gisogd-sidebar-collapsed')==='true'}catch{return false}});
 const [pending,setPending]=useState<{id:string;pattern:number}|null>(null);
 const lastLoadingPattern=useRef<number|null>(null);
 const [attachments,setAttachments]=useState<Attachment[]>([]),[attachmentError,setAttachmentError]=useState(''),[readingImage,setReadingImage]=useState(false);
 const [viewedImage,setViewedImage]=useState<ViewableImage|null>(null);
 const fileInput=useRef<HTMLInputElement>(null), imageReadVersion=useRef(0);
 const [modelState,setModelState]=useState('unverified');
 const [publicIndex,setPublicIndex]=useState<PublicIndex|null>(null);
 const [effort,setEffort]=useState<Effort>(()=>{try{return localStorage.getItem('gisogd-effort')||''}catch{return ''}});
 const [effortOptions,setEffortOptions]=useState<string[]>([]),[defaultEffort,setDefaultEffort]=useState('');
 const [testBusy,setTestBusy]=useState(false),[testResult,setTestResult]=useState(''),[testError,setTestError]=useState('');
 const testAbort=useRef<AbortController|null>(null);
 const [adminSession,setAdminSession]=useState('');const adminEpoch=useRef(0);
 const [online,setOnline]=useState<boolean|null>(null),[storageError,setStorageError]=useState(false);
 const [token,setToken]=useState(''),[status,setStatus]=useState<Status|null>(null),[adminError,setAdminError]=useState(''),[adminBusy,setAdminBusy]=useState(false);
 const [scrollRequest,setScrollRequest]=useState(0);
 const conversation=useRef<HTMLDivElement>(null), input=useRef<HTMLTextAreaElement>(null), dialog=useRef<HTMLDialogElement>(null), abort=useRef<AbortController|null>(null);
 const chat=chats.find(c=>c.id===active); const hasMessages=!!chat?.messages.length;
 useEffect(()=>{try{localStorage.setItem('gisogd-effort',effort)}catch{}},[effort]);
 useEffect(()=>{try{localStorage.setItem('gisogd-sidebar-collapsed',String(collapsed))}catch{}},[collapsed]);
 useLayoutEffect(()=>{
  const page=document.documentElement;
  page.dataset.theme=theme;
  const pageColor=getComputedStyle(page).getPropertyValue('--theme-bg').trim();
  const themeColor=document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if(themeColor&&pageColor)themeColor.content=pageColor;
  try{localStorage.setItem('gisogd-theme',theme)}catch{}
 },[theme]);
 useEffect(()=>{
  if(busy)return;
  const history=chats.slice(0,40).map(chat=>({...chat,messages:chat.messages.map(({attachments,...message})=>message)}));
  try{localStorage.setItem('gisogd-chats',JSON.stringify(history));setStorageError(false)}catch{setStorageError(true)}
 },[chats,busy]);
 useEffect(()=>{let mounted=true;const check=()=>request('/api/health').then(data=>{if(mounted){setOnline(true);if(data.model?.status)setModelState(data.model.status);if(data.index)setPublicIndex(data.index);if(Array.isArray(data.model?.reasoning_efforts)){const options=data.model.reasoning_efforts;setEffortOptions(options);setDefaultEffort(data.model.default_reasoning_effort);setEffort(current=>options.includes(current)?current:'')}}}).catch(()=>{if(mounted)setOnline(false)});check();const timer=setInterval(check,10000);return()=>{mounted=false;clearInterval(timer);abort.current?.abort();testAbort.current?.abort()}},[]);
 useLayoutEffect(()=>{
  // Reveal the latest turn on navigation or submit, then let the reader scroll.
  const viewport=conversation.current;
  if(viewport)viewport.scrollTop=viewport.scrollHeight;
 },[active,scrollRequest]);
 useEffect(()=>{
  const element=dialog.current;
  if(settings){element?.showModal();return}
  adminEpoch.current++;
  if(element){
   element.close();
   element.removeAttribute('data-closing');
  }
  setToken('');setAdminSession('');setStatus(null);setAdminError('');setAdminBusy(false);
 },[settings]);
 async function refresh(auth=adminSession,login=false){
  if(!auth)return;const epoch=adminEpoch.current;if(login)setAdminBusy(true);
  try{const data=await request('/api/index/status',{headers:{Authorization:`Bearer ${auth}`}});if(epoch!==adminEpoch.current)return;setStatus(data);setAdminError('');if(login)setAdminSession(auth)}
  catch(e){if(epoch!==adminEpoch.current)return;setAdminError((e as Error).message);setStatus(null);setAdminSession('')}
  finally{if(login&&epoch===adminEpoch.current)setAdminBusy(false)}
 }
 useEffect(()=>{if(!settings||!adminSession)return;const timer=setInterval(()=>refresh(),3000);return()=>clearInterval(timer)},[settings,adminSession]);
 async function testConnection(){
  if(testBusy)return;setTestBusy(true);setTestResult('');setTestError('');testAbort.current=new AbortController();
  const timer=setTimeout(()=>testAbort.current?.abort(),130000);
  try{const data=await request('/api/model/test',{method:'POST',signal:testAbort.current.signal});if(data.status!=='available')throw Error('Неожиданный ответ проверки.');setTestResult(`Подключение работает · ${(data.elapsed_ms/1000).toFixed(1)} с`);setModelState('available')}
  catch(e){setTestError((e as Error).name==='AbortError'?'Время проверки истекло.':(e as Error).message);request('/api/health').then(data=>{if(data.model?.status)setModelState(data.model.status)}).catch(()=>setOnline(false))}
  finally{clearTimeout(timer);setTestBusy(false)}
 }
 function clearAttachment(){imageReadVersion.current++;setAttachments([]);setAttachmentError('');setReadingImage(false)}
 function newChat(){setActive(null);setDraft('');clearAttachment();setMobile(false);input.current?.focus()}
 function thumbnails(images:Attachment[],remove=false){
  return images.map(image=><div className="attachment-item" key={image.id}>
   <AttachmentThumbnail attachment={image} onOpen={()=>setViewedImage({src:image.data,alt:'Скриншот в полном размере'})}/>
   {remove&&<button type="button" className="remove-attachment" aria-label="Убрать скриншот" onClick={()=>{setAttachments(current=>current.filter(item=>item.id!==image.id));setAttachmentError('')}}><X size={14}/></button>}
  </div>);
 }
 async function attach(files:File[]){
  if(!files.length||busy||readingImage)return;
  if(attachments.length+files.length>maxAttachments){setAttachmentError(`Можно прикрепить до ${maxAttachments} скриншотов.`);return}
  if(files.some(file=>!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>4*1024*1024)){setAttachmentError('Выберите PNG, JPEG или WebP до 4 МБ на файл.');return}
  const version=++imageReadVersion.current;
  setAttachmentError('');
  setReadingImage(true);
  try{
   const added=await Promise.all(files.map(file=>new Promise<Attachment>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve({id:id(),name:file.name,data:String(reader.result)});
    reader.onerror=()=>reject(Error('Не удалось прочитать изображение.'));
    reader.readAsDataURL(file);
   })));
   if(version===imageReadVersion.current)setAttachments(current=>[...current,...added]);
  }
  catch(e){if(version===imageReadVersion.current)setAttachmentError((e as Error).message)}
  finally{if(version===imageReadVersion.current)setReadingImage(false)}
 }
 function pasteAttachment(event:React.ClipboardEvent<HTMLFormElement>){
  if(busy)return;
  const clipboard=event.clipboardData;
  const files=Array.from(clipboard.files).filter(file=>file.type.startsWith('image/'));
  const images=files.length?files:Array.from(clipboard.items)
   .filter(item=>item.kind==='file'&&item.type.startsWith('image/'))
   .map(item=>item.getAsFile()).filter(file=>file!==null);
  if(!images.length)return;

  event.preventDefault();
  void attach(images);
 }
 async function send(text=draft,retry?:Message){
  if(busy||readingImage)return;
  if(retry&&retry.id!==chat?.messages.at(-1)?.id)return;
  const retryHasImages=Boolean(retry?.attachmentNames?.length||retry?.attachmentName);
  const pictures=retry?(retry.attachments??(retryHasImages?attachments:[])):attachments;
  if(retryHasImages&&!pictures.length){setAttachmentError('Для перегенерации прикрепите скриншоты заново.');return}
  const q=text.trim().slice(0,4000);
  if(!q&&!pictures.length)return;
  const history=(retry?(chat?.messages||[]).slice(0,-1):(chat?.messages||[])).filter(m=>m.answer&&!m.error).slice(-6).map(m=>({question:m.question.slice(0,4000),answer:m.answer!.slice(0,12000)}));
  let cid=active;
  if(!cid){cid=id();setChats(cs=>[{id:cid!,title:q.slice(0,100)||(pictures.length===1?'Скриншот':'Скриншоты'),messages:[]},...cs].slice(0,40));setActive(cid)}
  const mid=retry?.id||id();
  const fresh:Message={id:mid,question:q,results:[],attachmentNames:pictures.length?pictures.map(picture=>picture.name):undefined,attachments:pictures.length?pictures:undefined,reasoningEffort:effort||defaultEffort};
  setChats(cs=>cs.map(c=>c.id===cid?{...c,messages:retry?c.messages.map(m=>m.id===mid?fresh:m):[...c.messages,fresh]}:c));
  setScrollRequest(request=>request+1);if(!retry)setDraft('');if(pictures===attachments)clearAttachment();setBusy(true);
  const previousPattern=lastLoadingPattern.current;
  const choiceCount=loadingPatterns.length-(previousPattern===null?0:1);
  const choice=Math.floor(Math.random()*choiceCount);
  const pattern=previousPattern!==null&&choice>=previousPattern?choice+1:choice;
  lastLoadingPattern.current=pattern;
  setPending({id:mid,pattern});
  abort.current=new AbortController();
  const requestStarted=performance.now();
  const timeout=setTimeout(()=>abort.current?.abort(),390000);
  try{
   const data=await streamAnswer({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:q,history,images:pictures.map(picture=>picture.data),effort:effort||null}),signal:abort.current.signal},(paragraph,index)=>{
    setChats(cs=>cs.map(c=>c.id===cid?{...c,messages:c.messages.map(m=>m.id===mid?(()=>{const paragraphs=[...(m.paragraphs||[])];paragraphs[index??paragraphs.length]=paragraph;return {...m,paragraphs,answer:paragraphs.map(p=>p.text).join('\n\n')}})():m)}:c));
   });
   if(typeof data.answer!=='string'||!Array.isArray(data.sources)||!Array.isArray(data.paragraphs))throw Error('Неожиданный формат ответа сервера.');
   setChats(cs=>cs.map(c=>c.id===cid?{...c,messages:c.messages.map(m=>m.id===mid?{...m,answer:data.answer,paragraphs:data.paragraphs,supported:data.supported,results:data.sources,mode:data.mode,elapsedMs:performance.now()-requestStarted,reasoningEffort:data.metrics?.reasoning_effort||m.reasoningEffort}:m)}:c));setOnline(true);if(data.model_status)setModelState(data.model_status)
  }catch(e){const modelStatus=(e as Error & {modelStatus?:string}).modelStatus;if(modelStatus)setModelState(modelStatus);const error=(e as Error).name==='AbortError'?'Время ожидания истекло. Повторите запрос.':(e as Error).message;setChats(cs=>cs.map(c=>c.id===cid?{...c,messages:c.messages.map(m=>m.id===mid?{...m,error,elapsedMs:performance.now()-requestStarted}:m)}:c))}
  finally{clearTimeout(timeout);setBusy(false);setPending(null)}
 }
 async function runIndex(max_pages?:number){setAdminBusy(true);setAdminError('');try{await request('/api/index/run',{method:'POST',headers:{Authorization:`Bearer ${adminSession}`,'Content-Type':'application/json'},body:JSON.stringify(max_pages?{max_pages}:{})});await refresh()}catch(e){setAdminError((e as Error).message)}finally{setAdminBusy(false)}}
 function toggleSidebar(){
  setCollapsed(value=>!value);
  setFilter('');
 }
 function toggleTheme(){
  document.documentElement.classList.add('theme-motion');
  setTheme(value=>value==='dark'?'light':'dark');
 }
 function closeSettings(){
  const element=dialog.current;
  if(!element?.open||element.hasAttribute('data-closing'))return;
  element.setAttribute('data-closing','');
  const animations=element.getAnimations?.()??[];
  if(!animations.length){setSettings(false);return}
  void Promise.allSettled(animations.map(animation=>animation.finished)).then(()=>{
   if(element.isConnected)setSettings(false);
  });
 }
 return <div className="app">
 {mobile&&<button className="scrim" aria-label="Закрыть меню" onClick={()=>setMobile(false)}/>}
 <aside className={'sidebar '+(mobile?'open ':'')+(collapsed?'collapsed':'')}>
  <div className="sidebar-header">
   <button type="button" className="brand-icon sidebar-toggle" aria-label={collapsed?'Развернуть боковую панель':'Свернуть боковую панель'} title={collapsed?'Развернуть боковую панель':'Свернуть боковую панель'} aria-expanded={!collapsed} onClick={toggleSidebar}>
    <Layers className="sidebar-toggle-logo" size={18} aria-hidden="true"/>
    {collapsed?<PanelLeftOpen className="sidebar-toggle-action" size={18} aria-hidden="true"/>:<PanelLeftClose className="sidebar-toggle-action" size={18} aria-hidden="true"/>}
   </button>
   <a className="brand" href="#" aria-label="ГИСОГД — главный экран" title="ГИСОГД — главный экран" onClick={e=>{e.preventDefault();newChat()}}><span className="brand-icon"><Layers size={26}/></span><span>ГИСОГД<span className="brand-sub">ПОМОЩНИК</span></span></a>
  </div>
  <button className="new-chat" aria-label="Новый чат" title="Новый чат" onClick={newChat}><Plus size={19}/><span className="sidebar-label">Новый чат</span></button>
  {chats.length>0&&<label className="history-search"><Search size={15}/><input aria-label="Поиск по чатам" placeholder="Найти чат" value={filter} onChange={e=>setFilter(e.target.value)}/></label>}
  <nav className="history" aria-label="История чатов">{chats.filter(c=>c.title.toLowerCase().includes(filter.toLowerCase())).map(c=><div className={'history-row '+(active===c.id?'selected':'')} key={c.id}><button aria-label={c.title} title={c.title} onClick={()=>{setActive(c.id);setDraft('');clearAttachment();setMobile(false)}}><MessageSquare size={16}/><span className="sidebar-label">{c.title}</span></button><button className="delete-chat" aria-label={'Удалить чат '+c.title} onClick={()=>{setChats(cs=>cs.filter(x=>x.id!==c.id));if(active===c.id)setActive(null)}}><Trash2 size={14}/></button></div>)}{!chats.length&&<p className="history-empty">Здесь появятся ваши чаты.<br/>Начните с первого вопроса.</p>}</nav>
  <div className="sidebar-bottom">
   <a className="doc-link" aria-label="Руководство пользователя" title="Руководство пользователя" href="https://help.gemsdev.ru/user/" target="_blank" rel="noreferrer"><BookOpen size={18}/><span className="sidebar-label">Руководство пользователя<small>help.gemsdev.ru</small></span><ArrowUpRight className="sidebar-label" size={15}/></a>
   <div className="sidebar-controls">
    <button className="settings-link theme-toggle" role="switch" aria-checked={theme==='dark'} aria-label="Тёмная тема" title={theme==='dark'?'Включить светлую тему':'Включить тёмную тему'} onClick={toggleTheme}>{theme==='dark'?<Sun size={18}/>:<Moon size={18}/>}<span className="sidebar-label">{theme==='dark'?'Светлая тема':'Тёмная тема'}</span></button>
    <button className="settings-link" aria-label="Настройки" title="Настройки" onClick={()=>{setSettings(true);setMobile(false)}}><Settings size={18}/><span className="sidebar-label">Настройки</span></button>
   </div>
  </div>
  <div className="sidebar-edge" aria-hidden="true" onClick={toggleSidebar}/>
 </aside>
 <main className={hasMessages ? "chat-started" : undefined}>
  <button className="icon-button mobile-menu floating-menu" aria-label="Открыть меню" onClick={()=>setMobile(true)}><Menu size={20}/></button>
  <div className="chat-stage">
   <div className="conversation welcome-mode" aria-hidden={hasMessages}>
    <section className="welcome"><div className="welcome-emblem"><BookOpen size={32} strokeWidth={1.6}/><span className="emblem-spark" aria-hidden="true">+</span></div><h1>Разберёмся в ГИСОГД</h1><p className="welcome-description">Задайте вопрос о работе в системе.<br/>Найдём нужную инструкцию в руководстве пользователя.</p><p className="welcome-privacy">История хранится в этом браузере. Скриншоты доступны до перезагрузки страницы.</p></section>
   </div>
   {hasMessages && <div ref={conversation} className="conversation chat-scroll">
    <div className="messages">{chat!.messages.map(m=><section className="turn" key={m.id}><div className="question"><span>Вы</span>{m.question&&<div className="question-message"><CopyButton text={m.question} label="Скопировать сообщение"/><QuestionText text={m.question}/></div>}{m.attachments?.length?<div className="sent-attachment">{thumbnails(m.attachments)}</div>:(m.attachmentNames?.length||m.attachmentName)?<small>Вложения недоступны после перезагрузки</small>:null}</div><div className="response"><div className="response-title"><span className="mini-emblem"><BookOpen size={17}/></span>{m.mode==='documentation'?'Материалы документации':'Помощник ГИСОГД'}</div>{pending?.id===m.id&&!m.answer?<AnswerLoading pattern={pending.pattern}/>:m.error?<>{m.answer&&<ModelAnswer onOpenImage={setViewedImage} message={m}/>}<div className="error" role="alert">{m.error}</div></>:m.answer!==undefined?<ModelAnswer onOpenImage={setViewedImage} message={m}/>:<ModelAnswer onOpenImage={setViewedImage} message={{...m,answer:m.results.length?'Найдены разделы документации.':'В текущем индексе ничего не найдено. Попробуйте другое название функции.'}}/>}{<AnswerActions message={m} retry={m.id===chat!.messages.at(-1)?.id?()=>send(m.question,m):undefined} disabled={busy||readingImage}/>}</div></section>)}</div>
   </div>}
  </div>
  <div className="composer-wrap">
   <div className="model-notice-wrap" aria-hidden={hasMessages}>
    <div className="model-notice-inner">
     <div className="model-notice" role="status">{online===false?<span className="unavailable">Сервер недоступен</span>:['unavailable','unconfigured'].includes(modelState)?<><span className="unavailable">Модель недоступна</span>{' · Поиск по документации'}{indexNotice(publicIndex)?' · '+indexNotice(publicIndex):''}</>:indexNotice(publicIndex)||'Qwen · Ответы по документации'}</div>
    </div>
   </div>
   {attachmentError&&<p className="error" role="alert">{attachmentError}</p>}{(attachments.length>0||readingImage)&&<div className="attachment-preview">{thumbnails(attachments,true)}{readingImage&&<span className="attachment-thumbnail" role="status" aria-label="Загружаем скриншот"><ImageIcon size={16}/></span>}</div>}<form className="composer" onPaste={pasteAttachment} onSubmit={e=>{e.preventDefault();send()}}><QuestionInput ref={input} showExamples={!hasMessages} aria-label="Вопрос по документации" maxLength={4000} rows={2} value={draft} onChange={e=>setDraft(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();send()}}}/><div className="composer-actions"><input ref={fileInput} className="file-input" type="file" multiple accept="image/png,image/jpeg,image/webp" aria-label="Скриншот" onChange={e=>{void attach(Array.from(e.target.files??[]));e.target.value=''}}/><button type="button" className="attachment-button" aria-label="Прикрепить скриншот" title={readingImage?'Читаем файл…':'Прикрепить скриншот (или Ctrl+V в поле вопроса)'} disabled={busy||readingImage} onClick={()=>fileInput.current?.click()}>{readingImage?<RefreshCw size={19}/>:<Paperclip size={19}/>}</button><button className="send" aria-label="Отправить вопрос" disabled={(!draft.trim()&&!attachments.length)||busy||readingImage}><ArrowUp size={21}/></button></div></form>{storageError&&<p className="error" role="alert">История не сохранена: хранилище браузера заполнено.</p>}</div>
 </main>
 {viewedImage&&<ImageViewer image={viewedImage} onClose={()=>setViewedImage(null)}/>}
 <dialog ref={dialog} className="settings-dialog" onCancel={event=>{event.preventDefault();closeSettings()}} onClick={event=>{if(event.target===event.currentTarget)closeSettings()}} aria-labelledby="settings-title"><div className="modal-header"><div><span className="eyebrow">ПАРАМЕТРЫ ПОМОЩНИКА</span><h2 id="settings-title">Настройки</h2></div><button className="icon-button" aria-label="Закрыть настройки" onClick={closeSettings}><X size={21}/></button></div><div className="modal-content">
 <section aria-labelledby="model-settings-title"><h3 id="model-settings-title">Модель</h3>
 <label className="field-label" htmlFor="model-effort">Уровень рассуждений</label>
 <select id="model-effort" className="effort-select" value={effort} onChange={e=>setEffort(e.target.value as Effort)}>
  <option value="">По умолчанию{defaultEffort?` (${defaultEffort})`:''}</option>{effortOptions.map(value=><option key={value} value={value}>{value}</option>)}
 </select><p className="small muted">Выбор сохраняется в этом браузере. Более высокий уровень может увеличить время ответа.</p>
 <button className="secondary" disabled={testBusy} onClick={testConnection}><RefreshCw size={16}/>{testBusy?'Проверяем подключение…':'Проверить подключение'}</button>
 {testResult&&<p className="connection-result" role="status">{testResult}</p>}{testError&&<p className="error" role="alert">{testError}</p>}
 </section><hr/><h3>Администрирование</h3><p className="muted">Войдите для управления индексом документации.</p>
 {!adminSession&&<form onSubmit={e=>{
  e.preventDefault();
  const auth=token.trim();
  if(auth&&!adminBusy)void refresh(auth,true);
 }}>
  <label className="field-label" htmlFor="admin-token">Токен администратора</label>
  <div className="token-row">
   <input id="admin-token" type="password" autoComplete="off" value={token} onChange={e=>{adminEpoch.current++;setToken(e.target.value);setStatus(null);setAdminError('');setAdminBusy(false)}}/>
   <button type="submit" className="secondary" disabled={!token.trim()||adminBusy}>{adminBusy?'Входим…':'Войти'}</button>
  </div>
  <p className="small muted">Токен хранится только в памяти и очищается при закрытии настроек.</p>
 </form>}{adminError&&<div className="error" role="alert">{adminError}</div>}{status&&adminSession&&<><div className="index-status"><div><span>Состояние</span><strong>{{idle:'Ожидание',running:'Идёт индексация',completed:'Обновлено',partial:'Частичный обход',failed:'Ошибка',completed_with_errors:'Есть ошибки',interrupted:'Обход прерван',cancelled:'Остановлено'}[status.state]||status.state}</strong></div><div><span>Страниц / разделов</span><strong>{status.pages} / {status.chunks}</strong></div><div><span>Последнее полное обновление</span><strong>{date(status.last_success_at)}</strong></div><div><span>Следующее по расписанию</span><strong>{status.schedule.enabled?date(status.schedule.next_run_at):'Отключено'}</strong></div></div>{status.progress&&<p className="progress-line" role="status">Проверено страниц: {status.progress.checked} · обновлено: {status.progress.updated}</p>}{status.error&&<p className="error">{status.error}</p>}{!!status.result?.errors?.length&&<p className="error">Ошибок при обходе: {status.result.errors.length}</p>}<div className="index-buttons"><button className="primary" disabled={adminBusy||status.state==='running'} onClick={()=>runIndex()}><RefreshCw size={16}/>Обновить индекс</button><button className="secondary" disabled={adminBusy||status.state==='running'} onClick={()=>runIndex(5)}>Проверить 5 страниц</button></div><div className="info-box"><CircleHelp size={18}/><span>Полный обход может занять время. Чат остаётся доступен во время обновления.</span></div></>}</div></dialog>
 </div>
}
const root=document.getElementById('root');
if(root)createRoot(root).render(<App/>);
