import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import type { EdaProject } from '../types/eda';
import type { EnclosureDesignSpec } from '../lib/enclosureGenerator';

export type CadPreviewSpec = Partial<EnclosureDesignSpec> & {
  lcdWindow?: {
    shellX0Mm: number;
    shellY0Mm: number;
    shellX1Mm: number;
    shellY1Mm: number;
    widthMm: number;
    heightMm: number;
    aaMm?: number[];
  };
  prismHolder?: {
    prismMm: number[];
    shellInnerBounds: number[];
    zRangeMm: number[];
  };
  rearDisplay?: {
    pcbMm: number[];
    panelMm?: number[];
    glassMm?: number[];
    activeMm?: number[];
    standOffMm?: number;
  };
};

export interface CadAssemblyVisibility {
  base: boolean;
  lid: boolean;
  pcb: boolean;
  optics: boolean;
}

export interface CadCameraPreset {
  view: 'iso' | 'front' | 'back' | 'top' | 'bottom';
  seq: number;
}

export interface CadPreviewProps {
  url: string;
  baseUrl?: string;
  lidUrl?: string;
  pcbUrl?: string;
  spec?: CadPreviewSpec;
  project?: EdaProject | null;
  viewMode?: 'assembly' | 'preview';
  explodeMm?: number;
  xrayShell?: boolean;
  visibility?: CadAssemblyVisibility;
  cameraPreset?: CadCameraPreset;
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh | THREE.LineSegments;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mat = (mesh as THREE.Mesh).material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => m.dispose());
    } else if (mat) {
      mat.dispose();
    }
  });
}

function applyShellMaterialStyle(materials: THREE.MeshStandardMaterial[], xray: boolean): void {
  for (const m of materials) {
    m.transparent = xray;
    m.opacity = xray ? 0.32 : 1.0;
    m.depthWrite = !xray;
    m.needsUpdate = true;
  }
}

function createProceduralPcbGroup(
  spec: CadPreviewSpec | undefined,
  project: EdaProject | null | undefined,
  outerX: number,
  outerY: number,
  bottomMm: number,
  bottomHeadroomMm: number
): THREE.Group {
  const grp = new THREE.Group();
  const boardW = spec?.board?.widthMm || project?.board?.widthMm || Math.max(20, outerX - 6);
  const boardH = spec?.board?.heightMm || project?.board?.heightMm || Math.max(20, outerY - 6);
  const pcbT = spec?.board?.thicknessMm || 1.6;
  const ox = (outerX - boardW) / 2;
  const oy = (outerY - boardH) / 2;
  const zPcbBottom = bottomMm + bottomHeadroomMm;
  const isFlipped =
    Boolean(spec?.rearDisplay) || /翻转|翻面/.test(spec?.purposeText || '');

  // FR-4 PCB substrate
  const boardGeo = new THREE.BoxGeometry(boardW, boardH, pcbT);
  const boardMat = new THREE.MeshStandardMaterial({
    color: 0x15803d,
    roughness: 0.48,
    metalness: 0.1,
  });
  const boardMesh = new THREE.Mesh(boardGeo, boardMat);
  boardMesh.position.set(ox + boardW / 2, oy + boardH / 2, zPcbBottom + pcbT / 2);
  grp.add(boardMesh);

  // Subtle gold perimeter border on PCB top/bottom
  const edgesGeo = new THREE.EdgesGeometry(boardGeo);
  const edgesMat = new THREE.LineBasicMaterial({ color: 0x86efac, transparent: true, opacity: 0.5 });
  const edgesLine = new THREE.LineSegments(edgesGeo, edgesMat);
  edgesLine.position.copy(boardMesh.position);
  grp.add(edgesLine);

  // Mounting hole rings
  const ringMat = new THREE.MeshStandardMaterial({ color: 0xeab308, metalness: 0.75, roughness: 0.28 });
  for (const h of spec?.mountingHoles || []) {
    const ringGeo = new THREE.CylinderGeometry(h.holeDiaMm / 2 + 1.0, h.holeDiaMm / 2 + 1.0, pcbT + 0.18, 20);
    ringGeo.rotateX(Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(ox + h.xMm, oy + h.yMm, zPcbBottom + pcbT / 2);
    grp.add(ring);

    const holeGeo = new THREE.CylinderGeometry(h.holeDiaMm / 2, h.holeDiaMm / 2, pcbT + 0.28, 16);
    holeGeo.rotateX(Math.PI / 2);
    const holeMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.9 });
    const hole = new THREE.Mesh(holeGeo, holeMat);
    hole.position.set(ox + h.xMm, oy + h.yMm, zPcbBottom + pcbT / 2);
    grp.add(hole);
  }

  // Connector / cutout-aligned 3D proxy blocks so user can verify alignment with wall openings
  const metalMat = new THREE.MeshStandardMaterial({ color: 0xd1d5db, metalness: 0.72, roughness: 0.26 });
  const blackMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65, metalness: 0.1 });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.55 });
  const goldMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.8, roughness: 0.25 });

  for (const c of spec?.cutouts || []) {
    const isUsb = /USB|TYPE-?C/i.test(c.label);
    const isSwitch = /SW|BOOT|RST|KEY|BTN/i.test(c.label);
    const isJst = /GH1|JST|BAT|PH2|XH2/i.test(c.label);
    const span = Math.max(4, Math.min(c.widthMm - 1.4, 14));
    const depth = isUsb ? 7.2 : isSwitch ? 4.2 : 6.0;
    const h = Math.max(2.2, Math.min(c.heightMm - 1.4, isUsb ? 3.2 : 4.2));
    // Compute z in shell coordinates: cutout zBottomMm can be negative when flipped (relative to PCB bottom)
    const rawZBottom = bottomMm + bottomHeadroomMm + c.zBottomMm;
    const cz = c.zBottomMm < 0
      ? rawZBottom + c.heightMm / 2
      : Math.max(zPcbBottom + pcbT + h / 2, rawZBottom + h / 2);

    const sx = c.side === 'front' || c.side === 'back' ? span : depth;
    const sy = c.side === 'front' || c.side === 'back' ? depth : span;
    let cx = ox + boardW / 2;
    let cy = oy + boardH / 2;
    if (c.side === 'front') {
      cx = ox + c.offsetMm;
      cy = oy + depth / 2 - 0.8;
    } else if (c.side === 'back') {
      cx = ox + c.offsetMm;
      cy = oy + boardH - depth / 2 + 0.8;
    } else if (c.side === 'left') {
      cx = ox + depth / 2 - 0.8;
      cy = oy + c.offsetMm;
    } else {
      cx = ox + boardW - depth / 2 + 0.8;
      cy = oy + c.offsetMm;
    }

    const bodyGeo = new THREE.BoxGeometry(sx, sy, h);
    const bodyMat = isUsb ? metalMat : isJst ? whiteMat : blackMat;
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.set(cx, cy, cz);
    grp.add(body);

    if (isSwitch) {
      const capGeo = new THREE.CylinderGeometry(1.3, 1.3, 1.8, 12);
      if (c.side === 'left' || c.side === 'right') capGeo.rotateZ(Math.PI / 2);
      else capGeo.rotateX(Math.PI / 2);
      const cap = new THREE.Mesh(capGeo, goldMat);
      cap.position.set(
        c.side === 'left' ? ox - 0.4 : c.side === 'right' ? ox + boardW + 0.4 : cx,
        c.side === 'front' ? oy - 0.4 : c.side === 'back' ? oy + boardH + 0.4 : cy,
        cz
      );
      grp.add(cap);
    }
  }

  // Main MCU shield proxy block when project dimensions match or spec is TideBot ESP32-S3
  const mcuFp = project?.pcb?.footprints?.find((f) => /ESP32|WROOM|STM32/i.test(`${f.name} ${f.package}`));
  const mcuMatch =
    mcuFp &&
    Math.abs((project?.board?.widthMm ?? 0) - boardW) < 2.5 &&
    Math.abs((project?.board?.heightMm ?? 0) - boardH) < 2.5;
  if (mcuMatch || /ESP32|TideBot/i.test(`${spec?.projectName || ''} ${spec?.purposeText || ''}`)) {
    const mw = 18;
    const mh = 25.5;
    const mz = 3.2;
    const mcuGeo = new THREE.BoxGeometry(mw, mh, mz);
    const mcu = new THREE.Mesh(mcuGeo, metalMat);
    const mx = mcuMatch ? (isFlipped ? boardW - mcuFp!.x : mcuFp!.x) : boardW * 0.66;
    const my = mcuMatch ? mcuFp!.y : boardH * 0.52;
    const zPos = isFlipped ? zPcbBottom - mz / 2 : zPcbBottom + pcbT + mz / 2;
    mcu.position.set(ox + mx, oy + my, zPos);
    grp.add(mcu);
  }

  return grp;
}

function createOpticsGroup(
  spec: CadPreviewSpec | undefined,
  outerX: number,
  outerY: number,
  bottomMm: number,
  bottomHeadroomMm: number,
  lidZClosed: number
): { screenGroup: THREE.Group; prismGroup: THREE.Group } {
  const screenGroup = new THREE.Group();
  const prismGroup = new THREE.Group();
  const pcbT = spec?.board?.thicknessMm || 1.6;
  const zPcbTop = bottomMm + bottomHeadroomMm + pcbT;

  if (spec?.rearDisplay || spec?.lcdWindow) {
    const w = spec?.rearDisplay?.pcbMm?.[0] ?? 32;
    const h = spec?.rearDisplay?.pcbMm?.[1] ?? 43.72;
    const aaW = spec?.rearDisplay?.activeMm?.[0] ?? spec?.lcdWindow?.aaMm?.[0] ?? 27.72;
    const aaH = spec?.rearDisplay?.activeMm?.[1] ?? spec?.lcdWindow?.aaMm?.[1] ?? 27.72;
    const standOff = spec?.rearDisplay?.standOffMm ?? 2.5;

    const cx = spec?.lcdWindow
      ? (spec.lcdWindow.shellX0Mm + spec.lcdWindow.shellX1Mm) / 2
      : outerX / 2;
    const cy = spec?.lcdWindow
      ? (spec.lcdWindow.shellY0Mm + spec.lcdWindow.shellY1Mm) / 2
      : outerY / 2;

    // Blue IPS carrier PCB
    const carrierGeo = new THREE.BoxGeometry(w, h, 1.2);
    const carrierMat = new THREE.MeshStandardMaterial({ color: 0x0369a1, roughness: 0.48, metalness: 0.15 });
    const carrier = new THREE.Mesh(carrierGeo, carrierMat);
    carrier.position.set(cx, cy + 1.2, zPcbTop + standOff + 0.6);
    screenGroup.add(carrier);

    // Dark glass active display panel
    const glassGeo = new THREE.BoxGeometry(aaW + 1.5, aaH + 1.5, 1.8);
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.18,
      metalness: 0.55,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.12,
    });
    const glass = new THREE.Mesh(glassGeo, glassMat);
    glass.position.set(cx, cy, zPcbTop + standOff + 2.1);
    screenGroup.add(glass);

    // Active screen inner glowing area
    const aaGeo = new THREE.PlaneGeometry(aaW, aaH);
    const aaMat = new THREE.MeshStandardMaterial({
      color: 0x0284c7,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.28,
      roughness: 0.22,
      side: THREE.DoubleSide,
    });
    const aa = new THREE.Mesh(aaGeo, aaMat);
    aa.position.set(cx, cy, zPcbTop + standOff + 3.05);
    screenGroup.add(aa);
  }

  if (spec?.prismHolder) {
    const [px, py, pz] = spec.prismHolder.prismMm || [30, 30, 30];
    const bounds = spec.prismHolder.shellInnerBounds;
    const cx = bounds && bounds.length === 4 ? (bounds[0] + bounds[2]) / 2 : outerX / 2;
    const cy = bounds && bounds.length === 4 ? (bounds[1] + bounds[3]) / 2 : outerY / 2;
    const zSeatLocal = spec.prismHolder.zRangeMm?.[0] ?? 4.2;

    const prismGeo = new THREE.BoxGeometry(px, py, pz);
    const prismMat = new THREE.MeshStandardMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.3,
      roughness: 0.1,
      metalness: 0.18,
      depthWrite: false,
    });
    const prismMesh = new THREE.Mesh(prismGeo, prismMat);
    prismMesh.position.set(cx, cy, lidZClosed + zSeatLocal + pz / 2);
    prismGroup.add(prismMesh);

    const edgesGeo = new THREE.EdgesGeometry(prismGeo);
    const edgesMat = new THREE.LineBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.9 });
    const prismEdges = new THREE.LineSegments(edgesGeo, edgesMat);
    prismEdges.position.copy(prismMesh.position);
    prismGroup.add(prismEdges);
  }

  return { screenGroup, prismGroup };
}

export function CadPreview({
  url,
  baseUrl,
  lidUrl,
  pcbUrl,
  spec,
  project,
  viewMode = 'assembly',
  explodeMm = 6,
  xrayShell = false,
  visibility = { base: true, lid: true, pcb: true, optics: true },
  cameraPreset,
}: CadPreviewProps) {
  const host = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState('');

  // Mutable refs for 60 FPS reactive updates without rebuilding WebGL scene
  const runtimeRef = useRef<{
    render: () => void;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    radius: number;
    baseGroup?: THREE.Group;
    lidGroup?: THREE.Group;
    pcbGroup?: THREE.Group;
    screenGroup?: THREE.Group;
    prismGroup?: THREE.Group;
    shellMats: THREE.MeshStandardMaterial[];
    lidZClosed: number;
  } | null>(null);

  const hasSeparateParts = viewMode === 'assembly' && Boolean(baseUrl || lidUrl);

  // Main scene + STL loader effect
  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setNote('当前浏览器无法启动 WebGL，请下载 STEP 查看');
      return;
    }
    el.appendChild(renderer.domElement);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setClearColor(0x0f1c2e);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 50000);
    camera.up.set(0, 0, 1);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;

    const hemi = new THREE.HemisphereLight(0xffffff, 0x64748b, 1.55);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.9);
    keyLight.position.set(-1.8, -2.5, 4.2);
    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.85);
    rimLight.position.set(2.5, 2.2, 1.5);
    scene.add(hemi, keyLight, rimLight);

    const assemblyRoot = new THREE.Group();
    scene.add(assemblyRoot);

    const render = () => renderer.render(scene, camera);
    controls.addEventListener('change', render);

    const observer = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight) return;
      renderer.setSize(el.clientWidth, el.clientHeight);
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      render();
    });
    observer.observe(el);

    const abort = new AbortController();
    const loader = new STLLoader();

    const fetchStl = async (target: string): Promise<THREE.BufferGeometry> => {
      const r = await fetch(target, { signal: abort.signal });
      if (!r.ok) throw Error('STL load failed');
      const data = await r.arrayBuffer();
      const geo = loader.parse(data);
      geo.computeVertexNormals();
      geo.computeBoundingBox();
      return geo;
    };

    const setIsoCamera = (radius: number) => {
      camera.position.set(1.05, -1.55, 1.25).normalize().multiplyScalar(radius * 3.4);
      controls.target.set(0, 0, 0);
      controls.update();
    };

    setNote('加载 3D 模型…');

    (async () => {
      try {
        if (hasSeparateParts) {
          const [baseGeo, lidGeo, pcbGeo] = await Promise.all([
            baseUrl ? fetchStl(baseUrl) : Promise.resolve(null),
            lidUrl ? fetchStl(lidUrl) : Promise.resolve(null),
            pcbUrl ? fetchStl(pcbUrl).catch(() => null) : Promise.resolve(null),
          ]);
          if (abort.signal.aborted) {
            baseGeo?.dispose();
            lidGeo?.dispose();
            pcbGeo?.dispose();
            return;
          }

          const shellMats: THREE.MeshStandardMaterial[] = [];
          const baseBox = baseGeo?.boundingBox;
          const lidBox = lidGeo?.boundingBox;

          const outerX = spec?.outer?.lengthXMm || (baseBox ? baseBox.max.x - baseBox.min.x : 60);
          const outerY = spec?.outer?.widthYMm || (baseBox ? baseBox.max.y - baseBox.min.y : 60);
          const baseHeightZ = spec?.outer?.baseHeightZMm || (baseBox ? baseBox.max.z : 20);
          const totalHeightZ = spec?.outer?.totalHeightZMm || baseHeightZ + (lidBox ? lidBox.max.z : 4);
          const bottomMm = spec?.params?.bottomMm ?? 2;
          const bottomHeadroomMm = spec?.inner?.bottomHeadroomMm ?? 4.5;
          const lipDepth = spec?.params?.sealLip === false ? 0 : 2.4;
          const lidZClosed = Math.max(0, baseHeightZ - lipDepth);

          const baseGroup = new THREE.Group();
          if (baseGeo) {
            const mat = new THREE.MeshStandardMaterial({
              color: 0x3b82a6,
              roughness: 0.62,
              metalness: 0.12,
              side: THREE.DoubleSide,
            });
            shellMats.push(mat);
            baseGroup.add(new THREE.Mesh(baseGeo, mat));
          }
          assemblyRoot.add(baseGroup);

          const lidGroup = new THREE.Group();
          if (lidGeo) {
            const mat = new THREE.MeshStandardMaterial({
              color: 0x94a3b8,
              roughness: 0.54,
              metalness: 0.12,
              side: THREE.DoubleSide,
            });
            shellMats.push(mat);
            lidGroup.add(new THREE.Mesh(lidGeo, mat));
          }
          lidGroup.position.z = lidZClosed + explodeMm;
          assemblyRoot.add(lidGroup);

          const pcbGroup = new THREE.Group();
          if (pcbGeo) {
            const mat = new THREE.MeshStandardMaterial({
              color: 0x16a34a,
              roughness: 0.5,
              metalness: 0.15,
              side: THREE.DoubleSide,
            });
            pcbGroup.add(new THREE.Mesh(pcbGeo, mat));
          } else {
            pcbGroup.add(
              createProceduralPcbGroup(spec, project, outerX, outerY, bottomMm, bottomHeadroomMm)
            );
          }
          pcbGroup.position.z = explodeMm * 0.45;
          assemblyRoot.add(pcbGroup);

          const { screenGroup, prismGroup } = createOpticsGroup(
            spec,
            outerX,
            outerY,
            bottomMm,
            bottomHeadroomMm,
            lidZClosed
          );
          screenGroup.position.z = explodeMm * 0.65;
          prismGroup.position.z = explodeMm * 1.25;
          assemblyRoot.add(screenGroup, prismGroup);

          // Shared origin centering so every sub-assembly aligns accurately
          const centerX = outerX / 2;
          const centerY = outerY / 2;
          const centerZ = totalHeightZ / 2;
          assemblyRoot.position.set(-centerX, -centerY, -centerZ);

          // Subtle ground reference grid beneath the enclosure base
          const gridSize = Math.ceil(Math.max(outerX, outerY) * 2.1 / 10) * 10;
          const grid = new THREE.GridHelper(gridSize, Math.max(8, gridSize / 10), 0x334155, 0x1e293b);
          grid.rotation.x = Math.PI / 2;
          grid.position.set(0, 0, -centerZ - 0.1);
          scene.add(grid);

          // Apply current state immediately
          applyShellMaterialStyle(shellMats, xrayShell);
          baseGroup.visible = visibility.base;
          lidGroup.visible = visibility.lid;
          pcbGroup.visible = visibility.pcb;
          screenGroup.visible = visibility.optics;
          prismGroup.visible = visibility.optics;

          const maxDim = Math.max(outerX, outerY, totalHeightZ + (spec?.prismHolder ? 24 : 0));
          const radius = maxDim * 0.72;
          setIsoCamera(radius);
          runtimeRef.current = {
            render,
            camera,
            controls,
            radius,
            baseGroup,
            lidGroup,
            pcbGroup,
            screenGroup,
            prismGroup,
            shellMats,
            lidZClosed,
          };
          render();
          setNote('');
        } else {
          // Legacy single-STL preview fallback
          const geo = await fetchStl(url);
          if (abort.signal.aborted) {
            geo.dispose();
            return;
          }
          geo.center();
          geo.computeBoundingSphere();
          const radius = geo.boundingSphere?.radius || 40;
          const mat = new THREE.MeshStandardMaterial({
            color: 0x63bcbb,
            roughness: 0.68,
            metalness: 0.08,
            side: THREE.DoubleSide,
          });
          applyShellMaterialStyle([mat], xrayShell);
          assemblyRoot.add(new THREE.Mesh(geo, mat));
          setIsoCamera(radius);
          runtimeRef.current = {
            render,
            camera,
            controls,
            radius,
            shellMats: [mat],
            lidZClosed: 0,
          };
          render();
          setNote('');
        }
      } catch {
        if (!abort.signal.aborted) setNote('无法显示网格，请重新导入或同步模型');
      }
    })();

    return () => {
      abort.abort();
      observer.disconnect();
      controls.dispose();
      runtimeRef.current = null;
      disposeObjectTree(scene);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [url, baseUrl, lidUrl, pcbUrl, hasSeparateParts, spec, project]);

  // Lightweight reactive updates (no WebGL context recreation)
  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    if (rt.lidGroup) rt.lidGroup.position.z = rt.lidZClosed + explodeMm;
    if (rt.pcbGroup) rt.pcbGroup.position.z = explodeMm * 0.45;
    if (rt.screenGroup) rt.screenGroup.position.z = explodeMm * 0.65;
    if (rt.prismGroup) rt.prismGroup.position.z = explodeMm * 1.25;
    rt.render();
  }, [explodeMm]);

  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    applyShellMaterialStyle(rt.shellMats, xrayShell);
    rt.render();
  }, [xrayShell]);

  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    if (rt.baseGroup) rt.baseGroup.visible = visibility.base;
    if (rt.lidGroup) rt.lidGroup.visible = visibility.lid;
    if (rt.pcbGroup) rt.pcbGroup.visible = visibility.pcb;
    if (rt.screenGroup) rt.screenGroup.visible = visibility.optics;
    if (rt.prismGroup) rt.prismGroup.visible = visibility.optics;
    rt.render();
  }, [visibility]);

  useEffect(() => {
    const rt = runtimeRef.current;
    if (!rt || !cameraPreset) return;
    const d = rt.radius * 3.4;
    rt.controls.target.set(0, 0, 0);
    if (cameraPreset.view === 'iso') rt.camera.position.set(1.05, -1.55, 1.25).normalize().multiplyScalar(d);
    else if (cameraPreset.view === 'front') rt.camera.position.set(0, -d, d * 0.12);
    else if (cameraPreset.view === 'back') rt.camera.position.set(0, d, d * 0.12);
    else if (cameraPreset.view === 'top') rt.camera.position.set(0, -0.01, d);
    else if (cameraPreset.view === 'bottom') rt.camera.position.set(0, 0.01, -d);
    rt.controls.update();
    rt.render();
  }, [cameraPreset]);

  return (
    <div className="absolute inset-0">
      <div ref={host} className="absolute inset-0" />
      {note && <span className="absolute top-12 left-4 rounded bg-slate-950/75 px-3 py-1.5 text-xs text-slate-200">{note}</span>}
    </div>
  );
}
