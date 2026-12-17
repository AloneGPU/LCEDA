import type { EdaProject } from '../types/eda';
import type { AssemblyDecision } from './circuitInsight';
import { circuitInsightForComponent } from './circuitInsight';

const safeJson = (value: unknown) => JSON.stringify(value)
  .replace(/</g, '\\u003c')
  .replace(/\u2028/g, '\\u2028')
  .replace(/\u2029/g, '\\u2029');

export function buildComponentInsightShareHtml(
  project: EdaProject,
  decisions: Record<string, AssemblyDecision>
): string {
  const items = project.schematic.components.slice(0, 800).flatMap((component) => {
    const key = `${project.id}::${component.designator}`;
    const stored = decisions[key];
    const insight = circuitInsightForComponent(project, component.designator, stored);
    if (!insight) return [];
    const current = stored?.signature === insight.signature ? stored : undefined;
    return [{
      designator: component.designator,
      name: component.name,
      value: component.value,
      footprint: component.footprint,
      lcscPart: component.lcscPart ?? '',
      category: component.category,
      pins: component.pins.filter((pin) => pin.net?.trim()).map((pin) => ({
        number: pin.number,
        name: pin.name,
        net: pin.net,
      })).slice(0, 100),
      summary: insight.summary,
      topologyNote: insight.topologyNote,
      relatedComponents: insight.relatedComponents.map((part) => `${part.designator} (${part.value || part.name})`),
      evidence: insight.evidence,
      assemblyHint: insight.assemblyHint,
      allowOmitCandidate: insight.allowOmitCandidate,
      assemblyTargets: insight.assemblyTargets.map((part) => part.designator),
      assemblyTargetSignatures: insight.assemblyTargetSignatures,
      decision: current ? {
        choice: current.choice,
        feature: current.feature,
        noDebug: current.noDebug,
        noAcceptance: current.noAcceptance,
        updatedAt: current.updatedAt,
      } : null,
    }];
  });

  const payload = {
    title: project.name,
    projectId: project.id,
    shareId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
    omittedComponentCount: Math.max(0, project.schematic.components.length - 800),
    items,
  };

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>工程点读 · ${String(project.name).replace(/[<&>"']/g, '')}</title>
<style>
:root{color-scheme:light;--ink:#172033;--muted:#65728a;--line:#e2e8f0;--blue:#2563eb;--surface:#f6f8fc;--green:#047857;--amber:#a16207}*{box-sizing:border-box}body{margin:0;background:var(--surface);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}.shell{max-width:1040px;margin:auto;padding:28px 18px 60px}.hero{padding:24px;border-radius:20px;background:linear-gradient(120deg,#172554,#1d4ed8 65%,#60a5fa);color:white;box-shadow:0 14px 36px #1e3a8a22}.eyebrow{font-size:12px;letter-spacing:.12em;text-transform:uppercase;opacity:.75}.hero h1{margin:5px 0 4px;font-size:26px;line-height:1.2}.hero p{margin:0;color:#dbeafe;font-size:13px}.toolbar{display:flex;align-items:end;gap:12px;flex-wrap:wrap;margin:18px 0}.field{display:grid;gap:5px;min-width:240px;flex:1}.field label,.label{font-size:12px;font-weight:650;color:#475569}select,input[type=text]{height:42px;padding:0 12px;border:1px solid var(--line);border-radius:11px;background:#fff;color:var(--ink);font:inherit}.btn{height:42px;border:0;border-radius:11px;background:var(--blue);color:#fff;font-weight:650;padding:0 15px;cursor:pointer}.btn.secondary{background:#e8eefc;color:#1d4ed8}.btn:disabled{opacity:.45;cursor:not-allowed}.grid{display:grid;grid-template-columns:minmax(0,1.12fr) minmax(280px,.88fr);gap:14px}.card{padding:18px;border:1px solid var(--line);border-radius:17px;background:#fff;box-shadow:0 4px 15px #0f172a08}.card h2{margin:0 0 10px;font-size:16px}.chip{display:inline-flex;border-radius:99px;padding:3px 9px;background:#eff6ff;color:#1d4ed8;font-size:11px;font-weight:650}.lead{margin:8px 0;color:#263449}.muted{color:var(--muted);font-size:13px}.facts{display:grid;gap:6px;margin:12px 0 0;padding:0;list-style:none}.facts li{padding:7px 9px;background:#f8fafc;border-radius:8px;color:#475569;font:12px/1.4 ui-monospace,Consolas,monospace;overflow-wrap:anywhere}.related{margin:10px 0 0;color:var(--muted);font-size:12px}.choices{display:flex;gap:7px;flex-wrap:wrap;margin:10px 0}.choice{padding:7px 10px;border:1px solid var(--line);border-radius:9px;background:white;color:#334155;cursor:pointer;font:600 12px system-ui}.choice.active{background:#1d4ed8;border-color:#1d4ed8;color:white}.choice:disabled{opacity:.4;cursor:not-allowed}.checks{display:grid;gap:8px;margin:11px 0;font-size:12px;color:#475569}.checks label{display:flex;gap:8px;align-items:flex-start}.actions{display:flex;gap:9px;align-items:center;flex-wrap:wrap;margin-top:12px}.status{font-size:12px;color:var(--green)}.draft{font-size:12px;color:var(--amber)}.warning{margin-top:16px;padding:12px 14px;border:1px solid #fde68a;border-radius:12px;background:#fffbeb;color:#854d0e;font-size:12px}.empty{padding:30px;text-align:center;color:var(--muted)}@media(max-width:760px){.shell{padding:16px 12px 36px}.hero{padding:19px}.hero h1{font-size:22px}.grid{grid-template-columns:1fr}.toolbar{align-items:stretch}.field{min-width:100%}.btn{width:100%}}
</style></head><body><main class="shell"><header class="hero"><div class="eyebrow">Offline schematic reader</div><h1 id="title"></h1><p id="count"></p></header><section class="toolbar"><div class="field"><label for="part">选择器件</label><select id="part"></select></div><button class="btn secondary" id="export">导出装配决策 CSV</button></section><div id="content"></div><aside class="warning">此分享文件包含器件位号、型号、封装、立创编号和原理图引脚网络快照。它不包含模型密钥、PCB 几何或模型对照回答。分享前请确认工程数据可以提供给接收方。省装候选只是评审信息，不会更改原工程或正式 BOM。</aside></main>
<script>const payload=${safeJson(payload)};
const $=id=>document.getElementById(id), picker=$('part'), content=$('content'), shareKey='lceda-component-insight:'+payload.shareId;
const escCsv=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
let savedChoices={};
try { savedChoices=JSON.parse(localStorage.getItem(shareKey)||'{}') || {}; } catch {}
const choices=Object.create(null);
for(const item of payload.items){const opt=document.createElement('option');opt.value=item.designator;opt.textContent=item.designator+' · '+(item.value||item.name);picker.append(opt)}
$('title').textContent=payload.title+' · 工程点读';$('count').textContent=payload.items.length+' 个器件 · 离线查看与装配方案评审'+(payload.omittedComponentCount?' · 另有 '+payload.omittedComponentCount+' 个未包含':'');
const appendText=(parent,tag,text,className)=>{const el=document.createElement(tag);el.textContent=text;if(className)el.className=className;parent.append(el);return el};
function currentFor(item){
  const saved=savedChoices[item.designator] || item.decision;
  return choices[item.designator] ??= {...(saved || {choice:'needs_review',feature:'',noDebug:false,noAcceptance:false})};
}
function render(){const item=payload.items.find(x=>x.designator===picker.value);content.replaceChildren();if(!item){appendText(content,'div','此工程没有可显示的器件。','empty');return}
const grid=document.createElement('div');grid.className='grid';const left=document.createElement('section');left.className='card';const right=document.createElement('section');right.className='card';grid.append(left,right);content.append(grid);
appendText(left,'span',item.category,'chip');appendText(left,'h2',item.designator+' · '+(item.value||item.name));appendText(left,'p',item.summary,'lead');appendText(left,'p',item.topologyNote,'muted');if(item.footprint)appendText(left,'p','封装 '+item.footprint+(item.lcscPart?' · 立创编号 '+item.lcscPart:''),'related');
appendText(left,'h2','工程连接证据');const list=document.createElement('ul');list.className='facts';for(const fact of item.evidence.slice(0,16))appendText(list,'li',fact);left.append(list);if(item.relatedComponents.length)appendText(left,'p','相关器件 '+item.relatedComponents.join('、'),'related');
appendText(right,'h2','装配方案');appendText(right,'p',item.assemblyHint,'muted');if(item.allowOmitCandidate)appendText(right,'p','本组器件 '+item.assemblyTargets.join('、'),'related');
const decision=currentFor(item);
const buttons=document.createElement('div');
buttons.className='choices';
const labels={keep:'应保留',omit_candidate:'省装候选',needs_review:'待确认'};
const actions=document.createElement('div');
actions.className='actions';
const save=appendText(actions,'button','保存本机方案','btn');
const status=appendText(actions,'span','','status');
function updateState(){
  const blocked=decision.choice==='omit_candidate' &&
    (!item.allowOmitCandidate || !decision.feature.trim() || !decision.noDebug || !decision.noAcceptance);
  save.disabled=blocked;
  status.className=decision.updatedAt?'status':'draft';
  status.textContent=blocked?'请填写功能并确认两项要求':decision.updatedAt?'已保存':decision.dirty?'有未保存修改':'尚未评审';
}
function change(key,value){
  decision[key]=value;
  decision.updatedAt='';
  decision.dirty=true;
  updateState();
}
for(const key of Object.keys(labels)){
  const b=appendText(buttons,'button',labels[key],'choice'+(decision.choice===key?' active':''));
  b.disabled=key==='omit_candidate' && !item.allowOmitCandidate;
  b.onclick=()=>{change('choice',key);render()};
}
right.append(buttons);
const feature=document.createElement('input');
feature.type='text';
feature.maxLength=120;
feature.placeholder='要评估的产品功能';
feature.value=decision.feature;
feature.oninput=()=>change('feature',feature.value);
right.append(feature);
if(item.allowOmitCandidate){
  const checks=document.createElement('div');
  checks.className='checks';
  for(const [key,label] of [['noDebug','调试不依赖此功能'],['noAcceptance','生产验收不依赖此功能']]){
    const row=document.createElement('label');
    const input=document.createElement('input');
    input.type='checkbox';
    input.checked=Boolean(decision[key]);
    input.onchange=()=>change(key,input.checked);
    row.append(input,document.createTextNode(label));
    checks.append(row);
  }
  right.append(checks);
}
save.onclick=()=>{
  if(save.disabled)return;
  const next={...savedChoices};
  const record={choice:decision.choice,feature:decision.feature.trim(),noDebug:decision.noDebug,
    noAcceptance:decision.noAcceptance,updatedAt:new Date().toISOString()};
  for(const ref of item.assemblyTargets) next[ref]={...record};
  try {localStorage.setItem(shareKey,JSON.stringify(next))}
  catch {status.textContent='浏览器存储不可用，未保存';status.className='draft';return}
  savedChoices=next;
  for(const ref of item.assemblyTargets) delete choices[ref];
  render();
};
updateState();
right.append(actions);
appendText(right,'p','模型密钥不会写入此文件。结论仅基于页面中的工程快照，不能替代数据手册和工程师复核。','related');}
picker.onchange=render;render();
$('export').onclick=()=>{const rows=[['Designator','Value','LCSC Part','Footprint','Assembly Status','Feature','No Debug Need','No Acceptance Need']];for(const item of payload.items){const saved=savedChoices[item.designator]||item.decision,d=saved||{choice:'needs_review',feature:'',noDebug:false,noAcceptance:false},omit=item.allowOmitCandidate&&d.choice==='omit_candidate'&&d.noDebug&&d.noAcceptance&&d.feature?.trim();const status=!saved?'Unreviewed':omit?'DNP candidate':d.choice==='keep'?'Keep':d.choice==='needs_review'?'Review':'Review';rows.push([item.designator,item.value||item.name,item.lcscPart,item.footprint,status,d.feature,d.noDebug?'Yes':'No',d.noAcceptance?'Yes':'No'])}const csv='\\uFEFF'+rows.map(row=>row.map(escCsv).join(',')).join('\\r\\n')+'\\r\\n';const blob=new Blob([csv],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='assembly-review.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
</script></body></html>`;
}
