import {el,fmtDate} from '../core.mjs';
import {googleBackendEnabled} from './account-directory.mjs';
const backendNames={aist:'AI Studio',robin:'Robin',agy:'Antigravity CLI'};
const robinPhaseNames={authorization:'授权 / 访问令牌',catalog:'读取模型目录',generation:'生成',cleanup:'清理会话'};
const reauthCodes=new Set(['backend_auth_required','google_auth_invalid_grant','google_auth_bad_authentication','google_auth_needs_browser','google_auth_captcha','google_auth_terms_required']);
const robinQuotaWindows=[['five_hour','5 小时共享额度'],['weekly','每周共享额度']];
const percent=new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1});

function robinQuotaPanel(load){
 const section=el('section','','robin-quota');
 section.setAttribute('aria-label','Robin 额度');
 const header=el('div','','robin-quota-header'),button=el('button','查询额度','secondary small');
 button.type='button';header.append(el('strong','Robin 额度'),button);
 const status=el('p','','feedback');status.setAttribute('role','status');
 const result=el('div','','robin-quota-result');result.hidden=true;
 button.onclick=async()=>{
  button.disabled=true;status.className='feedback';status.textContent='正在查询额度…';
  try{
   const snapshot=await load();
   const windows=snapshot.windows||[];
   const cards=el('div','','robin-quota-grid');
   for(const [type,label] of robinQuotaWindows){
    const matches=windows.filter(window=>window.type===type);
    for(const window of matches.length?matches:[null]){
     const row=el('div','','robin-quota-window');
     const fraction=window?.remaining_fraction,known=Number.isFinite(fraction)&&fraction>=0&&fraction<=1;
     const title=el('div','','quota-label');title.append(el('span',label),el('strong',known?'剩余 '+percent.format(fraction):'未提供'));
     row.append(title);
     if(window?.label)row.append(el('small',window.label));
     if(known){
      const progress=el('progress');progress.max=1;progress.value=fraction;
      progress.setAttribute('aria-label',[label,window.label,'剩余'].filter(Boolean).join(' '));row.append(progress);
     }
     if(window?.refresh_at)row.append(el('small','窗口更新 '+fmtDate(window.refresh_at)));
     cards.append(row);
    }
   }
   result.replaceChildren(cards,el('small','查询时间 '+fmtDate(snapshot.checked_at),'robin-quota-time'));
   result.hidden=false;status.textContent='';button.textContent='刷新额度';
  }catch(error){
   status.className='feedback error';status.textContent=error.message+(result.hidden?'':'（仍显示上次查询结果）');
  }finally{button.disabled=false;}
 };
 section.append(header,status,result);
 return section;
}

function robinTermsPanel({preview,accept},identity){
 const section=el('section','','robin-terms');section.setAttribute('aria-label','Robin 服务条款');
 const header=el('div','','robin-quota-header'),view=el('button','查看条款','secondary small');
 view.type='button';header.append(el('strong','Gemini 服务条款'),view);
 const status=el('p','','feedback');status.setAttribute('role','status');
 const details=el('div','','robin-terms-preview');details.hidden=true;
 view.onclick=async()=>{
  view.disabled=true;details.hidden=true;details.replaceChildren();
  status.className='feedback';status.textContent='正在读取 Google 条款版本…';
  try{
   const snapshot=await preview(),original=new URL(snapshot.url);
   if(original.protocol!=='https:'||original.username||original.password)throw Error('未取得可安全打开的条款原文链接');
   const link=el('a','打开条款原文');link.href=original.href;link.target='_blank';link.rel='noopener noreferrer';
   const version=el('p','版本 '+snapshot.version+' · 可确认至 '+fmtDate(snapshot.expires_at));
   const controls=el('div','','backend-card-controls'),confirm=el('button','我同意，提交确认','small'),cancel=el('button','取消','secondary small');
   confirm.type=cancel.type='button';controls.append(confirm,cancel);
   details.append(el('p',identity),version,link,controls);details.hidden=false;status.textContent='';link.focus();
   const reset=()=>{details.hidden=true;details.replaceChildren();view.disabled=false;view.focus();};
   cancel.onclick=()=>{status.textContent='';reset();};
   confirm.onclick=async()=>{
    confirm.disabled=cancel.disabled=true;status.textContent='正在提交条款确认…';
    try{
     const receipt=await accept({preview_id:snapshot.preview_id,version:snapshot.version,confirmed:true});
     status.textContent='Google 已确认版本 '+receipt.version+'。如需恢复调用，请继续处理清理并校验。';
    }catch(error){status.className='feedback error';status.textContent=error.message;}
    finally{reset();}
   };
  }catch(error){status.className='feedback error';status.textContent=error.message;view.disabled=false;}
 };
 section.append(header,status,details);return section;
}
export function appendRobinDiagnostic(container,failure){
 const diagnostic=failure?.diagnostic;
 if(!diagnostic)return;
 const stage=robinPhaseNames[diagnostic.phase];
 const summary=[stage,diagnostic.rpc,Number.isInteger(diagnostic.grpc_status)?'gRPC '+diagnostic.grpc_status:null].filter(Boolean).join(' · ');
 const details=el('div','','robin-diagnostic');
 if(summary)details.append(el('strong',summary));
 if(diagnostic.reason)details.append(el('p',diagnostic.reason));
 else if(diagnostic.grpc_status===9)details.append(el('p','上游返回前置条件未满足，暂无可确认的具体原因。'));
 if(failure.checked_at)details.append(el('small',fmtDate(failure.checked_at)));
 container.append(details);
}
// ASVS 1.2.1: account names and upstream messages are text, never HTML.
export function createAccountActions({account,onOpen,onError,loadRobinQuota,robinTerms,locked=false}){
 const groups=new Map(['aist','robin','agy','account'].map(id=>[id,[]]));
 function add(label,run,{backend='account',kind='secondary',danger=false}={}){
  const button=el('button',label,'secondary small'+(danger?' danger':''));button.type='button';button.disabled=locked&&!(backend==='agy'&&kind==='login');
  button.onclick=async()=>{if(button.disabled)return;button.disabled=true;try{await run();}catch(error){onError(error);}finally{if(button.isConnected)button.disabled=locked&&!(backend==='agy'&&kind==='login');}};
  groups.get(backend).push({button,kind,danger});return button;
 }
 function row(){
  const bar=el('div','','account-action-bar'),manage=el('button','管理后端','secondary small');manage.type='button';manage.setAttribute('aria-expanded','false');manage.setAttribute('aria-controls','detail-'+account.id);manage.onclick=onOpen;bar.append(manage);
  const menu=el('details','','account-record-actions'),summary=el('summary','账号操作');menu.append(summary);summary.setAttribute('aria-label',account.name+' 的账号操作');
  const list=el('div','','account-record-action-list');for(const action of groups.get('account'))list.append(action.button);menu.append(list);bar.append(menu);return{bar,manage};
 }
 function panel(statuses,onClose){
  const cell=el('td','','detail-cell account-management-cell');cell.colSpan=7;
  const heading=el('div','','backend-manager-heading'),close=el('button','收起','secondary small');close.type='button';close.onclick=onClose;heading.append(el('strong','后端管理'),close);
  const scroll=el('div','','backend-manager-scroll'),others=el('details','','backend-other-actions'),grid=el('div','','backend-manager-grid');
  others.append(el('summary','其他后端'),grid);
  const primary=groups.get('robin').length?'robin':'agy';
  for(const id of ['robin','aist','agy']){
   const actions=groups.get(id);if(!actions.length)continue;
   const state=statuses[id],card=el('section','','backend-account-card'),head=el('div','','backend-card-heading');card.setAttribute('aria-label',backendNames[id]+' 管理');
   head.append(el('h3',backendNames[id]),el('span',state.label,'backend-state '+state.tone));card.append(head);
   if(state.error){card.append(el('p',state.error,'backend-error-message status-error'));if(id==='robin')appendRobinDiagnostic(card,state.failure);}
   const controls=el('div','','backend-card-controls');
   const mainKind=state.loginRequired?'login':'verify';
   const available=actions.filter(action=>!action.danger),main=available.find(action=>action.kind===mainKind)||available[0];
   if(main&&id===primary){main.button.className='small';controls.append(main.button);}
   for(const action of available)if(action!==main||id!==primary)controls.append(action.button);
   card.append(controls);
   if(id==='robin'&&robinTerms)card.append(robinTermsPanel(robinTerms,account.identity||account.name));
   if(id==='robin'&&loadRobinQuota)card.append(robinQuotaPanel(loadRobinQuota));
   const dangerous=actions.filter(a=>a.danger);if(dangerous.length){const danger=el('details','','backend-danger-actions');danger.append(el('summary','删除授权'));danger.append(el('small','移除登录资料；账号与历史用量保留。'));for(const action of dangerous)danger.append(action.button);card.append(danger);}
   (id===primary?scroll:grid).append(card);
  }
  if(grid.children.length)scroll.append(others);
  cell.append(heading,scroll);return cell;
 }
 return{add,row,panel};
}
export function accountBackendStates(account){
 const result={};
 const native=account.native;
 result.agy=!native?{label:'未关联',tone:'muted'}:{label:({not_logged_in:'未登录',ready:native.enabled?'已启用':'已停用',account_suspended:'账号已停用',login_required:'需重新登录',generation_unverified:'待校验'})[native.status]||'待处理',tone:native.enabled&&native.status==='ready'?'status-ready':'muted'};
 for(const id of ['aist','robin']){const g=account.google,grant=g?.grants?.[id]||'not_authorized',enabled=googleBackendEnabled(g,id),verification=g?.verification?.[id];
  const verificationError=verification?.state==='failed'?verification:null,runtime=id==='robin'?g?.robin_error:null;
  const failure=runtime&&(!verificationError||Date.parse(runtime.checked_at)>=Date.parse(verificationError.checked_at))?runtime:verificationError;
  const error=failure?.message||null;
  const needsLogin=reauthCodes.has(failure?.code);
  if(id==='robin'&&grant==='needs_conversation_cleanup'){
   const legacyGate=failure?.code==='backend_auth_required'&&!failure.diagnostic;
   const retry=g.robin_cleanup_retry;
   const loginRequired=retry?.status==='auth'||(needsLogin&&!legacyGate);
   const labels={waiting:'等待自动清理',running:'正在自动清理',exhausted:'自动清理未完成',auth:'需重新登录'};
   const label=labels[retry?.status]||'会话清理待确认';
   const progress=[];
   if(Number.isInteger(retry?.attempts))progress.push('已重试 '+retry.attempts+' 次');
   if(retry?.status==='waiting'&&Number.isFinite(Date.parse(retry.next_at)))progress.push('下次重试 '+fmtDate(retry.next_at)+'（北京时间）');
   const detail=error&&!legacyGate?(failure===runtime?'最近请求：':'最近校验：')+error+'。':'';
   const next=loginRequired?'请更新 Robin 凭据后继续处理清理。':g.robin_cleanup_confirmation!==false?'请先在官方 Gemini 中检查旧会话，确认清理后再校验。':'校验会使用已有授权重试清理。';
   const active=retry?.status==='waiting'||retry?.status==='running';
   const hint=active?'自动清理并校验通过后恢复原启用状态。':next;
   result[id]={label,tone:active?'muted':'status-error',progress:progress.join(' · '),loginRequired,error:'已暂停调度。'+detail+hint,failure:legacyGate?null:failure};
   continue;
  }
  if(id==='robin'&&grant==='needs_attention'){
   result[id]={label:needsLogin?'需重新登录':'需处理',tone:'status-error',loginRequired:!failure||needsLogin,error:error||'请检查 Robin 凭据并重新校验。',failure};
   continue;
  }
  const showFailure=!!error&&(enabled||(id==='robin'&&failure===verificationError));
  const label=showFailure?(needsLogin?'需重新登录':failure===runtime?'最近调用失败':'校验失败'):grant==='not_authorized'?'未登录':!enabled?'已停用':({verified:'已启用',synced:'已同步 · 待校验',authenticated:'已授权 · 待校验',needs_attention:'需处理'})[grant]||'需处理';
  result[id]={label,tone:showFailure?'status-error':enabled&&grant==='verified'?'status-ready':'muted',error:showFailure?error:null,loginRequired:grant==='not_authorized'||(showFailure&&needsLogin),failure:showFailure?failure:null};
 }
 return result;
}
