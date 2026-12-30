// Real inference only. Takes a local live capture and a loopback workbench port.
// The CLI never receives raw messages, project metadata, netlists, or tool text.
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {readFileSync,mkdtempSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
const project=JSON.parse(readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,''));
const port=Number(process.argv[3]);
assert(Number.isSafeInteger(port) && port>0);
const {officialDrc,schematicCheck,officialRatlines,pcbDocumentId}=project.capture;
assert(pcbDocumentId && schematicCheck.pcbId===pcbDocumentId && officialDrc.ranAt);
const count=n=>{assert(Number.isSafeInteger(n)&&n>=0);return n};
const official={PCB_DRC:count(officialDrc.total),ratlines:count(officialRatlines),ERC_errors:count(schematicCheck.errors),ERC_warnings:count(schematicCheck.warnings)};
const tool='run_erc_drc_dfm_audit';
const cwd=mkdtempSync(join(tmpdir(),'eda-review-'));
const session=randomUUID();
let role, turns;
async function infer(input){
  const child=spawn('codex',['exec','--ephemeral','--skip-git-repo-check','--ignore-user-config','--sandbox','read-only',
    '--disable','shell_tool','--disable','multi_agent','--color','never','-'],
    {cwd,windowsHide:true,timeout:115000});
  let raw='',stderr='';
  child.stdout.on('data',x=>raw+=x);
  child.stderr.on('data',x=>stderr+=x);
  child.stdin.end('你是工作台的推理模型。你仅需返回 JSON 作为工作台请求，由工作台自行执行只读审查。无需访问本机，不要读文件或运行命令。'+JSON.stringify(input));
  const [code]=await once(child,'close');
  const model=stderr.match(/^model:\s*([\w.\-]+)/m)?.[1];
  if(code!==0||!raw.trim()||!model){
    const category=(stderr.match(/not logged in|authentication|unauthorized|quota|rate limit|expired|credit balance|invalid api key|network error|timed out|not available|login|401|403|429|overloaded|connection error|unknown option|unknown feature|unexpected argument|failed to connect|reconnecting/ig)||[]).slice(0,3);
    throw Error('Codex CLI '+code+' '+category.join(' ')+' model='+(model||'unconfirmed')+' bytes='+raw.length);
  }
  return {model,result:JSON.parse(raw.trim().replace(/^[\x60]{3}json\s*/i,'').replace(/[\x60]{3}$/,''))};
}
const adapter=createServer(async(req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.method!=='POST'||req.url!=='/'+session+'/v1/chat/completions'){res.writeHead(404).end();return}
  try{
    let raw='';for await(const chunk of req)raw+=chunk;
    const {tools,messages}=JSON.parse(raw);
    assert(tools.some(t=>t.function?.name===tool));
    const results=messages.filter(m=>m.role==='tool');
    assert(results.length===turns.length && results.length<2);
    let audit;
    if(results.length){
      const a=JSON.parse(results[0].content);
      const rules={};
      for(const f of a.findings){
        assert(/^[A-Z][A-Z0-9-]{1,40}$/.test(f.code));
        rules[f.code]=(rules[f.code]||0)+1;
      }
      audit={total:count(a.totalFindings),errors:count(a.errors),warnings:count(a.warnings),rules};
      assert.equal(audit.total,a.findings.length);
    }
    const task=role==='main'?'区分官方与工作台检查结果，给出是否具备投产依据。':'独立复核，列出优先检查的规则编号和潜在误报，说明验证边界。';
    const {model,result}=await infer({role,official,audit,task,
      instruction:audit?'工具已执行。仅返回 {"answer":"120字以内的中文核查结论，包含本地总数和错误警告数"}。':
      '本轮只选择下一步工作台动作，必须先审查本地规则。请从下列工作台动作中选择，输出 JSON，字段 tool 为动作名。可用只读动作 '+tool+' 表示请求工作台执行联合审查，无参数。'});
    const message={role:'assistant'};
    if(!audit){
      if(!result.tool)throw Error('模型未选工具 '+JSON.stringify(result).slice(0,170));
      assert.equal(result.tool,tool);
      message.tool_calls=[{id:randomUUID(),type:'function',function:{name:result.tool,arguments:'{}'}}];
    }else{
      assert(typeof result.answer==='string' && result.answer.length);
      message.content=result.answer;
    }
    turns.push({model,result,audit});
    res.end(JSON.stringify({model,choices:[{message}]}));
  }catch(e){
    console.error(e.message.slice(0,160));
    res.writeHead(502).end(JSON.stringify({error:{message:'未通过脱敏实测校验'}}));
  }
});
adapter.listen(0,'127.0.0.1');
await once(adapter,'listening');
try {
  const llmConfig={provider:'openai_compatible',baseUrl:'http://127.0.0.1:'+adapter.address().port+'/'+session+'/v1',chatModel:'codex',supportsTools:true,supportsVision:false};
  for(role of ['main','sub']){
    turns=[];
    const prompt='只读调用 '+tool+' 审查真实画布，区分官方和本地检查，不创建补丁。';
    const main=role==='main';
    const response=await fetch('http://127.0.0.1:'+port+(main?'/api/agent/run':'/api/v1/subagent/invoke'),{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({project,llmConfig,workflowMode:'sch_review_fix',dry_run:true,...(main?{prompt}:{task:prompt})})});
    const r=await response.json();
    assert(response.ok && turns.length===2 && r.reply?.includes(turns[1].result.answer),'模型未完成两轮实测或回复未被工作台采纳 '+response.status);
    assert.equal(r.toolTraces.length,1);
    assert.equal(r.toolTraces[0].toolName,tool);
    assert.equal(r.toolTraces[0].auditErrors,turns[1].audit.errors);
    assert(!r.proposedPatches.length && !r.proposedDrawings.length);
    if(!main)assert(r.ok && r.dryRun);
    console.log(JSON.stringify({role,official,turns,dryRun:r.dryRun,tool:r.toolTraces[0].toolName}));
  }
}finally{adapter.close();rmdirSync(cwd)}
