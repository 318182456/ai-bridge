import {createAccountActions,accountBackendStates,appendRobinDiagnostic} from '../components/account-actions.mjs';
import {mountBrowserSync} from "../components/browser-sync.mjs";
import {accountDirectory,googleBackendAuthorized,googleBackendEnabled} from "../components/account-directory.mjs";
import {el,number as count,fmtDate,note} from "../core.mjs";
export function mount(ctx){
  const $=ctx.$,text=el,api=ctx.api,refresh=()=>ctx.refresh();
  let state=ctx.state,active=true,quotaLoop=false,resumed=false,shared=[],recent=null;
  const status=ctx.params.get('status');
  let scope=status?'all':sessionStorage.getItem('aiBridge.accountScope');
  const selected=new Set(),expanded=new Map(),panels=new Map(),loginPanels=new Map(),loginStates=new Map(),timers=new Set();
  const directory=()=>accountDirectory(state.accounts,shared);
  const localPanel=$("browserSyncPanel"),localLogin=mountBrowserSync(ctx,{onChange:refresh,onOpen:id=>{const a=directory().find(a=>a.google?.id===id);if(a){if(localPanel.parentElement===panels.get(a.id))return;feedbackRow(a.id,"本机浏览器登录").append(localPanel);}else{$("addAccountPanel").hidden=false;$("googleAddHost").append(localPanel);}}});
  const robinView=()=>scope==='robin';
  const robinAccount=a=>a.google&&(!googleBackendAuthorized(a.google,'aist')||
    (!!a.google.grants?.robin&&a.google.grants.robin!=='not_authorized')||!!a.google.usage?.robin?.requests);
  const columns=()=>robinView()?5:7;
  const enabled=a=>robinView()?googleBackendEnabled(a.google,'robin'):a.any_enabled;
  const needsAttention=a=>{
    const backends=accountBackendStates(a);
    const googleAttention=id=>{
      const grant=a.google?.grants?.[id];
      return ['needs_attention','needs_conversation_cleanup','synced','authenticated'].includes(grant)||!!backends[id].error;
    };
    if(robinView())return googleAttention('robin')||!a.google?.grants?.robin||a.google.grants.robin==='not_authorized';
    return googleAttention('robin')||googleAttention('aist')||
      (a.native&&a.native.status!=='ready')||(!a.native&&!a.any_enabled&&!['aist','robin'].some(id=>googleBackendAuthorized(a.google,id)));
  };
  function visibleAccounts(accounts=directory()){
    const query=$("accountSearch").value.trim().toLowerCase(),status=$("accountStatus").value;
    return accounts.filter(a=>(!robinView()||robinAccount(a))&&(!query||[a.identity,a.name,a.id,a.google?.id].join(" ").toLowerCase().includes(query))&&
      (!status||(status==="enabled"?enabled(a):status==="disabled"?!enabled(a):needsAttention(a))));
  }
  function selectionInfo(){
    const candidates=visibleAccounts().filter(a=>a.native),checked=candidates.filter(a=>selected.has(a.id)).length,all=$('accountSelectAll');
    all.checked=checked>0&&checked===candidates.length;all.indeterminate=checked>0&&!all.checked;all.disabled=!candidates.length;
    $("selectionCount").textContent=selected.size?"已选 "+selected.size+" 个账号":"未选择账号";
    $("bulkEnable").disabled=$("bulkDisable").disabled=!selected.size;
  }
  function renderScope(accounts){
    const robin=robinView(),hasNative=accounts.some(a=>a.native),scoped=robin?accounts.filter(robinAccount):accounts;
    $("allAccounts").setAttribute('aria-pressed',String(!robin));$("robinAccounts").setAttribute('aria-pressed',String(robin));
    $("accountsTable").classList.toggle('robin-table',robin);
    $("accountBackendHeading").textContent=robin?'Robin 状态':'后端 / 授权';
    for(const header of $("accountsTable").querySelectorAll('[data-account-column]'))header.hidden=header.dataset.accountColumn!==scope;
    for(const id of ['accountBulk','refreshAllQuotas','accountQuotaFooter'])$(id).hidden=robin||!hasNative;
    $("availableAccounts").textContent=count(scoped.filter(enabled).length);
    $("attentionAccounts").textContent=count(scoped.filter(needsAttention).length);
    $("recentAccountCalls").textContent=recent?count(robin?recent.robin:recent.total):'—';
  }
  function feedbackRow(id,title){
    expanded.set(id,title);loginPanels.delete(id);
    const cell=text("td","","detail-cell");cell.colSpan=columns();cell.append(text("strong",title));panels.set(id,cell);
    renderAccounts();return cell;
  }
  function renderQuota(account){
    for(const [window,prefix] of [["5h","quota5-"],["weekly","quotaWeek-"]]){
      const cell=$(prefix+account.id);if(!cell)continue;cell.replaceChildren();
      if(account.google&&!account.native){cell.append(text("small","该后端未提供"));continue;}
      const groups=account.quota?.groups||[];
      if(!groups.length){cell.append(text("small",account.quota_loading?"正在刷新…":account.quota_error?"查询失败":account.checked_at?"待查询":"登录后可查"));if(account.quota_error)cell.title=account.quota_error.message;continue;}
      for(const group of groups){
        const line=text("div","","quota-item"),bucket=group.buckets.find(b=>b.window===window);
        const label=group.name==="Gemini Models"?"Gemini":group.name==="Claude and GPT models"?"Claude / GPT":group.name;
        const top=text("div","","quota-label");top.append(text("span",label),text("strong",!bucket?"未提供":bucket.disabled?"未启用":bucket.remaining_fraction==null?"未提供":(bucket.remaining_fraction*100).toFixed(1)+"%"));
        line.append(top);
        if(bucket&&!bucket.disabled&&bucket.remaining_fraction!=null){const progress=document.createElement("progress");progress.max=1;progress.value=bucket.remaining_fraction;progress.setAttribute("aria-label",group.name+" "+window+" 剩余");line.append(progress);}
        if(bucket?.reset_time){const time=text("small","重置 "+fmtDate(bucket.reset_time,true));time.title=fmtDate(bucket.reset_time)+"（北京时间）";line.append(time);}
        cell.append(line);
      }
      if(window==="weekly"&&account.quota.updated_at)cell.append(text("small",(account.quota_error?"旧快照 ":"更新 ")+fmtDate(account.quota.updated_at,true),"quota-updated"));
      cell.classList.toggle("stale",!!account.quota_error);
      cell.title=(account.quota_error?account.quota_error.message+"；":"")+"额度更新："+fmtDate(account.quota.updated_at);
    }
  }
  function applyQuota(id,value){
    const a=state.accounts.find(a=>a.id===id);if(!a)return;
    a.quota=value.quota;a.quota_error=value.error;a.quota_loading=value.refreshing;renderQuota(a);
  }
  async function refreshQuota(id,force=false){
    const a=state.accounts.find(a=>a.id===id);if(!a)return;
    a.quota_loading=true;renderQuota(a);
    try{
      let value=await api("/api/accounts/"+id+"/quota",{method:"POST",data:{force}});applyQuota(id,value);
      while(active&&value.refreshing){await new Promise(r=>setTimeout(r,900));if(!active)return;value=await api("/api/accounts/"+id+"/quota");applyQuota(id,value);}
    }finally{const current=state.accounts.find(x=>x.id===id);if(current){current.quota_loading=false;renderQuota(current);}}
  }
  async function ensureQuotas(force=false){
    if(quotaLoop||robinView())return;quotaLoop=true;
    const accounts=state.accounts.filter(a=>a.checked_at&&a.status==="ready"&&(force||a.enabled));let count=0;
    try{for(const a of accounts){
      if(!active||robinView())break;
      const stale=!a.quota?.updated_at||Date.now()-Date.parse(a.quota.updated_at)>state.settings.quota_cache_seconds*1000;
      const recentError=a.quota_error?.at&&Date.now()-Date.parse(a.quota_error.at)<30000;
      if(force||(stale&&!recentError)){await refreshQuota(a.id,force);count++;}
      $("quotaStatus").textContent="额度后台更新："+count+" 个账号 · 缓存 "+Math.round(state.settings.quota_cache_seconds/60)+" 分钟";
    }}catch(error){note("bulkFeedback",error.message,true);}finally{quotaLoop=false;}
  }
function renderAccounts() {
  const rows = $("accountRows");
  rows.replaceChildren();
   const accounts=directory(),visible=visibleAccounts(accounts),robin=robinView();
   renderScope(accounts);
   $("accountCount").textContent=count(visible.length);
   selectionInfo();
   for (const a of visible) {
    const row = document.createElement("tr");
     const identity = text("td", "", "account-identity");
     identity.append(text('strong',a.name));
     if(a.name!==a.identity)identity.append(text("small",a.identity));
     identity.title=a.id;
     if(!robin){
       const selectCell=text('td','','account-select');
       if(a.native){const check=document.createElement('input');check.type='checkbox';check.checked=selected.has(a.id);check.setAttribute('aria-label','选择 '+a.name);
         check.onchange=()=>{check.checked?selected.add(a.id):selected.delete(a.id);selectionInfo();};selectCell.append(check);}
       row.append(selectCell);
     }
    const statuses=accountBackendStates(a),channels=text("td","","account-backend-status");
     const backendIds=robin?['robin']:['robin','aist','agy'].filter(id=>id==='agy'?a.native:a.google?.grants?.[id]&&a.google.grants[id]!=='not_authorized');
     for(const id of backendIds){const status=statuses[id],line=text('div','','account-backend-line');if(!robin)line.append(text('span',id==='aist'?'AIST':id==='robin'?'Robin':'agy','backend-short-name'));line.append(text('span',status.label,'backend-state '+status.tone));channels.append(line);
       if(status.progress)channels.append(text('small',status.progress,'muted'));
     }
     if(!backendIds.length)channels.append(text('span','未授权','muted'));
     row.append(identity,channels);
     if(!robin){
       for(const [prefix,label] of [['quota5-','agy · 5 小时剩余'],['quotaWeek-','agy · 周额度剩余']]){
         const quota=text('td','','quota-cell');quota.id=prefix+a.id;quota.dataset.label=label;row.append(quota);
       }
     }
     const usage=robin?a.google.usage?.robin:a,calls=text('td','','account-calls');calls.dataset.label='调用次数';
     calls.append(text('strong',count(usage?.requests??0)),text('small','成功 '+count(usage?.successes??0)+' · 失败 '+count(usage?.failures??0)));
     row.append(calls);
     if(robin){const last=text('td',fmtDate(a.google.verification?.robin?.checked_at),'account-checked');last.dataset.label='最近校验';row.append(last);}
     const ops=text('td','','account-operations');
    const robinPath=a.google&&['verified','authenticated','needs_conversation_cleanup','needs_attention'].includes(a.google.grants?.robin)?'/api/backends/robin/accounts/'+a.google.id:null;
    const actions=createAccountActions({account:a,loadRobinQuota:robinPath&&a.google.grants.robin!=='needs_attention'?()=>api(robinPath+'/quota',{method:'POST',data:{}}):undefined,
      robinTerms:robinPath?{
        preview:()=>api(robinPath+'/terms/preview',{method:'POST',data:{}}),
        accept:data=>api(robinPath+'/terms/accept',{method:'POST',data}),
      }:undefined,
      locked:["starting","running","submitted","checking"].includes(loginStates.get(a.id)),onError:e=>feedbackRow(a.id,'操作失败').append(text('p',e.message,'status-error')),onOpen:()=>{for(const [id,title]of expanded)if(title==='后端管理'&&id!==a.id)expanded.delete(id);expanded.set(a.id,'后端管理');loginPanels.delete(a.id);renderAccounts();document.getElementById('detail-'+a.id)?.querySelector('button')?.focus();}});
    const button=actions.add;
    button("改名", async () => {
      const cell = feedbackRow(a.id, "修改账号名称");
      const input = document.createElement("input");
      input.value = a.name;
      input.maxLength = 100;
      input.setAttribute("aria-label", "新账号名称");
      const save = text("button", "保存");
      save.onclick = async () => {
        try {
          await api(a.native?"/api/accounts/"+a.id:"/api/backends/aist/accounts/"+a.google.id+"/name", {
            method: "PATCH",
            data: { name: input.value },
          });
          expanded.delete(a.id);
          await refresh();
        } catch (e) {
          cell.append(text("p", e.message, "status-error"));
        }
      };
      cell.append(input, save);
      input.focus();
    });
    if(a.google){
      button("登录 / 更新凭据",()=>localLogin.begin(a.google.id,"aist"),{backend:"aist",kind:"login"});
      button("登录 / 更新凭据",()=>localLogin.begin(a.google.id,"robin"),{backend:"robin",kind:"login"});
      for(const [backend,label] of [["aist","AIST"],["robin","Robin"]]){
        const recovery=backend==='robin'&&a.google.grants?.robin==='needs_conversation_cleanup';
        function confirmCleanup(){
          const cell=feedbackRow(a.id,'确认 Robin 旧会话已清理');
          cell.append(text('p','程序无法定位某些旧会话。请先在官方 Gemini 中检查并清理这些会话，然后确认继续校验。'));
          const confirm=text('button','已确认清理，继续校验');confirm.type='button';
          confirm.onclick=()=>{confirm.disabled=true;void verify(true);};cell.append(confirm);
        }
        async function verify(cleanupConfirmed=false){
          feedbackRow(a.id,recovery?'正在处理清理并校验…':'正在读取 '+label+' 模型目录并进行一次实际测试…');
          try{
            const result=await api('/api/backends/'+backend+'/accounts/'+a.google.id+'/verify',{method:'POST',data:cleanupConfirmed?{cleanup_confirmed:true}:{}});
            await refresh();feedbackRow(a.id,label+' 校验通过').append(text('p',result.model+' · '+result.models+' 个模型，已完成一次实际生成。'));
          }catch(error){
            await refresh();
            if(error.code==='robin_cleanup_confirmation_required'){confirmCleanup();return;}
            const cell=feedbackRow(a.id,label+' 校验失败');cell.append(text('p',error.message,'status-error'));
            const failure=directory().find(row=>row.id===a.id)?.google?.verification?.robin;
            if(backend==='robin'&&failure?.state==='failed'&&failure.code===error.code)appendRobinDiagnostic(cell,failure);
          }
        }
        button(recovery?'处理清理并校验':'校验并测试',()=>{
          if(recovery&&a.google.robin_cleanup_confirmation!==false)return confirmCleanup();
          return verify();
        },{backend,kind:'verify'});
      }

      for(const id of ["aist","robin"]){const enabled=googleBackendEnabled(a.google,id);const toggle=button(enabled?"停用":"启用",async()=>{await api("/api/backends/aist/accounts/"+a.google.id,{method:"PATCH",data:{backend:id,enabled:!enabled}});expanded.delete(a.id);panels.delete(a.id);await refresh();},{backend:id,kind:"toggle"});if(!googleBackendAuthorized(a.google,id)){toggle.disabled=true;toggle.title="请先完成此后端的凭据同步或授权";}}
      for(const [backend,label]of [["aist","AIST"],["robin","Robin"]])button("删除 "+label+" 授权",async()=>{
        const cell=feedbackRow(a.id,"删除 "+label+" 授权");cell.append(text("p","仅删除此账号的 "+label+" 登录资料、模型缓存和错误状态；其他后端、账号记录及历史用量保留。再次使用需重新登录。","muted"));
        const confirm=text("button","确认删除 "+label+" 授权","secondary danger");confirm.onclick=async()=>{confirm.disabled=true;try{await api("/api/backends/"+backend+"/accounts/"+a.google.id+"/authorization",{method:"DELETE"});expanded.delete(a.id);panels.delete(a.id);await refresh();feedbackRow(a.id,label+" 授权已删除");}catch(e){cell.append(text("p",e.message,"status-error"));confirm.disabled=false;}};cell.append(confirm);
      },{backend,danger:true});
      if(!a.native)button("登录 agy",async()=>{
        const cell=feedbackRow(a.id,"关联账号并登录官方 agy");cell.append(text("p","AIST / Robin Cookie 不能代替 agy 登录。请明确选择已有 agy 账号或新建，再完成官方 CLI 授权。","muted"));const choose=document.createElement("select");choose.setAttribute("aria-label","选择 agy 账号");choose.add(new Option("请选择已有账号或新建",""));choose.add(new Option("新建 agy 账号","new"));for(const native of state.accounts)choose.add(new Option(native.name+" · "+(native.status==="ready"?"已登录":"待登录"),native.id));const save=text("button","关联并登录 agy");save.disabled=true;choose.onchange=()=>save.disabled=!choose.value;save.onclick=async()=>{save.disabled=true;try{const r=await api("/api/backends/aist/accounts/"+a.google.id+"/agy",{method:"POST",data:choose.value==="new"?{create:true}:{native_account_id:choose.value}});await refresh();const native=state.accounts.find(n=>n.id===r.account_id);if(!native)throw Error("关联的 agy 账号已不存在，请重新选择");if(native.status==="ready"){feedbackRow(native.id,"agy 账号已登录").append(text("p","已关联选定的 agy 账号，可以直接使用；需要更换登录时点击登录 agy。","muted"));}else await showLogin(native);}catch(e){const target=directory().find(n=>n.google?.id===a.google.id)?.id||a.id;feedbackRow(target,"agy 登录未开始").append(text("p",e.message,"status-error"));}};cell.append(choose,save);
      },{backend:"agy",kind:"login"});
      button("删除 Google 账号记录",async()=>{const cell=feedbackRow(a.id,"删除 Google 账号记录");cell.append(text("p","只移除本项目账号记录，已保存的登录资料与关联 agy 账号保留；不会删除 Google 官方账号。","muted"));const confirm=text("button","确认删除 Google 记录","secondary danger");confirm.onclick=async()=>{confirm.disabled=true;try{await api("/api/backends/aist/accounts/"+a.google.id,{method:"DELETE"});expanded.delete(a.id);await refresh();}catch(e){cell.append(text("p",e.message,"status-error"));confirm.disabled=false;}};cell.append(confirm);},{danger:true});
    }
    if(a.native){
    button("登录 / 更新凭据",()=>showLogin(a),{backend:"agy",kind:"login"});
    button("刷新额度",()=>refreshQuota(a.id,true),{backend:"agy",kind:"quota"});
    button("校验并测试", async () => {
      feedbackRow(a.id, "正在校验并实际测试（消耗额度）…");
      await api("/api/accounts/" + a.id + "/verify", {
        method: "POST",
        data: {},
      });
      await refresh();
      feedbackRow(a.id, "模型目录与实际调用均验证通过，可以启用账号。");
    },{backend:"agy",kind:"verify"});
    button(a.enabled ? "停用" : "启用", async () => {
      await api("/api/accounts/" + a.id, {
        method: "PATCH",
        data: { enabled: !a.enabled },
      });
      expanded.delete(a.id);panels.delete(a.id);
      await refresh();
    },{backend:"agy",kind:"toggle"});
    button("删除 agy 授权",async()=>{
      const cell=feedbackRow(a.id,"删除 agy 授权");cell.append(text("p","删除此账号的 agy 登录目录、数据库授权快照、模型和额度缓存；AIST / Robin 授权、账号记录与历史用量保留。再次使用需重新登录。","muted"));
      const confirm=text("button","确认删除 agy 授权","secondary danger");confirm.onclick=async()=>{confirm.disabled=true;try{await api("/api/accounts/"+a.id+"/authorization",{method:"DELETE"});expanded.delete(a.id);panels.delete(a.id);await refresh();feedbackRow(a.id,"agy 授权已删除");}catch(e){cell.append(text("p",e.message,"status-error"));confirm.disabled=false;}};cell.append(confirm);
    },{backend:"agy",danger:true});
    button(
      "移除 agy 记录",
      async () => {
        const cell = feedbackRow(a.id, "移除账号记录（登录目录仍保留）");
        const confirm = text("button", "确认移除", "secondary danger");
        confirm.onclick = async () => {
          try {
            await api("/api/accounts/" + a.id, { method: "DELETE" });
            expanded.delete(a.id);
            await refresh();
          } catch (e) {
            cell.append(text("p", e.message, "status-error"));
          }
        };
        cell.append(confirm);
      },
      {danger:true},
    );
    }
    const {bar,manage}=actions.row();manage.id='account-action-'+a.id;manage.setAttribute('aria-expanded',String(expanded.get(a.id)==='后端管理'));
    ops.append(bar);
    row.append(ops);
    rows.append(row);
     if(!robin)renderQuota(a);
    if (expanded.has(a.id)) {
      const detail = document.createElement("tr");
      detail.id = "detail-" + a.id;
      detail.className = "nearby";
      const cell = document.createElement("td");
       cell.colSpan = columns();
      if(expanded.get(a.id)==='后端管理'){
         const manager=actions.panel(statuses,()=>{expanded.delete(a.id);panels.delete(a.id);renderAccounts();document.getElementById('account-action-'+a.id)?.focus();});manager.colSpan=columns();manager.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();expanded.delete(a.id);renderAccounts();document.getElementById('account-action-'+a.id)?.focus();}});detail.append(manager);rows.append(detail);continue;
      }
      if (panels.has(a.id)) {
         const panel=panels.get(a.id);panel.colSpan=columns();detail.append(panel);
        rows.append(detail);
        continue;
      }
      cell.append(text("strong", expanded.get(a.id)));
      detail.append(cell);
      rows.append(detail);
    }
  }
   if (!visible.length) {
    const row = document.createElement("tr"),
      cell = text(
        "td",
       accounts.length?"没有匹配的账号":"还没有账号",
        "empty",
      );
     cell.colSpan = columns();
    row.classList.add("account-empty-row");
    row.append(cell);
    rows.append(row);
  }
}

async function showLogin(a,resume=false){
      if(!resume)await api("/api/accounts/" + a.id + "/login", {
        method: "POST",
        data: {},
      });
      sessionStorage.setItem("agy.lastLogin",a.id);
      loginStates.set(a.id,"starting");
      loginPanels.delete(a.id);
      const cell = feedbackRow(a.id, "登录官方 agy");
      loginPanels.set(a.id, cell);
      cell.append(
        text(
          "p",
          "首次设置自动完成，默认不启用互动数据收集。只需打开官方授权页并粘贴一次授权码，程序会自动校验实际调用；Google 密码只在 Google 页面输入。",
        ),
      );
      const terminal = text("pre", "正在启动官方登录…", "login-terminal");
      terminal.setAttribute("aria-label", "官方 agy 登录状态");
      const status = text("p", "", "feedback");
      status.setAttribute("aria-live", "polite");
      const fullLog = text("details", "", "login-details");
      const logText = text("pre", "", "login-terminal");
      fullLog.append(text("summary", "完整 CLI 日志"), logText);
      const manual = text("details", "", "login-details");
      manual.append(text("summary", "手动控制（自动设置遇到新菜单时使用）"));
      const link = text("a", "打开 Google 官方授权页面", "button-link");
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.hidden = true;
      const controls = text("div", "", "row-actions");
      for (const [label, key] of [
        ["上一个", "up"],
        ["下一个", "down"],
        ["确认/下一步", "enter"],
        ["切换焦点", "tab"],
      ]) {
        const b = text("button", label, "secondary small");
        b.type = "button";
        b.onclick = async () => {
          try {
            await api("/api/accounts/" + a.id + "/login-input", {
              method: "POST",
              data: { key },
            });
            await poll();
          } catch (e) {
            status.textContent = e.message;
          }
        };
        controls.append(b);
      }
      const form = document.createElement("form");
      form.className = "inline-form";
      const input = document.createElement("input");
      input.type = "password";
      input.autocomplete = "off";
      input.placeholder = "粘贴 Google 显示的授权码";
      input.setAttribute("aria-label", "Google 一次性授权码");
      input.maxLength = 2048;
      const submit = text("button", "提交授权码");
      form.append(input, submit);
      let submitting = false;
      form.onsubmit = async (e) => {
        e.preventDefault();
        const code = input.value.trim();
        input.value = "";
        if (!code || submit.disabled) return;
        let submissionError;
        submitting = true;
        submit.disabled = true;
        try {
          await api("/api/accounts/" + a.id + "/login-input", {
            method: "POST",
            data: { code },
          });
          await poll();
        } catch (err) {
          submissionError = err.message;
        } finally {
          submitting = false;
          await poll().catch(() => {});
          if (submissionError) {status.textContent = submissionError;status.classList.add("error");}
        }
      };
      let pollTimer;
      const end = text("button", "校验登录（实际调用）", "secondary"),
        cancel = text("button", "取消登录", "secondary");
      const finish = async (verify) => {
        end.disabled = true;
        try {
          if (verify) {
            status.textContent = "正在校验已保存的登录状态与实际生成…";
            await api("/api/accounts/" + a.id + "/login-finish", {
              method: "POST",
              data: {},
            });
          } else
            await api("/api/accounts/" + a.id + "/login-stop", {
              method: "POST",
              data: {},
            });
          input.value = "";
          await poll();
          await refresh();
          status.textContent = verify
            ? "登录与实际调用通过，可以启用账号。"
            : "登录已取消，完整日志保留在此处。";
        } catch (e) {
          await poll().catch(() => {});
          status.textContent = e.message;
        } finally {
          end.disabled = false;
        }
      };
      const restart = text("button", "重新开始授权", "secondary");
      restart.type = "button";
      restart.hidden = true;
      restart.onclick = async () => {
        restart.disabled = true;input.value = "";
        try {
          await api("/api/accounts/" + a.id + "/login", {method:"POST", data:{restart:true}});
          await showLogin(a,true);
        } catch (error) {
          status.textContent = error.message;
          restart.disabled = false;
        }
      };
      const recovery = text("div", "", "row-actions");
      recovery.append(end, restart);
      end.onclick = () => finish(true);
      cancel.onclick = () => finish(false);
      manual.append(controls);
      cell.append(status, link, form, recovery, terminal, fullLog, manual, cancel);
      const poll = async () => {
        clearTimeout(pollTimer);
        if (!active || loginPanels.get(a.id) !== cell) return;
        try {
          const value = await api("/api/accounts/" + a.id + "/login");
          loginStates.set(a.id,value.state);
          const follow =
            terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight <
            32;
          terminal.textContent = value.screen || value.text || "正在启动官方登录…";
          logText.textContent = value.text || "";
          status.textContent = value.setup || "正在自动完成官方首次设置…";
          if (follow) terminal.scrollTop = terminal.scrollHeight;
          link.hidden = !value.url;
          if (value.url) link.href = value.url;
          const busy = ["starting", "checking"].includes(value.state);
          const canSubmit = value.can_submit_code === true;
          form.hidden = !canSubmit;
          input.disabled = submit.disabled = !canSubmit || submitting;
          if (!canSubmit) input.value = "";
          end.disabled = busy || value.state === "verified";
          end.hidden = value.state === "verified";
          end.textContent = value.verification_error ? "重试校验（实际调用）" : "校验登录（实际调用）";
          restart.hidden = busy || value.state === "verified";
          cancel.hidden = ["verified", "stopped", "idle"].includes(value.state);
          controls.hidden = !["running", "submitted"].includes(value.state);
          status.classList.toggle("error", !!value.verification_error);
          if (value.verification_error) {
            status.textContent = "校验未通过：" + value.verification_error.message +
              (value.code_submitted ? "。授权码已提交，不能重复发送；可重试校验，或重新开始授权获取新码。" : "。可以提交授权码、重试校验或重新开始授权。");
          } else if (value.state === "submitted")
            status.textContent = "授权码已提交，正在自动完成首次设置并校验实际调用，请稍候。";
          else if (value.state === "checking")
            status.textContent = "正在验证持久化登录与真实生成，请等待…";
          if (value.state === "verified") {
            status.textContent = "登录与实际调用已通过，可以启用账号。";
            if (!cell.dataset.verifiedRefreshed) {
              cell.dataset.verifiedRefreshed = "true";
              await refresh();
            }
          }
          if (
            ["starting", "running", "submitted", "checking"].includes(
              value.state,
            )
          )
            {pollTimer = setTimeout(poll, 1500);timers.add(pollTimer);}
          else if (value.state !== "verified" && !value.verification_error)
            status.textContent =
              "登录进程已结束；完整日志和退出状态保留在此处。";
        } catch (e) {
          status.textContent = e.message;
        }
      };
      await poll();

}

  $("showAddAccount").onclick=()=>{$("addAccountPanel").hidden=false;$("localGoogleEmail").focus();};
  $("cancelAddAccount").onclick=()=>{$("addAccountPanel").hidden=true;};
  $("cancelLegacyAdd").onclick=()=>{$("addAccountPanel").hidden=true;};
  $("addForm").onsubmit=async event=>{event.preventDefault();try{
    const a=await api("/api/accounts",{method:"POST",data:{name:$("accountName").value}});
    $("accountName").value="";$("addAccountPanel").hidden=true;await refresh();note("bulkFeedback","已添加 "+a.name+"，点击该行“管理后端”，在 agy 中开始登录。");
  }catch(error){note("accountsFeedback",error.message,true);}};
  $("accountSearch").oninput=renderAccounts;$("accountStatus").onchange=renderAccounts;
   if(status==="ready")$("accountStatus").value="enabled";else if(status==="needs_login")$("accountStatus").value=status;
   for(const [id,value] of [['allAccounts','all'],['robinAccounts','robin']])$(id).onclick=()=>{
     scope=value;sessionStorage.setItem('aiBridge.accountScope',value);renderAccounts();ensureQuotas();
   };
  $("accountSelectAll").onchange=()=>{for(const a of visibleAccounts().filter(a=>a.native))$("accountSelectAll").checked?selected.add(a.id):selected.delete(a.id);renderAccounts();selectionInfo();};
  for(const [id,enabled] of [["bulkEnable",true],["bulkDisable",false]])$(id).onclick=async()=>{try{
    const result=await api("/api/accounts/bulk",{method:"POST",data:{ids:[...selected],enabled}});
    selected.clear();await refresh();selectionInfo();note("bulkFeedback","已更新 "+result.updated+" 个账号"+(result.skipped.length?"，"+result.skipped.length+" 个需先校验":""));
  }catch(error){note("bulkFeedback",error.message,true);}};
  $("refreshAllQuotas").onclick=async()=>{$("refreshAllQuotas").disabled=true;await ensureQuotas(true);$("refreshAllQuotas").disabled=false;};
  return {async render(){
     state=ctx.state;
     const [accounts,overview]=await Promise.all([api('/api/backends/aist/accounts'),api('/api/overview').catch(()=>null)]);
     if(!active)return;
     shared=accounts.accounts||[];recent=overview?.recent_requests??null;
     if(!scope)scope=shared.some(a=>a.grants?.robin&&a.grants.robin!=='not_authorized')&&
       !shared.some(a=>googleBackendEnabled(a,'aist'))&&!state.accounts.some(a=>a.enabled&&a.status==='ready')?'robin':'all';
     renderAccounts();
    ensureQuotas();
    if(!resumed){resumed=true;localLogin.resume();const id=sessionStorage.getItem("agy.lastLogin"),a=state.accounts.find(x=>x.id===id);
      if(a){const view=await api("/api/accounts/"+id+"/login");if(view.state!=="idle")showLogin(a,true);}
    }
  },cleanup(){active=false;localLogin.cleanup();for(const timer of timers)clearTimeout(timer);}};
}
