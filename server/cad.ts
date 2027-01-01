import express from 'express';
import { promises as fs, existsSync, readFileSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import type { EdaProject } from '../src/types/eda.ts';
import { invokeScript } from '../src/lib/lcedaExecutor.ts';
import { ask } from './liveReview.ts';
import {
  ENCLOSURE_PURPOSE_PRESETS,
  generatePurposeEnclosure,
  type EnclosureDesignInput,
  type EnclosureDesignSpec,
} from '../src/lib/enclosureGenerator.ts';

const workspaceRoot = path.resolve('.');
const root = path.resolve('.cache', 'cad');
const designsRoot = path.resolve('designs');
const dataCadRoot = path.resolve('data', 'cad-models');
const python = path.resolve('.cad-env', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const worker = path.resolve('scripts/cad-model.py');
const maxBytes = 64 * 1024 * 1024;

const ALLOWED_MODEL_FILES = [
  'source.step',
  'preview.stl',
  'model.step',
  'base.step',
  'lid.step',
  'assembly.step',
  'base.stl',
  'lid.stl',
  'pcb.stl',
  'assembly.stl',
  'enclosure.scad',
  'enclosure_build123d.py',
  'spec.json',
];

export type CadModelSpec = Partial<EnclosureDesignSpec> & {
  lcdWindow?: {
    pcbX0Mm?: number;
    pcbY0Mm?: number;
    pcbX1Mm?: number;
    pcbY1Mm?: number;
    shellX0Mm: number;
    shellY0Mm: number;
    shellX1Mm: number;
    shellY1Mm: number;
    widthMm: number;
    heightMm: number;
    aaMm?: number[];
    clearancePerSideMm?: number;
    watertightLidStl?: boolean;
    lidTriangles?: number;
  };
  prismHolder?: {
    prismMm: number[];
    innerMm?: number[];
    outerMm?: number[];
    wallMm?: number;
    heightMm?: number;
    restingLedgePerSideMm?: number;
    shellInnerBounds: number[];
    shellOuterBounds?: number[];
    zRangeMm: number[];
    watertight?: boolean;
    unmatchedEdges?: number;
  };
  rearDisplay?: {
    pcbMm: number[];
    panelMm?: number[];
    glassMm?: number[];
    activeMm?: number[];
    holeDiameterMm?: number;
    holes?: number;
    headerSideHeightMm?: number;
    pinRowFromEdgeMm?: number | null;
    nominalRowOffsetMm?: number;
    standOffMm?: number;
  };
};

export type CadModelAssemblyInfo = {
  hasBase: boolean;
  hasLid: boolean;
  hasPcbStl: boolean;
  hasPreview: boolean;
  hasStep: boolean;
};

export type Model = {
  id: string;
  operation: 'inspect' | 'enclosure' | 'bore' | 'purpose_enclosure' | 'agent_assembly';
  size: number[];
  solids: number;
  label?: string;
  source?: 'workspace_agent' | 'agent_tool' | 'workbench_ui' | 'step_edit';
  sourcePath?: string;
  updatedAt?: string;
  project?: string;
  spec?: CadModelSpec;
  triangleCounts?: { base: number; lid: number; preview: number };
  files?: string[];
  assembly?: CadModelAssemblyInfo;
};

const models = new Map<string, Model>();
const modelDirs = new Map<string, string>();
const cadSseClients = new Set<express.Response>();
let watcher: FSWatcher | null = null;
let watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastWatchedFile = '';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function readBinaryStlSize(fullPath: string): { size: number[]; tris: number } | null {
  try {
    const buf = readFileSync(fullPath);
    if (buf.length < 84) return null;
    const tris = buf.readUInt32LE(80);
    if (tris === 0 || 84 + tris * 50 !== buf.length) return null;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < tris; i++) {
      const o = 84 + i * 50;
      for (let v = 0; v < 3; v++) {
        const x = buf.readFloatLE(o + 12 + v * 12);
        const y = buf.readFloatLE(o + 16 + v * 12);
        const z = buf.readFloatLE(o + 20 + v * 12);
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
    }
    if (![x0, x1, y0, y1, z0, z1].every(Number.isFinite)) return null;
    return { size: [round2(x1 - x0), round2(y1 - y0), round2(z1 - z0)], tris };
  } catch {
    return null;
  }
}

function isPathInside(parentDir: string, targetPath: string): boolean {
  const rel = path.relative(parentDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function makeWorkspaceModelId(absDir: string): string {
  const rel = path.relative(workspaceRoot, absDir).replace(/\\/g, '/');
  const clean = rel
    .replace(/^designs\//i, '')
    .replace(/^data\/cad-models\//i, 'data-')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `ws-${clean || 'model'}`;
}

function buildAssemblyInfo(presentFiles: string[]): CadModelAssemblyInfo {
  const set = new Set(presentFiles);
  return {
    hasBase: set.has('base.stl'),
    hasLid: set.has('lid.stl'),
    hasPcbStl: set.has('pcb.stl'),
    hasPreview: set.has('preview.stl') || set.has('assembly.stl'),
    hasStep: set.has('base.step') || set.has('lid.step') || set.has('assembly.step') || set.has('model.step') || set.has('source.step'),
  };
}

function inspectModelDirectory(
  absDir: string,
  opts: {
    id?: string;
    label?: string;
    source: NonNullable<Model['source']>;
    projectName?: string;
    specOverride?: CadModelSpec;
  }
): Model | null {
  if (!existsSync(absDir)) return null;
  let stat;
  try {
    stat = statSync(absDir);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return null;

  const presentFiles = ALLOWED_MODEL_FILES.filter((f) => existsSync(path.join(absDir, f)));
  const hasAnyMesh = presentFiles.some((f) => f.endsWith('.stl'));
  if (!hasAnyMesh) return null;

  let maxMtime = 0;
  for (const f of presentFiles) {
    try {
      const m = statSync(path.join(absDir, f)).mtimeMs;
      if (m > maxMtime) maxMtime = m;
    } catch {
      // ignore
    }
  }

  let spec: CadModelSpec | undefined = opts.specOverride;
  if (!spec && presentFiles.includes('spec.json')) {
    try {
      spec = JSON.parse(readFileSync(path.join(absDir, 'spec.json'), 'utf8')) as CadModelSpec;
    } catch {
      // ignore corrupt spec.json
    }
  }

  const baseStlInfo = presentFiles.includes('base.stl') ? readBinaryStlSize(path.join(absDir, 'base.stl')) : null;
  const lidStlInfo = presentFiles.includes('lid.stl') ? readBinaryStlSize(path.join(absDir, 'lid.stl')) : null;
  const previewStlInfo = presentFiles.includes('preview.stl')
    ? readBinaryStlSize(path.join(absDir, 'preview.stl'))
    : presentFiles.includes('assembly.stl')
      ? readBinaryStlSize(path.join(absDir, 'assembly.stl'))
      : null;

  let size: number[] = [0, 0, 0];
  if (
    spec?.outer &&
    Number.isFinite(spec.outer.lengthXMm) &&
    Number.isFinite(spec.outer.widthYMm) &&
    Number.isFinite(spec.outer.totalHeightZMm)
  ) {
    size = [
      round2(spec.outer.lengthXMm),
      round2(spec.outer.widthYMm),
      round2(spec.outer.totalHeightZMm),
    ];
  } else if (previewStlInfo) {
    size = previewStlInfo.size;
  } else if (baseStlInfo) {
    size = baseStlInfo.size;
  } else if (lidStlInfo) {
    size = lidStlInfo.size;
  }

  const relPath = path.relative(workspaceRoot, absDir).replace(/\\/g, '/');
  const id = opts.id || makeWorkspaceModelId(absDir);
  const segs = relPath.split('/').filter(Boolean);
  const guessedProject =
    opts.projectName ||
    spec?.projectName ||
    (segs[0] === 'designs' && segs[1] ? segs[1] : segs[segs.length - 1] || 'PCB');
  const shortProj = guessedProject.replace(/-S3-v2.*$/i, '');
  const label = opts.label || `主 Agent · ${shortProj} 外壳`;
  const solids = (presentFiles.includes('base.stl') ? 1 : 0) + (presentFiles.includes('lid.stl') ? 1 : 0) || 1;
  const assembly = buildAssemblyInfo(presentFiles);

  const model: Model = {
    id,
    operation: 'agent_assembly',
    size,
    solids,
    label,
    source: opts.source,
    sourcePath: relPath,
    updatedAt: new Date(maxMtime || Date.now()).toISOString(),
    project: guessedProject,
    spec,
    triangleCounts:
      baseStlInfo || lidStlInfo || previewStlInfo
        ? {
            base: baseStlInfo?.tris ?? 0,
            lid: lidStlInfo?.tris ?? 0,
            preview: previewStlInfo?.tris ?? (baseStlInfo?.tris ?? 0) + (lidStlInfo?.tris ?? 0),
          }
        : undefined,
    files: presentFiles,
    assembly,
  };
  models.set(id, model);
  modelDirs.set(id, absDir);
  return model;
}

export function broadcastCadEvent(type: 'catalog_updated' | 'model_synced', model?: Model): void {
  const payload = JSON.stringify({
    type,
    model,
    total: models.size,
    timestamp: new Date().toISOString(),
  });
  const frame = `event: ${type}\ndata: ${payload}\n\n`;
  for (const client of cadSseClients) {
    try {
      client.write(frame);
    } catch {
      cadSseClients.delete(client);
    }
  }
}

function collectEnclosureDirs(dir: string, depth: number, results: string[]): void {
  if (depth > 3 || !existsSync(dir)) return;
  let entries;
  try {
    entries = readdirSyncSafe(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory) continue;
    const name = entry.name;
    // Skip evidence archive backups and build caches so only live project enclosures appear.
    if (/^(evidence|node_modules|\.git|\.pio|\.cache|before|after)$/i.test(name)) continue;
    const full = path.join(dir, name);
    if (name.toLowerCase() === 'enclosure') {
      results.push(full);
      continue;
    }
    if (depth < 2) collectEnclosureDirs(full, depth + 1, results);
  }
}

function readdirSyncSafe(dir: string): Array<{ name: string; isDirectory: boolean }> {
  try {
    return readdirSync(dir, { withFileTypes: true }).map((d) => ({ name: d.name, isDirectory: d.isDirectory() }));
  } catch {
    return [];
  }
}

export function scanWorkspaceModels(): Model[] {
  const found: Model[] = [];

  // 1. Active workspace main-agent enclosure folders (designs/**/enclosure, excluding evidence/)
  const encDirs: string[] = [];
  collectEnclosureDirs(designsRoot, 0, encDirs);
  if (existsSync(dataCadRoot)) {
    for (const d of readdirSyncSafe(dataCadRoot)) {
      if (d.isDirectory) encDirs.push(path.join(dataCadRoot, d.name));
    }
  }
  for (const dir of encDirs) {
    const existing = models.get(makeWorkspaceModelId(dir));
    const item = inspectModelDirectory(dir, {
      source: 'workspace_agent',
      label: existing?.source === 'workspace_agent' ? existing.label : undefined,
    });
    if (item) found.push(item);
  }

  // 2. Also hydrate recent .cache/cad/*/version.json entries (up to 20 newest)
  if (existsSync(root)) {
    const cachedEntries: Array<{ model: Model; dir: string; mtime: number }> = [];
    for (const d of readdirSyncSafe(root)) {
      if (!d.isDirectory) continue;
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(d.name)) continue;
      const dir = path.join(root, d.name);
      const verPath = path.join(dir, 'version.json');
      if (!existsSync(verPath)) continue;
      try {
        const raw = JSON.parse(readFileSync(verPath, 'utf8')) as Model;
        if (
          raw.id !== d.name ||
          !['inspect', 'bore', 'enclosure', 'purpose_enclosure', 'agent_assembly'].includes(raw.operation) ||
          !Array.isArray(raw.size) ||
          raw.size.length !== 3 ||
          !raw.size.every(Number.isFinite)
        ) {
          continue;
        }
        const presentFiles = ALLOWED_MODEL_FILES.filter((f) => existsSync(path.join(dir, f)));
        if (!presentFiles.includes('preview.stl')) continue;
        const mtime = statSync(verPath).mtimeMs;
        const enriched: Model = {
          ...raw,
          project: raw.project || raw.spec?.projectName,
          files: presentFiles,
          assembly: raw.assembly || buildAssemblyInfo(presentFiles),
          updatedAt: raw.updatedAt || new Date(mtime).toISOString(),
          source: raw.source || (raw.operation === 'purpose_enclosure' ? 'agent_tool' : 'step_edit'),
          label:
            raw.label ||
            (raw.operation === 'purpose_enclosure'
              ? `${raw.spec?.presetName?.split('（')[0] || 'AI 定制外壳'} (${raw.size.join('×')}mm)`
              : raw.operation === 'bore'
                ? '贯穿孔零件'
                : raw.operation === 'enclosure'
                  ? '底壳与上盖'
                  : 'STEP 模型'),
        };
        cachedEntries.push({ model: enriched, dir, mtime });
      } catch {
        continue;
      }
    }
    cachedEntries
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 20)
      .forEach(({ model, dir }) => {
        models.set(model.id, model);
        modelDirs.set(model.id, dir);
        found.push(model);
      });
  }

  return getCadCatalog();
}

export function getCadCatalog(): Model[] {
  const list = [...models.values()];
  list.sort((a, b) => {
    const ta = Date.parse(a.updatedAt || '') || 0;
    const tb = Date.parse(b.updatedAt || '') || 0;
    return tb - ta;
  });
  return list;
}

export function getModelUrls(model: Model): Record<string, string> {
  const urls: Record<string, string> = {};
  for (const f of model.files || []) {
    urls[f] = `/api/cad/${model.id}/${f}`;
  }
  return urls;
}

export async function syncAgentEnclosureModel(input: {
  directory?: string;
  label?: string;
  projectName?: string;
  spec?: CadModelSpec;
}): Promise<Model & { urls: Record<string, string> }> {
  if (!input.directory || typeof input.directory !== 'string') {
    throw new Error('缺少 directory 参数（例如 designs/TideBot/enclosure）');
  }
  const absDir = path.resolve(workspaceRoot, input.directory);
  const allowedRoots = [designsRoot, dataCadRoot, root];
  if (!allowedRoots.some((r) => isPathInside(r, absDir))) {
    throw new Error('安全限制：仅允许同步 designs/、data/cad-models/ 或 .cache/cad/ 目录下的 3D 模型');
  }
  const model = inspectModelDirectory(absDir, {
    label: input.label?.trim() || undefined,
    projectName: input.projectName?.trim() || undefined,
    specOverride: input.spec,
    source: 'workspace_agent',
  });
  if (!model) {
    throw new Error(`目录 ${input.directory} 中未找到有效的 STL 模型文件（preview.stl / base.stl / lid.stl）`);
  }
  broadcastCadEvent('model_synced', model);
  return { ...model, urls: getModelUrls(model) };
}

function startDesignsWatcher(): void {
  if (watcher || !existsSync(designsRoot)) return;
  try {
    watcher = watch(designsRoot, { recursive: true }, (_eventType, filename) => {
      if (!filename) return;
      const norm = String(filename).replace(/\\/g, '/');
      if (/evidence|before|after|\.pio/i.test(norm)) return;
      if (!/enclosure\/[^/]+\.(stl|step|stp|json|scad|py)$/i.test(norm)) return;
      lastWatchedFile = norm;
      if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
      watchDebounceTimer = setTimeout(() => {
        try {
          const encRel = lastWatchedFile.replace(/\/[^/]+$/, '');
          const absDir = path.resolve(designsRoot, encRel);
          if (!isPathInside(designsRoot, absDir)) return;
          const synced = inspectModelDirectory(absDir, { source: 'workspace_agent' });
          if (synced) broadcastCadEvent('model_synced', synced);
        } catch {
          // ignore transient write errors
        }
      }, 500);
    });
    watcher.on?.('error', () => {
      // ignore watcher errors on network/virtual filesystems
    });
  } catch {
    watcher = null;
  }
}

export async function createPurposeEnclosureArtifact(
  project: EdaProject | null | undefined,
  input: EnclosureDesignInput = {},
  source: NonNullable<Model['source']> = 'agent_tool'
): Promise<Model & { urls: Record<string, string> }> {
  const bundle = generatePurposeEnclosure(project, input);
  const id = randomUUID();
  const dir = path.join(root, id);
  await fs.mkdir(dir, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(dir, 'preview.stl'), bundle.previewStl),
    fs.writeFile(path.join(dir, 'base.stl'), bundle.baseStl),
    fs.writeFile(path.join(dir, 'lid.stl'), bundle.lidStl),
    fs.writeFile(path.join(dir, 'enclosure.scad'), bundle.openscadSource, 'utf8'),
    fs.writeFile(path.join(dir, 'enclosure_build123d.py'), bundle.build123dSource, 'utf8'),
    fs.writeFile(path.join(dir, 'spec.json'), JSON.stringify(bundle.spec, null, 2), 'utf8'),
  ]);
  const files = ['preview.stl', 'base.stl', 'lid.stl', 'enclosure.scad', 'enclosure_build123d.py', 'spec.json'];
  const size = [
    bundle.spec.outer.lengthXMm,
    bundle.spec.outer.widthYMm,
    bundle.spec.outer.totalHeightZMm,
  ];
  const result: Model = {
    id,
    operation: 'purpose_enclosure',
    size,
    solids: 2,
    label: `${bundle.spec.presetName?.split('（')[0] || 'AI 定制外壳'} (${size.join('×')}mm)`,
    source,
    updatedAt: new Date().toISOString(),
    project: project?.capture?.pcbDocumentId || project?.id || project?.name,
    spec: bundle.spec,
    triangleCounts: bundle.triangleCounts,
    files,
    assembly: buildAssemblyInfo(files),
  };
  await fs.writeFile(path.join(dir, 'version.json'), JSON.stringify(result));
  models.set(id, result);
  modelDirs.set(id, dir);
  broadcastCadEvent('model_synced', result);
  return { ...result, urls: getModelUrls(result) };
}

const ranges = { wall: [0.5, 15], gap: [0.1, 50], bottom: [0.5, 15], top: [0.5, 15] };
function validate(input: Record<string, number>) {
  for (const [key, [min, max]] of Object.entries(ranges))
    if (!Number.isFinite(input?.[key]) || input[key] < min || input[key] > max)
      throw Error('参数超出范围，请检查壁厚、间隙和上下盖厚度');
}

// Use a printable, JSON-safe radix-85 alphabet to fit compressed STEP in the 8 MiB CLI envelope.
const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~';
function unpack(text: string, length: number) {
  if (length <= 0 || length > 6650000 || text.length !== Math.ceil(length / 4) * 5) throw Error('传输长度异常');
  const data = Buffer.alloc((text.length / 5) * 4);
  for (let i = 0; i < text.length; i += 5) {
    let n = 0;
    for (let j = 0; j < 5; j++) {
      const digit = alphabet.indexOf(text[i + j]);
      if (digit < 0) throw Error('传输字符异常');
      n = n * 85 + digit;
    }
    data.writeUInt32BE(n, (i / 5) * 4);
  }
  return data.subarray(0, length);
}

export async function fromEditor(id: string, shell: boolean, sessionId: string) {
  const script = `
const id=${JSON.stringify(id)};
const tab=await eda.dmt_EditorControl.openDocument(id);
await eda.dmt_EditorControl.waitForDocumentReady(tab||id,15000);
const check=async()=>{if((await eda.dmt_SelectControl.getCurrentDocumentInfo())?.uuid!==id)throw Error('目标图页已切换')};
await check();
const f=await eda.pcb_ManufactureData.${shell ? "get3DShellFile('Shell','step')" : "get3DFile('PCB','step',['Component Model'],'Outfit',false)"};
await check();
if(!f || !f.size) return {empty:true};
if(f.size>67108864)return {large:true};
const stream=f.stream().pipeThrough(new CompressionStream('gzip'));
const reader=stream.getReader();
const parts=[];
let n=0;
while(true){
  const chunk=await reader.read();
  if(chunk.done)break;
  parts.push(chunk.value);
  n+=chunk.value.length;
}
if(n>6650000)return {large:true};
const chars=${JSON.stringify(alphabet)};
let word=0,pos=0,line='';
const lines=[];
for(const part of parts)for(const byte of part){
  word=word*256+byte;
  if(++pos===4){
    let group='';
    for(let j=0;j<5;j++){group=chars[word%85]+group;word=Math.floor(word/85)}
    line+=group;
    word=0;pos=0;
    if(line.length>=5000){lines.push(line);line=''}
  }
}
if(pos){
  word*=256**(4-pos);
  let group='';
  for(let j=0;j<5;j++){group=chars[word%85]+group;word=Math.floor(word/85)}
  line+=group;
}
lines.push(line);
return {data:lines.join(''),n,size:f.size};`;
  const r = await invokeScript(script, { sessionId, mutating: false, timeoutMs: 160000 });
  const file = r.value as { large?: boolean; n: number; size?: number; data?: string };
  if (file?.large) throw Error('文件超过客户端桥接上限，请在 EDA 导出 STEP 后通过文件导入');
  if (!r.ok || !file?.data)
    throw Error(shell ? '未取得原生外壳，请在 EDA 绘制外壳并确认预览后重试' : '未取得装配体，请核对活动 PCB 或手动导入 STEP');
  const bytes = gunzipSync(unpack(file.data, file.n), { maxOutputLength: maxBytes });
  if (bytes.length !== file.size) throw Error('STEP 传输长度核对失败');
  return bytes;
}

async function build(input: Buffer, options: Record<string, unknown>) {
  if (!existsSync(python)) throw Error('未安装本地 CadQuery 环境');
  if (input.length > maxBytes || !input.subarray(0, 1024).includes('ISO-10303-21'))
    throw Error('请使用不超过 64 MiB 的 STEP 文件');
  const id = randomUUID(),
    dir = path.join(root, id);
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.writeFile(path.join(dir, 'source.step'), input);
    const result = await new Promise<Model>((resolve, reject) => {
      const child = execFile(
        python,
        ['-I', worker],
        { cwd: dir, windowsHide: true, timeout: 180000, maxBuffer: 2 ** 20 },
        (err, out, stderr) => {
          if (err)
            return reject(
              Error(
                stderr.includes('SINGLE_PART')
                  ? '钻孔需单个实体，请导入独立零件'
                  : stderr.includes('NO_CUT') || stderr.includes('EDGE')
                    ? '孔越界、未切到材料或拆分了实体，请调整孔位'
                    : stderr.includes('INVALID_')
                      ? '尺寸无效或模型校验失败'
                      : stderr.includes('READBACK_FAILED')
                        ? 'STEP 回读未通过'
                        : '建模失败，请检查文件是否包含有效实体和本机 CadQuery 环境'
              )
            );
          try {
            resolve(JSON.parse(out.trim().split('\n').pop()!));
          } catch {
            reject(Error('无法确认建模结果'));
          }
        }
      );
      child.stdin?.on('error', () => {});
      child.stdin?.end(JSON.stringify(options));
    });
    const presentFiles = ALLOWED_MODEL_FILES.filter((f) => existsSync(path.join(dir, f)));
    result.id = id;
    result.source = 'step_edit';
    result.updatedAt = new Date().toISOString();
    result.files = presentFiles;
    result.assembly = buildAssemblyInfo(presentFiles);
    Object.assign(result, { options });
    await fs.writeFile(path.join(dir, 'version.json'), JSON.stringify(result));
    models.set(id, result);
    modelDirs.set(id, dir);
    broadcastCadEvent('model_synced', result);
    return result;
  } catch (e) {
    await fs.rm(dir, { recursive: true, force: true });
    throw e;
  }
}

export function registerCad(app: express.Express, latest: () => EdaProject | undefined) {
  scanWorkspaceModels();
  startDesignsWatcher();

  const api = express.Router();
  let running = false;
  api.use((req, res, next) => {
    if (
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') ||
      !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.get('host') ?? '') ||
      (req.get('Origin') && req.get('Origin') !== 'http://' + req.get('host')) ||
      (req.method === 'POST' && req.get('X-Workbench') !== 'CAD')
    )
      return res.sendStatus(403);
    res.set('Cache-Control', 'no-store');
    next();
  });

  api.get('/presets', (_req, res) => {
    res.json({ ok: true, presets: Object.values(ENCLOSURE_PURPOSE_PRESETS) });
  });

  api.get('/catalog', (_req, res) => {
    const list = scanWorkspaceModels();
    res.json({ ok: true, models: list });
  });

  api.get('/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    cadSseClients.add(res);
    res.write(
      `event: connected\ndata: ${JSON.stringify({ ok: true, total: models.size, timestamp: new Date().toISOString() })}\n\n`
    );
    const timer = setInterval(() => {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        clearInterval(timer);
        cadSseClients.delete(res);
      }
    }, 25000);
    timer.unref?.();
    req.on('close', () => {
      clearInterval(timer);
      cadSseClients.delete(res);
    });
  });

  api.post('/refresh', (_req, res) => {
    const list = scanWorkspaceModels();
    broadcastCadEvent('catalog_updated');
    res.json({ ok: true, models: list });
  });

  api.post('/restore', async (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length > 30) return res.sendStatus(400);
    const restored: Model[] = [];
    for (const id of new Set(ids)) {
      if (typeof id !== 'string') continue;
      if (models.has(id) && modelDirs.has(id)) {
        restored.push(models.get(id)!);
        continue;
      }
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) continue;
      try {
        const dir = path.join(root, id);
        const item = JSON.parse(await fs.readFile(path.join(dir, 'version.json'), 'utf8')) as Model;
        if (
          item.id !== id ||
          !['inspect', 'bore', 'enclosure', 'purpose_enclosure', 'agent_assembly'].includes(item.operation) ||
          !Array.isArray(item.size) ||
          item.size.length !== 3 ||
          !item.size.every(Number.isFinite)
        )
          continue;
        const files = ALLOWED_MODEL_FILES.filter((file) => existsSync(path.join(dir, file)));
        if (!files.includes('preview.stl')) continue;
        item.files = files;
        item.assembly = item.assembly || buildAssemblyInfo(files);
        models.set(id, item);
        modelDirs.set(id, dir);
        restored.push(item);
      } catch {
        continue;
      }
    }
    res.json(restored);
  });

  api.get('/:id/:file', (req, res) => {
    const { id, file } = req.params;
    if (!models.has(id) || !ALLOWED_MODEL_FILES.includes(file)) return res.sendStatus(404);
    const dir = modelDirs.get(id) || path.join(root, id);
    const fullPath = path.resolve(dir, file);
    if (!isPathInside(dir, fullPath) || !existsSync(fullPath)) return res.sendStatus(404);
    res.download(fullPath, file);
  });

  api.post('/:action', express.raw({ type: 'application/octet-stream', limit: maxBytes }), async (req, res) => {
    if (running) return res.status(409).json({ error: '已有建模任务在执行' });
    running = true;
    try {
      const action = req.params.action,
        b = req.body;
      if (action === 'purpose-enclosure') {
        const targetProject = b && typeof b === 'object' && b.project ? (b.project as EdaProject) : latest();
        const created = await createPurposeEnclosureArtifact(
          targetProject,
          (b || {}) as EnclosureDesignInput,
          'workbench_ui'
        );
        return res.json(created);
      }
      if (action === 'import' && Buffer.isBuffer(b)) return res.json(await build(b, { operation: 'inspect' }));
      if (action === 'pcb' || action === 'shell') {
        const { pcbDocumentId: id, sessionId } = latest()?.capture ?? {};
        if (!id || !sessionId || sessionId !== b.sessionId || id !== b.pcbDocumentId)
          throw Error('请先在工作台重新采集对应 PCB');
        return res.json(
          await build(await fromEditor(id, action === 'shell', sessionId), {
            operation: 'inspect',
            pcbDocumentId: id,
            sessionId,
            action,
          })
        );
      }
      const source = models.get(b.id);
      if (!source) throw Error('找不到当前模型，请重新导入');
      if (action === 'plan' && b.approved === true) {
        const controller = new AbortController();
        res.on('close', () => controller.abort());
        const goal = ['减小外形', '增加刚度', '预留装配空间'].find((v) => v === b.goal);
        if (!goal) throw Error('未选择建模目标');
        const plan = await ask(
          '为实体包围盒设计矩形底壳和平盖，目标为' +
            goal +
            '。仅输出 {"answer":"中文建议并说明限制","delegate":{"gap":数值,"wall":数值,"bottom":数值,"top":数值}}。全部单位 mm，gap 为各面装配余量 0.1–50，wall 侧壁、bottom 底板和 top 盖板厚度均 0.5–15。不得声称已验证强度。',
          { sizeMm: source.size, solids: source.solids },
          controller.signal
        );
        validate(plan.choice);
        return res.json(plan);
      }
      if (!['enclosure', 'bore'].includes(action)) throw Error('未知建模操作');
      if (action === 'enclosure') validate(b);
      const part =
        source.operation === 'inspect'
          ? 'source.step'
          : (source.operation === 'enclosure' || source.operation === 'agent_assembly') &&
              ['base.step', 'lid.step'].includes(b.part)
            ? b.part
            : 'model.step';
      const sourceDir = modelDirs.get(source.id) || path.join(root, source.id);
      const data = await fs.readFile(path.join(sourceDir, part));
      res.json(
        await build(data, {
          operation: action,
          parent: source.id,
          part,
          wall: b.wall,
          gap: b.gap,
          bottom: b.bottom,
          top: b.top,
          x: b.x,
          y: b.y,
          diameter: b.diameter,
        })
      );
    } catch (err) {
      res.status(422).json({
        error:
          err instanceof Error && /^[\u4e00-\u9fff]/.test(err.message)
            ? err.message
            : '无法读取模型或完成建模，请检查数据和依赖',
      });
    } finally {
      running = false;
    }
  });
  app.use('/api/cad', api);
}
