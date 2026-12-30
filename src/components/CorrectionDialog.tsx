import React,{useEffect,useRef,useState} from 'react';
import type {EdaProject} from '../types/eda';
import type {CorrectionMode,reviewCorrection} from '../lib/correctionReview';

export function CorrectionDialog({project}:{project:EdaProject}){
  const modal=useRef<HTMLDialogElement>(null);
  const worker=useRef<Worker|null>(null);
  const [mode,setMode]=useState<CorrectionMode>('auto');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [data,setData]=useState<ReturnType<typeof reviewCorrection>>();
  useEffect(()=>()=>worker.current?.terminate(),[]);
  function stop(){worker.current?.terminate();worker.current=null;setBusy(false)}
  function run(){
    stop();setBusy(true);setError('');setData(undefined);
    const w=new Worker(new URL('../lib/correction.worker.ts',import.meta.url),{type:'module'});
    worker.current=w;
    w.onerror=()=>{stop();setError('草稿计算失败，请刷新页面重试')};
    w.onmessage=e=>{if(w!==worker.current)return;stop();setError(e.data.error||'');setData(e.data.result)};
    w.postMessage({project,mode});
  }
  function save(){
    if(!data)return;
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify({previewOnly:true,officialCheck:null,...data},null,2)],{type:'application/json'}));
    a.download='PCB-局部矫正复核.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  return <><button className="text-blue-700 hover:underline" onClick={()=>modal.current?.showModal()}>局部矫正</button>
    <dialog ref={modal} onClose={stop} className="m-auto rounded-xl shadow-xl p-6 w-[660px] text-left text-slate-800 text-sm backdrop:bg-slate-900/40">
      <div className="flex justify-between"><strong className="text-lg">PCB 局部矫正</strong><button onClick={()=>modal.current?.close()}>关闭</button></div>
      <p className="my-3 text-xs text-slate-600">{project.name} · 基于采集快照，仅试算，不写入客户端。草稿不继承官方 DRC。</p>
      <div className="flex gap-3"><select className="border rounded p-2 flex-1" aria-label="矫正模式" value={mode} disabled={busy} onChange={e=>{setMode(e.target.value as CorrectionMode);setData(undefined);setError('')}}>
        <option value="auto">自动筛选 · 排除新增问题的 USB 方案</option>
        <option value="guard">分项 · 晶振护地</option>
        <option value="usb">分项 · UD+ / UD− 分支等长</option>
        <option value="both">联合试算 · 保留问题供人工复核</option>
      </select><button className="bg-blue-600 text-white rounded px-4" onClick={busy?stop:run}>{busy?'取消计算':'开始试算'}</button></div>
      {error&&<p className="text-red-700 mt-3">{error}</p>}
      {data&&<div className="mt-4 space-y-3">
        <div className="bg-slate-100 rounded-lg p-3">草稿候选 · {data.added.length} 个护地孔，{data.changes.length} 条改线<br/>
          本地检查不再触发的规则 · {data.cleared.join('、')||'无'}</div>
        {data.usb?.before.map((v,i)=><div key={v.side}>USB 引脚 {v.pinP}/{v.pinN} · 路径差 {v.skew} → {data.usb?.after?.[i]?.skew} mm（试算）</div>)}
        {data.usb?.bottleneckReason&&<p className="text-amber-800 text-xs">USB 局部卡点：{data.usb.bottleneckReason}</p>}
        {data.rejectUsb&&<p className="text-amber-800">USB 方案未通过筛选。{data.issues.join('、')||'仍有路径差超限'}{mode==='auto'?'。已排除该方案。':''}</p>}
        {data.guardAudit?.length>0&&<div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs space-y-1">
          {data.guardAudit.map(g=><div key={g.designator}>
            <strong>{g.designator} 护地核验：</strong>{g.candidateCount} 孔 · 周向覆盖 {(g.perimeterCoveredRatio*100).toFixed(1)}% · 最大缺口 {g.maxLinearGapMm} mm · 状态 <code>{g.copperStatus}</code>（{g.filledCopperVerified?'已核实实铜':'未核实底层实铜填充，仅预览'}）
          </div>)}
        </div>}
        {data.attributeAudit&&data.attributeAudit.items.length>0&&<details className="text-xs border border-slate-200 rounded-lg p-2.5">
          <summary className="cursor-pointer font-semibold">器件属性冲突清单（{data.attributeAudit.missingLcscDesignators.length} 缺料号 · {data.attributeAudit.footprintConflictDesignators.length} 封装冲突 · {data.attributeAudit.valueConflictDesignators.length} 容值冲突，禁止自动替换）</summary>
          <div className="mt-2 space-y-1 max-h-36 overflow-y-auto font-mono text-[11px]">
            {data.attributeAudit.items.map(it=><div key={it.designator}>{it.designator}: {it.issueTypes.join('/')} · 待选字段[{it.fieldsPendingEngineerChoice.join(',')}] · 料号={it.rawEvidence.schematicLcscPart||'缺失'}</div>)}
          </div>
        </details>}
        {data.integrityChecks&&<div className="text-[11px] text-slate-600 font-mono">
          完整性核验：非目标网不变={String(data.integrityChecks.untouchedNetsPreserved)} · 无新增断网={String(data.integrityChecks.noNewOpens)} · 清除官方通过={String(data.integrityChecks.draftClearedOfficialPass)}
        </div>}
        {data.added.length>0&&<details><summary>护地孔坐标及尺寸（mm）</summary><div className="grid grid-cols-2 mt-2 text-xs font-mono">{data.added.map(v=><div key={v.id}>({v.x.toFixed(3)}, {v.y.toFixed(3)}) Ø{v.drillMm.toFixed(3)}</div>)}</div></details>}
        <p className="text-xs text-slate-600">{data.eligible?'可进入人工复核。':'未发现可直接推荐的方案。'}仅检查已采集的线、孔、焊盘和矩形铺铜框，不确认实际铺铜连接、禁布区、阻抗或生产可行性。</p>
        <button className="text-blue-700" onClick={save}>导出复核记录</button></div>}
    </dialog></>
}
