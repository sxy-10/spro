import { useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../lib/config';
import { getAccessToken } from '../lib/session';
import { renewToken } from '../lib/http';
import { Icon } from './Icon';

interface FileItem {
  key:string;
  file:File;
  receivedId?:string;
  progress:number;
  failed?:boolean;
}

function ImageThumbnail({file}:{file:File}) {
  const [src,setSrc]=useState('');
  useEffect(()=>{
    const url=URL.createObjectURL(file);
    setSrc(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  return src ? <img src={src} alt="" width={36} height={36} style={{objectFit:'cover',verticalAlign:'middle'}}/> : null;
}
const fileTypes: Record<string,string> = {
  jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp', pdf:'application/pdf', txt:'text/plain'
};

function upload(file:File, progress:(n:number)=>void, signal:AbortSignal, retry=true):Promise<string> {
  return new Promise((resolve,reject)=>{
    if(signal.aborted) { reject(new Error('上传已取消')); return; }
    const token=getAccessToken();
    if (!token) { reject(new Error('登录后可上传附件')); return; }
    const xhr=new XMLHttpRequest();
    const cancel=()=>xhr.abort();
    signal.addEventListener('abort',cancel,{once:true});
    const form=new FormData();
    form.append('files',file);
    xhr.open('POST',`${API_BASE_URL}/ai/attachments`);
    xhr.setRequestHeader('Authorization',`Bearer ${token}`);
    xhr.responseType='json';
    xhr.timeout=30000;
    xhr.upload.onprogress=event=>{if(event.lengthComputable)progress(Math.round(event.loaded/event.total*100));};
    xhr.onloadend=()=>signal.removeEventListener('abort',cancel);
    xhr.onload=()=>{
      const result=xhr.response;
      const id=result?.data?.attachments?.[0]?.attachment_id;
      if(xhr.status===201 && id) resolve(id);
      else if(xhr.status===401 && retry) {
        void renewToken().then(renewed => {
          if(renewed) return upload(file, progress, signal, false);
          throw new Error('登录已过期，请重新登录后再上传。');
        }).then(resolve,reject);
      }
      else reject(new Error(result?.message || '附件上传失败'));
    };
    xhr.onerror=xhr.ontimeout=xhr.onabort=()=>reject(new Error('附件上传中断'));
    xhr.send(form);
  });
}

interface Props {
  value:string;
  setValue:(value:string)=>void;
  loading:boolean;
  loggedIn:boolean;
  onStop:()=>void;
  onSend:(text:string,attachments:string[],attachmentNames:string[])=>Promise<boolean>;
  onOpenLogin?:()=>void;
}

export function ChatComposer({value,setValue,loading,loggedIn,onStop,onSend,onOpenLogin}:Props) {
  const [files,setFiles]=useState<FileItem[]>([]);
  const [feedback,setFeedback]=useState('');
  const [sendFailed,setSendFailed]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  const textarea=useRef<HTMLTextAreaElement>(null);
  const requests=useRef(new Map<string, AbortController>());
  const sendLock=useRef(false);
  useEffect(()=>{
    const active=requests.current;
    return ()=>{for(const controller of active.values())controller.abort();active.clear();};
  },[]);
  useEffect(()=>{
    if (!textarea.current) return;
    const field=textarea.current;
    field.style.height='auto';
    field.style.height=Math.min(field.scrollHeight,112)+'px';
  },[value]);

  async function startUpload(item:FileItem) {
    if(requests.current.has(item.key)) return;
    const controller=new AbortController();
    requests.current.set(item.key,controller);
    const update=(data:Partial<FileItem>)=>setFiles(prev=>prev.map(row=>row.key===item.key ? {...row,...data} : row));
    update({failed:false,progress:0});
    try {update({receivedId:await upload(item.file,progress=>update({progress}),controller.signal),progress:100});}
    catch(error){if(!controller.signal.aborted){update({failed:true});setFeedback(error instanceof Error ? error.message : '上传失败');}}
    finally {requests.current.delete(item.key);}
  }

  function addFiles(selected:FileList|null) {
    if (!selected?.length) return;
    const incoming=Array.from(selected).map(file=>{
      const type = fileTypes[file.name.split('.').pop()?.toLowerCase() ?? ''];
      return type && (!file.type || file.type==='application/octet-stream')
        ? new File([file],file.name,{type,lastModified:file.lastModified}) : file;
    });
    if (incoming.length+files.length>3) {setFeedback('最多添加 3 个附件');return;}
    if (incoming.some(file=>!Object.values(fileTypes).includes(file.type) || file.size>5*1024*1024 || !file.size)) {
      setFeedback('请选择不超过 5 MB 的 JPG、PNG、WebP、PDF 或 TXT');return;
    }
    const next=incoming.map(file=>({key:crypto.randomUUID(),file,progress:0}));
    setFeedback('');
    setFiles(prev=>[...prev,...next]);
    next.forEach(item=>void startUpload(item));
  }

  const canSend=(value.trim().length>0 || files.length>0) && !files.some(file=>!file.receivedId);
  async function send() {
    if (loading || !canSend || sendLock.current) return;
    sendLock.current=true;
    setSendFailed(false);setFeedback('');
    const draft=value;
    setValue('');
    try {
      if (await onSend(draft.trim() || '请帮我查看这些附件，整理其中的出游信息。',
        files.map(file=>file.receivedId!),files.map(file=>file.file.name))) setFiles([]);
      else {setValue(draft);setSendFailed(true);}
    } finally {sendLock.current=false;}
  }

  return <div className="chat-input-sticky-bottom">
    {files.length>0 && <ul className="chat-attachment-list" aria-label="已选附件">{files.map(item=><li key={item.key}>
      {item.file.type.startsWith('image/') && <ImageThumbnail file={item.file}/>}
      <span>{item.file.name}</span>{' '}
      {item.receivedId ? '已上传' : item.failed ? '上传失败' : <progress max={100} value={item.progress} />}
      {item.failed && <button type="button" disabled={loading} onClick={()=>void startUpload(item)}>重试上传</button>}
      <button type="button" disabled={loading} aria-label={`移除 ${item.file.name}`} onClick={()=>{
        requests.current.get(item.key)?.abort();
        setFiles(prev=>prev.filter(file=>file.key!==item.key));setFeedback('');
      }}>移除</button>
    </li>)}</ul>}
    {files.some(item=>item.file.type.startsWith('image/')) && <p className="chat-attachment-hint">图片可随消息上传，助手目前只能读取 TXT 和有文字的 PDF。</p>}
    {feedback && <p role="status">{feedback}</p>}
    {sendFailed && <p role="status">草稿已保留。 <button type="button" disabled={!canSend || loading} onClick={()=>void send()}>重试</button>
      <button type="button" onClick={()=>void navigator.clipboard.writeText(value).then(()=>setFeedback('已复制草稿'),()=>setFeedback('复制失败'))}>复制</button></p>}
    <form className="input-control-row" onSubmit={e=>{e.preventDefault();void send();}}>
      <input hidden ref={input} type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf,text/plain,.txt" onChange={e=>{addFiles(e.target.files);e.target.value='';}}/>
      <button type="button" className="btn-input-addon" disabled={loading} aria-label="添加附件" onClick={()=>{
        if (loggedIn) input.current?.click();
        else if (onOpenLogin) onOpenLogin();
        else setFeedback('登录后可上传附件');
      }}>
        <Icon name="plus" size={18}/>
      </button>
      <div className="input-field-wrapper">
        <textarea ref={textarea} rows={1} maxLength={2000} className="chat-text-input" aria-label="聊天消息"
          style={{resize:'none',maxHeight:112}} value={value} disabled={loading}
          onChange={e=>setValue(e.target.value)} placeholder="输入旅行需求"
          onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void send();}}}/>
      </div>
      {loading ? <button type="button" className="btn-chat-send" onClick={onStop}>停止</button>
        : <button type="submit" className="btn-chat-send" disabled={!canSend}><Icon name="send" size={15}/> 发送</button>}
    </form>
    <div className="chat-disclaimer-text">{value.length}/2000{!loggedIn && ' · 游客会话仅保存在当前设备'}</div>
  </div>;
}
