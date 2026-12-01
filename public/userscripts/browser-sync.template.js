(()=>{
 'use strict';
 const W=typeof unsafeWindow!=='undefined'?unsafeWindow:window;
 const BRIDGE=__BRIDGE_ORIGIN__,KEY='ai-bridge-local-login';let busy=false;
 const get=()=>{try{const value=JSON.parse(GM_getValue(KEY,'null'));if(!value||value.origin!==BRIDGE||!Number.isFinite(value.expires)||value.expires<Date.now()){GM_deleteValue(KEY);return null;}return value;}catch{return null;}};
 if(location.origin===BRIDGE){
  document.documentElement.dataset.aiBridgeSyncReady='1';
  addEventListener('message',event=>{if((event.source!==W&&event.source!==window)||event.origin!==BRIDGE||event.data?.type!=='AI_BRIDGE_LOCAL_LOGIN')return;const v=event.data.job;
   if(!v||v.origin!==BRIDGE||!['aist','robin'].includes(v.target)||!/^[-a-f0-9]{36}$/.test(v.id)||!/^[A-Za-z0-9_-]{43}$/.test(v.token)||!Number.isFinite(Date.parse(v.expires_at))||Date.parse(v.expires_at)<Date.now()||Date.parse(v.expires_at)>Date.now()+910000)return;
   GM_setValue(KEY,JSON.stringify({id:v.id,token:v.token,target:v.target,label:String(v.account_label||'').slice(0,254),origin:BRIDGE,expires:Date.parse(v.expires_at)}));W.postMessage({type:'AI_BRIDGE_LOCAL_LOGIN_READY',id:v.id},BRIDGE);
  });return;
 }
 if(!['aistudio.google.com','accounts.google.com','alkalimakersuite-pa.clients6.google.com'].includes(location.hostname))return;
 function list(details){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('cookie_api')),5000);const done=(rows,error)=>{clearTimeout(timer);error?reject(Error('cookie_api')):resolve(Array.isArray(rows)?rows:[]);};try{if(typeof GM_cookie!=='undefined'&&typeof GM_cookie.list==='function')GM_cookie.list(details,done);else if(typeof GM!=='undefined'&&typeof GM.cookie?.list==='function')Promise.resolve(GM.cookie.list(details)).then(v=>done(v),()=>done([],true));else done([],true);}catch{done([],true);}});}
 const domainAllowed=d=>{d=String(d||'').replace(/^\./,'').toLowerCase();return d==='google.com'||d.endsWith('.google.com');};
 function upload(job,payload){return new Promise((resolve,reject)=>{const xhr=typeof GM_xmlhttpRequest==='function'?GM_xmlhttpRequest:typeof GM!=='undefined'?GM.xmlHttpRequest:null;if(!xhr)return reject(Error('request_api'));xhr({method:'POST',url:BRIDGE+'/api/browser-sync/'+job.id+'/deliver',headers:{'content-type':'application/json',authorization:'Bearer '+job.token},data:JSON.stringify(payload),timeout:30000,anonymous:false,onload:r=>{if(r.status===202){try{if(JSON.parse(r.responseText).accepted)return resolve();}catch{}}reject(Error(r.status===401||r.status===403?'pair_expired':'server_rejected'));},onerror:()=>reject(Error('network')),ontimeout:()=>reject(Error('network'))});});}
 // ASVS 1.2.1/1.2.2: render labels as text; account navigation stays on fixed Google HTTPS origins.
 const host=document.createElement('div');host.style.cssText='position:fixed;right:12px;bottom:12px;z-index:2147483646;max-width:calc(100vw - 24px)';const shadow=host.attachShadow({mode:'closed'});
 const style=document.createElement('style');style.textContent=':host{all:initial}[hidden]{display:none!important}section{box-sizing:border-box;width:304px;max-width:calc(100vw - 24px);max-height:calc(100dvh - 80px);overflow:auto;padding:12px;margin-bottom:8px;background:#fff;color:#16221c;border:1px solid #cddbd2;border-radius:10px;box-shadow:0 4px 24px #0002;font:13px/1.5 system-ui,sans-serif}header,.account{display:flex;align-items:center;gap:8px}header strong{flex:1}p{margin:8px 0;overflow-wrap:anywhere}button,input{box-sizing:border-box;font:13px/1.5 system-ui,sans-serif;border-radius:6px;padding:7px 10px;border:1px solid #abc6b7}button{background:#147454;color:#fff;cursor:pointer}button:disabled{opacity:.55;cursor:wait}button:focus-visible,input:focus-visible{outline:2px solid #147454;outline-offset:3px}.secondary{background:#fff;color:#264c3b}.account input{width:64px;min-width:0}small{display:block;color:#52675a}#launcher{display:block;margin-left:auto;box-shadow:0 2px 8px #0002}';
 const el=(tag,text)=>{const n=document.createElement(tag);if(text)n.textContent=text;return n;};
 const box=el('section'),header=el('header'),title=el('strong'),close=el('button','收起'),dest=el('p'),label=el('p'),status=el('p'),button=el('button','登录完成，同步'),help=el('small'),launcher=el('button','AI Bridge'),account=el('div'),indexLabel=el('label','Google 账号序号'),index=el('input'),switcher=el('button','切换账号'),fillAccount=el('button','输入账号'),accountHelp=el('p');
 box.id='ai-bridge-sync-panel';launcher.id='launcher';launcher.setAttribute('aria-controls',box.id);close.type=button.type=launcher.type=switcher.type='button';close.className=switcher.className='secondary';index.type='number';index.min='0';index.max='99';index.step='1';index.id='google-account-index';indexLabel.htmlFor=index.id;account.className='account';account.append(indexLabel,index,switcher);header.append(title,close);box.append(header,dest,label,account,accountHelp,status,button,help);shadow.append(style,box,launcher);
 fillAccount.type='button';fillAccount.className='secondary';fillAccount.hidden=true;
 account.style.flexWrap='wrap';account.append(fillAccount);status.setAttribute('role','status');
 help.textContent='只发往你的 AI Bridge。需允许 Cookie API 读取 HttpOnly。提交后服务端会读取模型目录并进行一次最小生成测试。';
 // Persist presentation only; never persist cookies, account indexes or identities here.
 const UI_KEY='ai-bridge-sync-expanded';let expanded=GM_getValue(UI_KEY,false)===true;
 function expand(value){expanded=value;GM_setValue(UI_KEY,value);box.hidden=!value;launcher.setAttribute('aria-expanded',String(value));launcher.textContent=value?'AI Bridge · 收起':'AI Bridge · 同步';}
 launcher.onclick=()=>{expand(!expanded);if(expanded)close.focus();};close.onclick=()=>{expand(false);launcher.focus();};box.addEventListener('keydown',e=>{if(e.key==='Escape'){expand(false);launcher.focus();}});expand(expanded);
 const currentIndex=()=>location.pathname.match(/\/u\/(\d+)\//)?.[1]||new URL(location.href).searchParams.get('authuser')||'0';
 const googleAccountsOrigin='https://accounts.google.com';
 fillAccount.onclick=()=>{
  if(busy)return;
  const job=get();
  if(!job){status.textContent='配对已失效，请回管理页重新点击本机登录。';return;}
  if(job.target!=='robin'||location.origin!==googleAccountsOrigin)return;
  // ASVS 2.2.1: use the paired email only, and only in Google's visible identifier input.
  if(typeof job.label!=='string'||job.label.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(job.label)){
   status.textContent='同步目标缺少有效邮箱，请回管理页重新发起登录。';return;
  }
  // Google EmbeddedSetup can render its email identifier as type="text".
  const field=[...document.querySelectorAll('input#identifierId, input[name="identifier"]')]
   .find(input=>['text','email'].includes(input.type)&&!input.disabled&&!input.readOnly&&input.getClientRects().length&&getComputedStyle(input).visibility==='visible');
  if(!field){status.textContent='请先在 Google 打开邮箱输入页，再点击「输入账号」。';return;}
  field.focus();
  field.value=job.label;
  field.dispatchEvent(new Event('input',{bubbles:true}));
  field.dispatchEvent(new Event('change',{bubbles:true}));
  status.textContent='已填写同步目标邮箱，请在 Google 页面继续。';
 };
 switcher.onclick=()=>{if(busy)return;const job=get();if(!job)return;if(job.target==='aist'){const value=index.value.trim();if(!/^\d{1,2}$/.test(value)){status.textContent='请输入 0–99 的账号序号。';return;}const next=new URL('https://aistudio.google.com/u/'+Number(value)+'/prompts/new_chat');next.searchParams.set('temporary','true');location.assign(next.href);}else{const next=new URL('https://accounts.google.com/AccountChooser');const here=new URL(location.href);if(here.hostname!=='accounts.google.com'){status.textContent='请从管理页重新打开 Robin 官方授权页面。';return;}next.searchParams.set('continue',here.href);location.assign(next.href);}};
 async function sync(){if(busy)return;const job=get();if(!job){status.textContent='配对已失效，请回管理页重新点击本机登录。';return;}if(job.target==='aist'&&location.hostname!=='aistudio.google.com'){status.textContent='请先进入 AI Studio 页面，再同步。';return;}if(job.target==='robin'&&location.hostname!=='accounts.google.com'){status.textContent='请在 Google EmbeddedSetup 登录授权页面同步。';return;}
  busy=true;button.disabled=true;switcher.disabled=true;fillAccount.disabled=true;index.disabled=true;status.textContent='正在读取并同步，请稍候…';let payload;
  try{
   if(job.target==='robin'){
    const queries=await Promise.allSettled([list({url:location.origin+location.pathname,name:'oauth_token'}),list({domain:'accounts.google.com',name:'oauth_token'}),list({domain:'.google.com',name:'oauth_token'})]);const rows=queries.flatMap(r=>r.status==='fulfilled'?r.value:[]);const c=rows.find(c=>c.name==='oauth_token'&&c.value&&domainAllowed(c.domain));if(!c)throw Error('missing_oauth');let token=c.value;try{token=decodeURIComponent(token);}catch{}payload={oauth_token:token};
   }else{
    const queries=await Promise.allSettled([list({url:'https://aistudio.google.com/'}),list({url:'https://alkalimakersuite-pa.clients6.google.com/'}),list({domain:'.google.com'}),list({domain:'accounts.google.com'})]);if(queries.every(r=>r.status==='rejected'))throw Error('cookie_api');const cookies=new Map();for(const r of queries)if(r.status==='fulfilled')for(const c of r.value)if(domainAllowed(c.domain)&&c.name!=='oauth_token')cookies.set(c.domain+'\n'+c.path+'\n'+c.name,{name:c.name,value:c.value,domain:c.domain,path:c.path||'/',secure:!!c.secure,httpOnly:!!c.httpOnly,sameSite:c.sameSite,expires:c.expirationDate??c.expires});
    const rows=[...cookies.values()];if(!rows.some(c=>['SID','__Secure-1PSID','__Secure-3PSID'].includes(c.name)&&c.value)||!rows.some(c=>['SAPISID','__Secure-1PAPISID','__Secure-3PAPISID'].includes(c.name)&&c.value))throw Error('incomplete_cookies');const index=location.pathname.match(/\/u\/(\d+)\//)?.[1]||new URL(location.href).searchParams.get('authuser')||'0';payload={cookies:rows,authuser:/^\d{1,2}$/.test(index)?Number(index):0};
   }
   if(get()?.id!==job.id)throw Error('pair_expired');await upload(job,payload);GM_deleteValue(KEY);status.textContent='已安全提交。请返回管理页查看结果；服务端将读取目录并进行一次最小模型测试。';button.hidden=true;
  }catch(error){status.textContent=({cookie_api:'当前脚本管理器不能读取 Cookie，请使用支持 HttpOnly 的 Tampermonkey Beta 并检查 Cookie API 权限。',missing_oauth:'尚未取得 oauth_token；请完成 Google 授权并同意后再同步。',incomplete_cookies:'缺少完整会话 Cookie，请启用 Cookie API 的 HttpOnly 访问权限。',pair_expired:'管理会话或配对已失效，请回管理页重新点击本机登录。',network:'同步连接失败，请先在管理页完成 SSO 登录，并确认可以访问服务。',server_rejected:'服务器未接受同步，请回管理页检查状态或重新配对。',request_api:'脚本管理器不支持跨站同步请求。'})[error.message]||'同步未完成，请返回管理页重新配对。';}
  finally{payload=null;busy=false;button.disabled=false;switcher.disabled=false;fillAccount.disabled=false;index.disabled=false;}
 }
 button.onclick=sync;GM_registerMenuCommand('同步到 AI Bridge',sync);
 function render(){const job=get();if(!job)return;title.textContent='AI Bridge · '+(job.target==='aist'?'AIST':'Robin')+' 本机登录';dest.textContent='同步至：'+BRIDGE;label.textContent='同步目标：'+job.label;index.value=currentIndex();index.hidden=indexLabel.hidden=job.target!=='aist';fillAccount.hidden=job.target!=='robin'||location.origin!==googleAccountsOrigin;accountHelp.textContent=job.target==='aist'?'序号 0 为第一个 Google 账号。切换会打开该账号的临时对话页；同步目标保持不变，请确认账号一致。':'使用 Google 官方账号选择器切换；同步目标保持不变。';if(!host.isConnected)document.documentElement.append(host);}
 render();new MutationObserver(()=>{if(!host.isConnected)render();}).observe(document.documentElement,{childList:true});
})();
