import {readFile} from "node:fs/promises";
import {join} from "node:path";
export const pages={
  overview:{title:"概览"},
  accounts:{title:"账号与额度"},
  models:{title:"模型目录"},
  tasks:{title:"任务"},
  records:{title:"请求记录"},
  keys:{title:"API 密钥"},
  access:{title:"接口接入"},
  settings:{title:"设置"},
};
const icons={
  accounts:"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  records:"M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-3M8 3h8v4H8zM8 12h8M8 16h6",
  access:"M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l2-2",
  settings:"M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1 1-3z",
};
const workspaces=[
  {label:"账号",entries:[["accounts","账号与额度"]]},
  {label:"运行",entries:[["records","请求记录"],["tasks","任务与队列"]]},
  {label:"接入",entries:[["access","连接指南"],["keys","API 密钥"],["models","模型目录"]]},
  {label:"设置",entries:[["settings","设置"]]},
];
function navigation(active){
  const group=workspaces.find(({entries})=>entries.some(([id])=>id===active));
  const nav=workspaces.map(workspace=>{
    const [[id]]=workspace.entries;
    return '<a class="nav-link'+(group===workspace?' active':'')+'" href="/panel/'+id+'"'+(workspace.entries.length===1&&id===active?' aria-current="page"':'')+'><svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+icons[id]+'"/></svg><span>'+workspace.label+'</span></a>';
  }).join('');
  const links=group?.entries.length>1?'<nav class="workspace-links" aria-label="'+group.label+'页面">'+group.entries.map(([id,label])=>
    '<a href="/panel/'+id+'"'+(id===active?' aria-current="page"':'')+'>'+label+'</a>').join('')+'</nav>':'';
  return {nav,links};
}
export function registerPages({register,publicDir}){
  for(const root of ["/","/panel"])register("GET",root,"public",async({res})=>{res.writeHead(303,{location:"/panel/accounts"});res.end();});
  for(const [old,target]of [["backends","/panel/accounts"],["queue","/panel/tasks?view=queue"]])register("GET","/panel/"+old,"public",async({res})=>{res.writeHead(303,{location:target});res.end();});
  for(const [id,page] of Object.entries(pages)){
    register("GET","/panel/"+id,"public",async({res})=>{
      const [shell,content]=await Promise.all([readFile(join(publicDir,"shell.html"),"utf8"),readFile(join(publicDir,"pages",id+".html"),"utf8")]);
      const {nav,links}=navigation(id);
      const html=shell.replaceAll("{{page}}",id).replaceAll("{{title}}",page.title).replace("{{nav}}",nav).replace("{{links}}",links).replace("{{content}}",content);
      res.writeHead(200,{"content-type":"text/html; charset=utf-8"});res.end(html);
    });
  }
  const assets=[["/style.css","style.css","text/css"],["/icon.svg","icon.svg","image/svg+xml"],["/icon-180.png","icon-180.png","image/png"],
    ["/js/core.mjs","js/core.mjs","text/javascript"],["/js/shell.mjs","js/shell.mjs","text/javascript"],
    ...Object.keys(pages).map(id=>["/js/pages/"+id+".mjs","js/pages/"+id+".mjs","text/javascript"])];
  for(const name of ["model-catalog","browser-sync","account-directory","account-actions","task-console","queue"])assets.push(["/js/components/"+name+".mjs","js/components/"+name+".mjs","text/javascript"]);
  for(const [path,file,type] of assets)register("GET",path,"public",async({res})=>{res.writeHead(200,{"content-type":type});res.end(await readFile(join(publicDir,file)));});
}
