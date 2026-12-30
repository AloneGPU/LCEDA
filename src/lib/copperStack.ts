// Editor layer count and physical laminate can diverge after a layer-count edit.
// Native IDs are not stack positions (2 is the bottom even on a four-layer board).
export interface CopperStack {
  count: number
  copper: { id: number; name: string; thicknessMil: number }[]
  dielectricMil: number[]
  totalMil: number
}
export function stackIssue(s: CopperStack, requested: number) {
  if (![2,4].includes(requested) || requested !== s.count || s.copper.length !== s.count)
    return '设计、编辑器与物理叠层的层数不一致或不受支持'
  const ids = s.copper.map(l=>l.id)
  if (ids[0] !== 1 || ids.at(-1) !== 2 || new Set(ids).size !== requested ||
      ids.slice(1,-1).some(id=>!Number.isInteger(id)||id<15||id>44))
    return '铜层顺序或层标识异常'
  if (s.dielectricMil.length !== requested-1 ||
      [...s.dielectricMil, ...s.copper.map(l=>l.thicknessMil),s.totalMil].some(n=>!Number.isFinite(n)||n<=0))
    return '叠层厚度信息不完整'
  return null
}
export const READ_COPPER_STACK = `
const readStack = async () => {
  const stack = await eda.pcb_Layer.getStackup()
  if (stack.unit !== 'mil') throw Error('未知叠层单位')
  return {
    count: await eda.pcb_Layer.getTheNumberOfCopperLayers(),
    copper: stack.layers.filter(l=>l.kind==='copper').map(l=>({id:l.layerId,name:l.layerName,thicknessMil:l.thickness})),
    dielectricMil:stack.layers.filter(l=>l.kind==='dielectric').map(l=>l.thickness),
    totalMil:stack.totalThickness,
  }
}
`
