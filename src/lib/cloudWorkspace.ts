import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  CustomSkillProfile,
  DatasheetSpec,
  EdaProject,
  SharedProjectSnapshot,
  TerminalPreference,
  TerminalSession,
  TerminalType,
  UserAccountProfile,
} from '../types/eda';

const TERMINAL_ID_STORAGE_KEY = 'lceda_terminal_session_id';

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 120);
  return cleaned || `id-${Date.now()}`;
}

function clipString(value: string | undefined, maxLen: number, fallback = ''): string {
  const str = typeof value === 'string' ? value : fallback;
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function getOrCreateTerminalSessionId(): string {
  try {
    const existing = localStorage.getItem(TERMINAL_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9_-]{4,120}$/.test(existing)) {
      return existing;
    }
    const created = `term-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem(TERMINAL_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return `term-${Date.now()}`;
  }
}

export function detectTerminalEnvironment(): {
  terminalType: TerminalType;
  deviceLabel: string;
  viewportWidth: number;
} {
  if (typeof window === 'undefined') {
    return { terminalType: 'pc', deviceLabel: 'PC Desktop', viewportWidth: 1440 };
  }
  const ua = navigator.userAgent || '';
  const width = window.innerWidth || 1440;
  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua);
  const terminalType: TerminalType = isMobileUa || width < 1024 ? 'mobile' : 'pc';

  let osLabel = 'PC 桌面端';
  if (/iPhone/i.test(ua)) osLabel = 'iPhone 移动端';
  else if (/iPad/i.test(ua)) osLabel = 'iPad 平板端';
  else if (/HarmonyOS/i.test(ua)) osLabel = 'HarmonyOS 移动端';
  else if (/Android/i.test(ua)) osLabel = 'Android 移动端';
  else if (/Mac OS X/i.test(ua)) osLabel = 'macOS PC 端';
  else if (/Windows/i.test(ua)) osLabel = 'Windows PC 端';
  else if (/Linux/i.test(ua)) osLabel = 'Linux PC 端';

  return {
    terminalType,
    deviceLabel: clipString(`${osLabel} (${width}px)`, 100),
    viewportWidth: Math.max(200, Math.min(8000, width)),
  };
}

export async function ensureUserProfile(
  user: User,
  preferredTerminal: TerminalPreference,
  deviceLabel: string
): Promise<UserAccountProfile> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const displayName = clipString(user.displayName || user.email?.split('@')[0] || '硬件工程师', 80, '硬件工程师');
  const email = clipString(user.email || '', 160);
  const photoURL = user.photoURL ? clipString(user.photoURL, 500) : undefined;
  const cleanDevice = clipString(deviceLabel, 80, 'Web Terminal');

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        uid: user.uid,
        displayName,
        email,
        preferredTerminal,
        lastActiveDevice: cleanDevice,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (photoURL) payload.photoURL = photoURL;
      await setDoc(ref, payload);
      return {
        uid: user.uid,
        displayName,
        email,
        photoURL,
        preferredTerminal,
        lastActiveDevice: cleanDevice,
      };
    }

    const existingData = snap.data();
    const resolvedPref = (existingData.preferredTerminal as TerminalPreference) || preferredTerminal;
    const updatePayload: Record<string, unknown> = {
      displayName,
      email,
      preferredTerminal: resolvedPref,
      lastActiveDevice: cleanDevice,
      updatedAt: serverTimestamp(),
    };
    if (photoURL) updatePayload.photoURL = photoURL;
    await updateDoc(ref, updatePayload);

    return {
      uid: user.uid,
      displayName,
      email,
      photoURL,
      preferredTerminal: resolvedPref,
      lastActiveDevice: cleanDevice,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserTerminalPreference(
  uid: string,
  preferredTerminal: TerminalPreference,
  deviceLabel: string
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      preferredTerminal,
      lastActiveDevice: clipString(deviceLabel, 80, 'Web Terminal'),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function upsertCloudProject(
  uid: string,
  project: EdaProject,
  terminalType: TerminalType
): Promise<void> {
  const id = sanitizeId(project.id);
  const path = `edaProjects/${id}`;
  const ref = doc(db, 'edaProjects', id);
  const cleanDatasheets = (project.datasheets ?? []).slice(0, 30).map((ds) => stripUndefinedDeep(ds));
  const allowedSource = ['epro', 'json', 'netlist', 'builtin', 'ai-generated'].includes(project.sourceFormat)
    ? project.sourceFormat
    : 'json';

  const coreFields = stripUndefinedDeep({
    id,
    ownerId: uid,
    name: clipString(project.name, 120, '未命名工程'),
    description: clipString(project.description, 500, ''),
    sourceFormat: allowedSource,
    lastEditedTerminal: terminalType,
    board: project.board,
    schematic: project.schematic,
    pcb: project.pcb,
    datasheets: cleanDatasheets,
  });

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        name: coreFields.name,
        description: coreFields.description,
        sourceFormat: coreFields.sourceFormat,
        lastEditedTerminal: coreFields.lastEditedTerminal,
        board: coreFields.board,
        schematic: coreFields.schematic,
        pcb: coreFields.pcb,
        datasheets: coreFields.datasheets,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...coreFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertCloudDatasheet(uid: string, spec: DatasheetSpec): Promise<void> {
  const id = sanitizeId(spec.id);
  const path = `datasheets/${id}`;
  const ref = doc(db, 'datasheets', id);

  const coreFields = stripUndefinedDeep({
    id,
    ownerId: uid,
    partNumber: clipString(spec.partNumber, 80, 'UNKNOWN'),
    manufacturer: clipString(spec.manufacturer, 80, 'Unknown'),
    package: clipString(spec.package, 64, 'Unknown'),
    summary: clipString(spec.summary, 1000, ''),
    ...(spec.lcscPart ? { lcscPart: clipString(spec.lcscPart, 40) } : {}),
    ...(typeof spec.vrefVolts === 'number' ? { vrefVolts: spec.vrefVolts } : {}),
    absMaxRatings: (spec.absMaxRatings ?? []).slice(0, 50),
    recommendedOp: (spec.recommendedOp ?? []).slice(0, 50),
    pinRules: (spec.pinRules ?? []).slice(0, 150),
    referenceCircuitNotes: (spec.referenceCircuitNotes ?? []).slice(0, 50),
    pcbLayoutGuidelines: (spec.pcbLayoutGuidelines ?? []).slice(0, 50),
    ...(spec.constraints ? { constraints: spec.constraints.slice(0, 100) } : {}),
  });

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      const { id: _id, ownerId: _owner, ...updatable } = coreFields;
      await updateDoc(ref, {
        ...updatable,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...coreFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertCloudSkill(uid: string, skill: CustomSkillProfile): Promise<void> {
  const id = sanitizeId(skill.id);
  const path = `customSkills/${id}`;
  const ref = doc(db, 'customSkills', id);

  const coreFields = stripUndefinedDeep({
    id,
    ownerId: uid,
    name: clipString(skill.name, 120, '定制 Skill'),
    ...(skill.version ? { version: clipString(skill.version, 40) } : {}),
    targetDomain: clipString(skill.targetDomain, 120, '通用硬件'),
    hardwareBrief: clipString(skill.hardwareBrief, 2000, ''),
    fabConstraints: skill.fabConstraints,
    boundPartNumbers: (skill.boundPartNumbers ?? []).slice(0, 30),
    referenceTopologySummary: clipString(skill.referenceTopologySummary, 1000, ''),
    customRules: (skill.customRules ?? []).slice(0, 100),
    compiledSkillMd: clipString(skill.compiledSkillMd, 40000, ''),
  });

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      const { id: _id, ownerId: _owner, ...updatable } = coreFields;
      await updateDoc(ref, {
        ...updatable,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...coreFields,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCloudSkill(skillId: string): Promise<void> {
  const id = sanitizeId(skillId);
  const path = `customSkills/${id}`;
  try {
    await deleteDoc(doc(db, 'customSkills', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function upsertTerminalSession(
  uid: string,
  session: Omit<TerminalSession, 'ownerId' | 'updatedAtLabel'>
): Promise<void> {
  const sessionId = sanitizeId(session.sessionId);
  const path = `terminalSessions/${sessionId}`;
  const ref = doc(db, 'terminalSessions', sessionId);

  const payload = stripUndefinedDeep({
    sessionId,
    ownerId: uid,
    terminalType: session.terminalType,
    deviceLabel: clipString(session.deviceLabel, 100, 'Web Terminal'),
    viewportWidth: Math.max(200, Math.min(8000, Math.round(session.viewportWidth))),
    bridgeConnected: Boolean(session.bridgeConnected),
    ...(session.activeProjectId
      ? { activeProjectId: clipString(session.activeProjectId, 128) }
      : {}),
  });

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      const { sessionId: _sid, ownerId: _oid, ...updatable } = payload;
      await updateDoc(ref, {
        ...updatable,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function createSharedProjectSnapshot(
  uid: string,
  ownerDisplayName: string,
  sourceTerminal: TerminalType,
  project: EdaProject
): Promise<string> {
  const shareId = `share-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const path = `sharedProjects/${shareId}`;
  const cleanProject = stripUndefinedDeep({
    ...project,
    datasheets: (project.datasheets ?? []).slice(0, 20),
  });

  try {
    await setDoc(doc(db, 'sharedProjects', shareId), {
      shareId,
      ownerId: uid,
      ownerDisplayName: clipString(ownerDisplayName, 80, '硬件工程师'),
      sourceTerminal,
      projectName: clipString(project.name, 120, '共享工程'),
      projectData: cleanProject,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return shareId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchSharedProjectSnapshot(shareId: string): Promise<SharedProjectSnapshot | null> {
  const cleanId = sanitizeId(shareId);
  const path = `sharedProjects/${cleanId}`;
  try {
    const snap = await getDoc(doc(db, 'sharedProjects', cleanId));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      shareId: String(d.shareId),
      ownerId: String(d.ownerId),
      ownerDisplayName: String(d.ownerDisplayName || '协作工程师'),
      sourceTerminal: d.sourceTerminal === 'mobile' ? 'mobile' : 'pc',
      projectName: String(d.projectName || '共享工程'),
      projectData: d.projectData as EdaProject,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribeCloudWorkspace(
  uid: string,
  handlers: {
    onProjects: (projects: EdaProject[]) => void;
    onDatasheets: (datasheets: DatasheetSpec[]) => void;
    onSkills: (skills: CustomSkillProfile[]) => void;
    onSessions: (sessions: TerminalSession[]) => void;
  }
): () => void {
  const unsubs: Unsubscribe[] = [];

  const qProjects = query(
    collection(db, 'edaProjects'),
    where('ownerId', '==', uid),
    limit(25)
  );
  unsubs.push(
    onSnapshot(
      qProjects,
      (snap) => {
        const list: EdaProject[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: String(d.id),
            name: String(d.name),
            description: String(d.description || ''),
            sourceFormat: (d.sourceFormat as EdaProject['sourceFormat']) || 'json',
            board: d.board as EdaProject['board'],
            schematic: d.schematic as EdaProject['schematic'],
            pcb: d.pcb as EdaProject['pcb'],
            datasheets: (d.datasheets as DatasheetSpec[]) || [],
          };
        });
        handlers.onProjects(list);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, 'edaProjects')
    )
  );

  const qDatasheets = query(
    collection(db, 'datasheets'),
    where('ownerId', '==', uid),
    limit(30)
  );
  unsubs.push(
    onSnapshot(
      qDatasheets,
      (snap) => {
        const list: DatasheetSpec[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: String(d.id),
            partNumber: String(d.partNumber),
            manufacturer: String(d.manufacturer || ''),
            package: String(d.package || ''),
            summary: String(d.summary || ''),
            lcscPart: d.lcscPart ? String(d.lcscPart) : undefined,
            vrefVolts: typeof d.vrefVolts === 'number' ? d.vrefVolts : undefined,
            absMaxRatings: (d.absMaxRatings as DatasheetSpec['absMaxRatings']) || [],
            recommendedOp: (d.recommendedOp as DatasheetSpec['recommendedOp']) || [],
            pinRules: (d.pinRules as DatasheetSpec['pinRules']) || [],
            referenceCircuitNotes: (d.referenceCircuitNotes as string[]) || [],
            pcbLayoutGuidelines: (d.pcbLayoutGuidelines as string[]) || [],
            constraints: (d.constraints as DatasheetSpec['constraints']) || undefined,
          };
        });
        handlers.onDatasheets(list);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, 'datasheets')
    )
  );

  const qSkills = query(
    collection(db, 'customSkills'),
    where('ownerId', '==', uid),
    limit(20)
  );
  unsubs.push(
    onSnapshot(
      qSkills,
      (snap) => {
        const list: CustomSkillProfile[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          const ts = d.updatedAt?.toDate ? d.updatedAt.toDate().toISOString() : new Date().toISOString();
          return {
            id: String(d.id),
            name: String(d.name),
            version: d.version ? String(d.version) : undefined,
            targetDomain: String(d.targetDomain || ''),
            hardwareBrief: String(d.hardwareBrief || ''),
            fabConstraints: d.fabConstraints as CustomSkillProfile['fabConstraints'],
            boundPartNumbers: (d.boundPartNumbers as string[]) || [],
            referenceTopologySummary: String(d.referenceTopologySummary || ''),
            customRules: (d.customRules as CustomSkillProfile['customRules']) || [],
            compiledSkillMd: String(d.compiledSkillMd || ''),
            createdAt: ts,
          };
        });
        handlers.onSkills(list);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, 'customSkills')
    )
  );

  const qSessions = query(
    collection(db, 'terminalSessions'),
    where('ownerId', '==', uid),
    limit(15)
  );
  unsubs.push(
    onSnapshot(
      qSessions,
      (snap) => {
        const list: TerminalSession[] = snap.docs.map((docSnap) => {
          const d = docSnap.data();
          const updatedLabel = d.updatedAt?.toDate
            ? d.updatedAt.toDate().toLocaleTimeString('zh-CN', { hour12: false })
            : '';
          return {
            sessionId: String(d.sessionId),
            ownerId: String(d.ownerId),
            terminalType: d.terminalType === 'mobile' ? 'mobile' : 'pc',
            deviceLabel: String(d.deviceLabel || 'Web Terminal'),
            viewportWidth: Number(d.viewportWidth || 1440),
            bridgeConnected: Boolean(d.bridgeConnected),
            activeProjectId: d.activeProjectId ? String(d.activeProjectId) : undefined,
            updatedAtLabel: updatedLabel,
          };
        });
        handlers.onSessions(list);
      },
      (error) => handleFirestoreError(error, OperationType.LIST, 'terminalSessions')
    )
  );

  return () => {
    unsubs.forEach((fn) => fn());
  };
}
