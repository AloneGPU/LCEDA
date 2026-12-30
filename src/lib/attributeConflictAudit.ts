import type { EdaProject } from '../types/eda';

export type AttributeConflictKind =
  | 'missing_lcsc'
  | 'footprint_conflict'
  | 'value_conflict'
  | 'missing_pcb_footprint'
  | 'extra_pcb_footprint';

export interface ComponentAttributeConflict {
  designator: string;
  issueTypes: AttributeConflictKind[];
  rawEvidence: {
    schematicValue: string;
    schematicFootprint: string;
    schematicLcscPart: string;
    pcbPackage: string;
    supplierConflictText?: string;
    supplierParsedValue?: string;
    supplierParsedPackage?: string;
  };
  fieldsPendingEngineerChoice: string[];
  impactScope: Array<'BOM' | 'SMT' | 'ELECTRICAL' | 'PCB_FOOTPRINT'>;
  autoReplaceAllowed: false;
  summary: string;
}

export interface AttributeConflictReport {
  totalFlaggedComponents: number;
  missingLcscDesignators: string[];
  footprintConflictDesignators: string[];
  valueConflictDesignators: string[];
  items: ComponentAttributeConflict[];
}

const VIRTUAL_OR_MECH_RE = /^(?:TP|FID|MH|LOGO|NT|GND|VCC)\d*$/i;
const VALID_LCSC_RE = /^C\d{4,}$/i;
const PACKAGE_TOKEN_RE = /\b(?:0201|0402|0603|0805|1206|1210|2512|SOT-?23(?:-\d)?|SOIC-?\d+|SOP-?\d+|QFN-?\d+|LQFP-?\d+|TSSOP-?\d+)\b/i;
const VALUE_TOKEN_RE = /\d+(?:\.\d+)?\s*(?:pF|nF|uF|µF|mF|kΩ|MΩ|Ω|ohm|k|M|nH|uH|mH|MHz|kHz)(?![A-Za-z])/i;

function normalizeVal(v: string): string {
  return v.trim().toLowerCase().replace(/µ/g, 'u').replace(/[ω\u03a9\u2126]|ohm/gi, '').replace(/\s+/g, '');
}

/**
 * Inspects schematic components, PCB footprints, and raw supplierConflict strings
 * to produce structured, traceable engineering review items.
 * Never modifies project fields, never auto-replaces parts, never triggers procurement.
 */
export function auditComponentAttributes(project: EdaProject): AttributeConflictReport {
  const components = project.schematic?.components ?? [];
  const footprints = project.pcb?.footprints ?? [];
  const fpByDes = new Map(footprints.map((fp) => [fp.designator.trim().toUpperCase(), fp]));
  const schByDes = new Map(components.map((c) => [c.designator.trim().toUpperCase(), c]));
  const hasAnyValidLcsc = components.some((c) => c.lcscPart && VALID_LCSC_RE.test(c.lcscPart.trim()));

  const items: ComponentAttributeConflict[] = [];
  const missingLcscDesignators: string[] = [];
  const footprintConflictDesignators: string[] = [];
  const valueConflictDesignators: string[] = [];

  for (const c of components) {
    const des = c.designator.trim();
    const key = des.toUpperCase();
    if (!des || VIRTUAL_OR_MECH_RE.test(des)) continue;

    const fp = fpByDes.get(key);
    const issueTypes: AttributeConflictKind[] = [];
    const pendingFields = new Set<string>();
    const impact = new Set<'BOM' | 'SMT' | 'ELECTRICAL' | 'PCB_FOOTPRINT'>();
    const reasons: string[] = [];

    const rawLcsc = (c.lcscPart ?? '').trim();
    if (hasAnyValidLcsc && !VALID_LCSC_RE.test(rawLcsc)) {
      issueTypes.push('missing_lcsc');
      missingLcscDesignators.push(des);
      pendingFields.add('lcscPart');
      impact.add('BOM');
      impact.add('SMT');
      reasons.push('缺少有效立创商城 C 编号');
    }

    if (!fp && footprints.length > 0) {
      issueTypes.push('missing_pcb_footprint');
      pendingFields.add('pcb.footprint');
      impact.add('PCB_FOOTPRINT');
      reasons.push('原理图器件在 PCB 中未找到对应封装');
    }

    let supplierParsedValue: string | undefined;
    let supplierParsedPackage: string | undefined;
    const conflictText = c.supplierConflict?.trim();
    if (conflictText) {
      const afterSupplier = conflictText.split('供应商信息')[1] ?? conflictText;
      supplierParsedValue = afterSupplier.match(VALUE_TOKEN_RE)?.[0];
      supplierParsedPackage = afterSupplier.match(PACKAGE_TOKEN_RE)?.[0];

      if (/封装不一致|封装冲突/i.test(conflictText) || (supplierParsedPackage && !c.footprint.includes(supplierParsedPackage))) {
        issueTypes.push('footprint_conflict');
        footprintConflictDesignators.push(des);
        pendingFields.add('footprint');
        pendingFields.add('lcscPart');
        impact.add('PCB_FOOTPRINT');
        impact.add('SMT');
        reasons.push(`封装冲突（设计 ${c.footprint || '未标'} vs 供应商 ${supplierParsedPackage ?? '见原始冲突'}）`);
      }

      if (
        supplierParsedValue &&
        c.value &&
        normalizeVal(supplierParsedValue) !== normalizeVal(c.value)
      ) {
        issueTypes.push('value_conflict');
        valueConflictDesignators.push(des);
        pendingFields.add('value');
        pendingFields.add('lcscPart');
        impact.add('ELECTRICAL');
        impact.add('BOM');
        reasons.push(`容值/参数冲突（设计 ${c.value} vs 供应商 ${supplierParsedValue}）`);
      }
    }

    if (issueTypes.length > 0) {
      items.push({
        designator: des,
        issueTypes,
        rawEvidence: {
          schematicValue: c.value ?? '',
          schematicFootprint: c.footprint ?? '',
          schematicLcscPart: rawLcsc,
          pcbPackage: fp?.package ?? '',
          ...(conflictText ? { supplierConflictText: conflictText } : {}),
          ...(supplierParsedValue ? { supplierParsedValue } : {}),
          ...(supplierParsedPackage ? { supplierParsedPackage } : {}),
        },
        fieldsPendingEngineerChoice: [...pendingFields],
        impactScope: [...impact],
        autoReplaceAllowed: false,
        summary: `${des}: ${reasons.join('；')}`,
      });
    }
  }

  for (const fp of footprints) {
    const des = fp.designator.trim();
    const key = des.toUpperCase();
    if (!des || VIRTUAL_OR_MECH_RE.test(des) || schByDes.has(key)) continue;
    items.push({
      designator: des,
      issueTypes: ['extra_pcb_footprint'],
      rawEvidence: {
        schematicValue: '',
        schematicFootprint: '',
        schematicLcscPart: '',
        pcbPackage: fp.package ?? '',
      },
      fieldsPendingEngineerChoice: ['schematic.component'],
      impactScope: ['BOM', 'PCB_FOOTPRINT'],
      autoReplaceAllowed: false,
      summary: `${des}: PCB 存在孤立封装（${fp.package || '未知封装'}），原理图未登记`,
    });
  }

  return {
    totalFlaggedComponents: items.length,
    missingLcscDesignators,
    footprintConflictDesignators,
    valueConflictDesignators,
    items,
  };
}
