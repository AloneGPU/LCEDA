// Embedded in both CLI scripts. 4.1.128 may return [type, mm, mil] on drilled pads.
// The aperture is a physical lower bound. Never scale ordinary SMDs or already valid mil values.
export const LIVE_PAD_GEOMETRY_JS = `
// Native R commands contain origin, width, height, rotation and optional corner radius.
// Use an inscribed polygon at rounded corners to keep the route inside the edge.
const rectOutline = ([,x,y,w,h,angle=0,r=0]) => {
  if (![x,y,w,h,angle,r].every(Number.isFinite) || w<=0 || h<=0 || angle!==0 || r<0 || r>Math.min(w,h)/2)
    throw Error('无法确认旋转矩形或圆角尺寸');
  if (!r) return [{x,y},{x:x+w,y},{x:x+w,y:y-h},{x,y:y-h}];
  const pts=[];
  for (const [cx,cy,start] of [[x+w-r,y-r,90],[x+w-r,y-h+r,0],[x+r,y-h+r,-90],[x+r,y-r,-180]]) {
    for (let i=0;i<=12;i++) {
      const a=(start-90*i/12)*Math.PI/180;
      pts.push({x:cx+r*Math.cos(a),y:cy+r*Math.sin(a)});
    }
  }
  return pts;
};
const padGeometry = (g, hole, layer, rotation, cx, cy) => {
  const type = String(g?.[0] || '').toUpperCase();
  const drill = Array.isArray(hole) ? Number(hole[1]) : NaN;
  let w = Number(g?.[1]);
  const h = Number(g?.[2]);
  const throughHole = layer === 12 && drill > 0;
  // 4.1.140 returns straight polygon paths in absolute canvas coordinates.
  // Keep the routing obstacle centred on the actual pad. Never double-rotate.
  if (type === 'POLYGON' && Array.isArray(g[1]) && Number.isFinite(cx) && Number.isFinite(cy)) {
    const path = g[1];
    if (path[2] !== 'L' || path.length < 7 || path.length % 2 !== 1 ||
        !path.every((v,i) => i === 2 || Number.isFinite(v))) throw Error('无法确认多边形焊盘路径');
    const coords = path.filter(Number.isFinite);
    const xs = coords.filter((_,i)=>i%2===0), ys = coords.filter((_,i)=>i%2===1);
    if (cx < Math.min(...xs)-0.1 || cx > Math.max(...xs)+0.1 ||
        cy < Math.min(...ys)-0.1 || cy > Math.max(...ys)+0.1) throw Error('多边形焊盘坐标基准不一致');
    const spanX = 2*Math.max(...xs.map(x=>Math.abs(x-cx)));
    const spanY = 2*Math.max(...ys.map(y=>Math.abs(y-cy)));
    return {width:spanX,height:spanY,spanX,spanY,throughHole,rotation:0};
  }
  if (throughHole && (type === 'ELLIPSE' || type === 'OVAL') && w > 0 &&
      w < drill * 0.2 && w / 0.0254 >= drill - 0.1 && h >= drill - 0.1) {
    w = w / 0.0254;
  }
  const angle = rotation * Math.PI / 180;
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  return {width:w, height:h, throughHole, rotation,
    spanX: w * c + h * s, spanY: w * s + h * c};
};
`;
