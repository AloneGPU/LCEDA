import fs from 'node:fs'
import { getSchematicPinAnchors } from '../../src/lib/autoLayoutEngine.ts'

export function writePreview(dir,results){
  const boards=results.map(({board})=>{
    const {pages,links,selection}=JSON.parse(fs.readFileSync(dir+board+'.json','utf8'))
    return {board,links,selection,pages:pages.map(p=>({
      id:p.pageId,wires:p.wires.map(w=>[w.net,...w.points]),
      parts:p.components.map(c=>({
        ref:c.designator,part:c.name,code:c.lcscPart,x:c.x,y:c.y,w:c.width,h:c.height,
        pins:getSchematicPinAnchors(c).map(a=>[a.bodyX,a.tipX,a.tipY,a.pin.number,a.pin.name,a.pin.net,a.pin.noConnectId])
      }))
    }))}
  })
  const html=`<!doctype html><meta charset="utf-8"><title>R21 跨页审阅</title>
<style>
body{margin:0;font:14px system-ui;color:#143943;background:#edf3f3;display:grid;grid-template-columns:295px 1fr;height:100vh}
aside,main{overflow:auto}aside{padding:16px}main{background:white}h2{margin:0 0 12px}
select,input,button{background:white;border:1px solid #c4d3d6;padding:6px;border-radius:4px;margin:2px;color:inherit}
select,input{width:96%;box-sizing:border-box}button{cursor:pointer}button:hover,.active{background:#165965;color:white}
svg{font:8px monospace}rect{fill:#f4faf8;stroke:#416673}line{stroke:#16846f;stroke-width:1.3}text{fill:#214b50}
.hit line{stroke:#e55b20;stroke-width:3}.hit text{fill:#ba3000;font-weight:bold}.warn{color:#944320;overflow-wrap:anywhere}
</style>
<aside><h2>R21　跨页审阅</h2>真实工程 · 只读符号简图<br>同名网络相连，× 为原图留空标记
<select id="board"></select><select id="sheet"></select><p id="info"></p>
<input id="search" placeholder="筛选本页跨页网络"><div id="nets"></div><h3>选型待核</h3><div class="warn" id="review"></div></aside>
<main id="view"></main><script>const boards=${JSON.stringify(boards).replaceAll('<','\\u003c')};
(${render.toString()})();</script>`
  fs.writeFileSync(dir+'index.html',html)
}

function render(){
  const get=id=>document.getElementById(id)
  const board=get('board'),sheet=get('sheet'),search=get('search'),view=get('view')
  const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  let b,p,net=''
  boards.forEach((x,i)=>board.add(new Option(x.board,i)))
  const button=(label,click,active=false)=>{
    const el=document.createElement('button')
    el.textContent=label
    el.onclick=click
    if(active)el.className='active'
    get('nets').append(el)
  }
  function menu(){
    get('nets').replaceChildren()
    for(const l of b.links.filter(l=>l.pageIds.includes(p.id)&&l.net.toLowerCase().includes(search.value.toLowerCase()))){
      const active=l.net===net
      button(l.net,()=>{net=l.net;draw()},active)
      if(active)for(const id of l.pageIds.filter(id=>id!==p.id)){
        const i=b.pages.findIndex(a=>a.id===id)
        button('→ '+sheet.options[i].text,()=>{sheet.value=i;draw()})
      }
    }
  }
  function draw(){
    p=b.pages[sheet.value]
    menu()
    get('info').textContent=p.parts.length+' 个符号 · '+p.wires.length+' 根线段'
    get('review').innerHTML=b.selection.filter(x=>x.pageId===p.id).map(x=>'<p>'+esc(x.ref)+'　'+esc(x.reason)+'</p>').join('')
    let out=''
    const line=(x,y,u,v)=>'<line x1="'+x+'" y1="'+y+'" x2="'+u+'" y2="'+v+'"/>'
    const text=(x,y,t,align='middle')=>'<text x="'+x+'" y="'+y+'" text-anchor="'+align+'">'+esc(t)+'</text>'
    const group=(n,body)=>'<g class="'+(net&&net===n?'hit':'')+'"><title>'+esc(n)+'</title>'+body+'</g>'
    for(const c of p.parts){
      out+='<g><title>'+esc([c.ref,c.part,c.code].filter(Boolean).join(' '))+'</title><rect x="'+c.x+'" y="'+c.y+'" width="'+c.w+'" height="'+c.h+'"/>'+text(c.x+c.w/2,c.y-4,c.ref)+' </g>'
      for(const [x,u,y,num,name,n,mark] of c.pins){
        out+=group([num,name,n].filter(Boolean).join(' '),line(x,y,u,y)+text((x+u)/2,y-2,num)+text(x+(x<u?-3:3),y+3,String(name||'').slice(0,Math.floor(c.w/11)),x<u?'end':'start')+(mark&&!n?text(u,y+2,'×'):''))
      }
    }
    for(const [n,a,z] of p.wires)out+=group(n,line(a.x,a.y,z.x,z.y)+text((a.x+z.x)/2,a.y-3,n))
    const width=Math.max(480,...p.parts.map(c=>c.x+c.w+130)),height=Math.max(320,...p.parts.map(c=>c.y+c.h+80))
    view.innerHTML='<svg width="'+width*1.55+'" height="'+height*1.55+'" viewBox="0 0 '+width+' '+height+'">'+out+'</svg>'
    const hit=view.querySelector('.hit')
    if(hit)hit.scrollIntoView({block:'center',inline:'center'})
    else view.scrollTo(0,0)
  }
  sheet.onchange=()=>{search.value=net='';draw()}
  board.onchange=()=>{
    b=boards[board.value]
    sheet.replaceChildren()
    b.pages.forEach((p,i)=>sheet.add(new Option((i+1)+' · '+p.id.split('/').pop(),i)))
    sheet.onchange()
  }
  search.oninput=menu
  board.onchange()
}
