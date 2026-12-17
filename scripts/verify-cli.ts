import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  CLI_CODE_SAFE_BYTES,
  LcedaCommands,
  buildCliCommand,
  estimateUtf8Bytes,
  formatArgvForShell,
  parseCliCommandToArgs,
  shouldUseCodeFile,
  LcedaScripts,
} from '../src/lib/lcedaCli.ts';
import { buildCliCommand as mjsBuildCliCommand, Commands as MjsCommands } from '../mcp/lceda-core.mjs';

/* 1. Flag ordering, quoting and display */
const openCmd = buildCliCommand(LcedaCommands.open({ path: 'C:/Users/me/My Board/My Board.eprj3', headless: true }));
assert.deepEqual(openCmd.argv, ['open', '--path', 'C:/Users/me/My Board/My Board.eprj3', '--headless']);
assert.ok(openCmd.display.includes('"C:/Users/me/My Board/My Board.eprj3"'), 'paths with spaces must be quoted for display');

const listCmd = buildCliCommand(LcedaCommands.sessionList());
assert.deepEqual(listCmd.argv, ['session', 'list']);

const closeCmd = buildCliCommand(LcedaCommands.sessionClose('abc-123', true));
assert.deepEqual(closeCmd.argv, ['session', 'close', '--session', 'abc-123', '--destroy']);

const closeKeepWindow = buildCliCommand(LcedaCommands.sessionClose('abc-123', false));
assert.ok(!closeKeepWindow.argv.includes('--destroy'), 'destroy=false must omit the flag');

const validate = buildCliCommand(LcedaCommands.formatValidate({ file: 'D:/p/P1.esch2', maxProblems: 50 }));
assert.deepEqual(validate.argv, ['format', 'validate', '--file', 'D:/p/P1.esch2', '--max-problems', '50']);

/* 2. invoke transports: --code vs --code-file */
const shortScript = 'return 1 + 1';
const shortInvoke = buildCliCommand(LcedaCommands.invoke({ sessionId: 's1', code: shortScript, extUuid: 'eda' }));
assert.deepEqual(shortInvoke.argv, ['invoke', '--session', 's1', '--code', shortScript, '--ext-uuid', 'eda']);
assert.ok(!shouldUseCodeFile(shortScript));

const longScript = `// ${'x'.repeat(CLI_CODE_SAFE_BYTES)}`;
assert.equal(estimateUtf8Bytes(longScript) > CLI_CODE_SAFE_BYTES, true);
assert.ok(shouldUseCodeFile(longScript), 'large payloads must go through --code-file');

const longInvoke = buildCliCommand(LcedaCommands.invoke({ sessionId: 's1', codeFile: '/tmp/a.js', extUuid: 'eda' }));
assert.ok(longInvoke.argv.includes('--code-file'));
assert.ok(!longInvoke.argv.includes('--code'), 'code and code-file are mutually exclusive');

/* 3. doc api progressive lookup shapes */
assert.deepEqual(buildCliCommand(LcedaCommands.docApi({ search: 'pcb_Drc' })).argv, ['doc', 'api', '--search', 'pcb_Drc']);
assert.deepEqual(buildCliCommand(LcedaCommands.docApi({ className: 'DMT_Project' })).argv, ['doc', 'api', '--class-name', 'DMT_Project']);
assert.deepEqual(
  buildCliCommand(LcedaCommands.docApi({ className: 'DMT_Project', methodName: 'createProject' })).argv,
  ['doc', 'api', '--class-name', 'DMT_Project', '--method-name', 'createProject']
);

/* 4. Display → argv round trip and legacy normalization */
const roundTrip = parseCliCommandToArgs(`lceda-pro ${formatArgvForShell(shortInvoke.argv)}`);
assert.equal(roundTrip.subcommand, 'invoke');
assert.equal(roundTrip.script, shortScript, 'round trip must preserve the script body');
assert.equal(roundTrip.sessionId, 's1');

const legacyExec = parseCliCommandToArgs('lceda-pro exec "await eda.sch_Document.save(); return 1"');
assert.equal(legacyExec.subcommand, 'invoke');
assert.ok(legacyExec.args.includes('--code'));
assert.equal(legacyExec.script, 'await eda.sch_Document.save(); return 1');

const legacyPositional = parseCliCommandToArgs('lceda-pro invoke --ext-uuid eda "return 42"');
assert.ok(legacyPositional.args.includes('--code'), 'legacy positional payload must be rewritten to --code');
assert.equal(legacyPositional.script, 'return 42');

/* 5. TS ↔ MJS parity (the MCP kernel must never drift from the app) */
const parityCases = [
  {
    ts: LcedaCommands.sessionList(),
    mjs: MjsCommands.sessionList(),
    label: 'session list',
  },
  {
    ts: LcedaCommands.invoke({ sessionId: 's', code: 'return 1', extUuid: 'eda', timeoutMs: 5000 }),
    mjs: MjsCommands.invoke({ sessionId: 's', code: 'return 1', extUuid: 'eda', timeoutMs: 5000 }),
    label: 'invoke short',
  },
  {
    ts: LcedaCommands.docApi({ className: 'SCH_SourcePrimitiveComponent' }),
    mjs: MjsCommands.docApi({ className: 'SCH_SourcePrimitiveComponent' }),
    label: 'doc api class',
  },
  {
    ts: LcedaCommands.formatValidate({ file: 'D:/x.epcb2', lenient: true }),
    mjs: MjsCommands.formatValidate({ file: 'D:/x.epcb2', lenient: true }),
    label: 'format validate',
  },
];

for (const c of parityCases) {
  const a = buildCliCommand(c.ts).argv;
  const b = mjsBuildCliCommand(c.mjs).argv;
  assert.deepEqual(a, b, `TS/MJS argv parity failed for ${c.label}`);
}

/* 6. Generated scripts only use live-verified V4.1.126 API names */
const documentedCalls = [
  'lib_Device.search',
  'sch_PrimitiveComponent.create',
  'sch_SourcePin.getGeometry',
  'sch_SourcePrimitiveWire.add',
  'pcb_Document.importChanges',
  'getNetlistFile',
  'getGerberFile',
  'waitForPersistReady',
];
const generated = [
  LcedaScripts.createComponentsBatch([{ designator: 'R1', value: '1k', x: 1, y: 2 }]),
  LcedaScripts.readPinGeometry(['R1']),
  LcedaScripts.addWires([{ line: [0, 0, 0, 100] }]),
  LcedaScripts.importChangesAndRunDrc(),
  LcedaScripts.readNetlist('NET'),
  LcedaScripts.exportArtifacts({ outputDir: 'D:/out/' }),
  LcedaScripts.saveAndSettle(),
].join('\n');

for (const call of documentedCalls) {
  assert.ok(generated.includes(call), `generated scripts should use documented API: ${call}`);
}
assert.ok(!generated.includes('pcb_PrimitiveTrack'), 'must not rely on the undocumented pcb_PrimitiveTrack class');
assert.ok(!generated.includes('sch_SourcePrimitiveComponent.add'), 'must not use non-existent sch_SourcePrimitiveComponent.add');

/* 7. Every generated script returns a value (invoke requires `return`) */
for (const [name, fn] of Object.entries(LcedaScripts)) {
  if (typeof fn !== 'function') continue;
  let body: string;
  if (name === 'openDocument') body = LcedaScripts.openDocument('pcb');
  else if (name === 'updateComponentValue') body = LcedaScripts.updateComponentValue('R1', '2k');
  else if (name === 'moveFootprint') body = LcedaScripts.moveFootprint('R1', 1, 2);
  else if (name === 'widenNetTracks') body = LcedaScripts.widenNetTracks('3V3', 0.5);
  else if (name === 'updateViasByNet') body = LcedaScripts.updateViasByNet('3V3', 0.3, 0.6);
  else if (name === 'createComponentsBatch') body = LcedaScripts.createComponentsBatch([]);
  else if (name === 'drawSchematicComplete') body = LcedaScripts.drawSchematicComplete({ components: [] });
  else if (name === 'drawPcbComplete')
    body = LcedaScripts.drawPcbComplete({ boardWidthMm: 30, boardHeightMm: 20, outline: [], footprints: [], tracks: [], vias: [] });
  else if (name === 'syncFullDesignToNewBoard')
    body = LcedaScripts.syncFullDesignToNewBoard({
      boardLabel: 'Test',
      boardWidthMm: 30,
      boardHeightMm: 20,
      outline: [],
      schematicComponents: [],
      pcbFootprints: [],
      pcbTracks: [],
      pcbVias: [],
    });
  else if (name === 'addNetFlags') body = LcedaScripts.addNetFlags([]);
  else if (name === 'addWires') body = LcedaScripts.addWires([]);
  else if (name === 'readPinGeometry') body = LcedaScripts.readPinGeometry([]);
  else if (name === 'exportArtifacts') body = LcedaScripts.exportArtifacts({ outputDir: 'D:/o/' });
  else if (name === 'addGndPour') body = LcedaScripts.addGndPour(1);
  else if (name === 'readNetlist') body = LcedaScripts.readNetlist();
  else body = (fn as () => string)();
  assert.ok(/\breturn\b/.test(body), `${name} must contain a return statement`);
  assert.doesNotMatch(body, /startAutoRouting/i, name + ' must not start native routing');
  assert.ok(!body.includes('</script>'), `${name} must not embed script tags`);
}

let catalogRuleCount = 0;

/* 8. Rule catalog parity: the MCP mirror must match the audit engine exactly */
{
  const { RULE_CATALOG: engineCatalog } = await import('../src/lib/edaAnalyzer.ts');
  const { RULE_CATALOG: mcpCatalog } = await import('../mcp/lceda-rules.mjs');
  assert.equal(
    mcpCatalog.length,
    engineCatalog.length,
    'mcp/lceda-rules.mjs is out of sync with src/lib/edaAnalyzer.ts (length mismatch)'
  );
  const engineByCode = new Map(engineCatalog.map((r) => [r.code, r]));
  for (const rule of mcpCatalog) {
    const src = engineByCode.get(rule.code);
    assert.ok(src, `rule ${rule.code} exists in the MCP mirror but not in the engine`);
    for (const key of ['domain', 'severity', 'title', 'basis', 'autoFix'] as const) {
      assert.equal(rule[key], src[key], `rule ${rule.code}.${key} diverged`);
    }
  }
  catalogRuleCount = mcpCatalog.length;
  assert.ok(catalogRuleCount > 0, 'rule catalog must not be empty');
}

/* 9. Sanity: the shipped MCP/bridge files are real and parseable */
for (const file of [
  'mcp/lceda-core.mjs',
  'mcp/lceda-scripts.mjs',
  'mcp/lceda-rules.mjs',
  'mcp/lceda-mcp-server.mjs',
  'scripts/local-bridge.mjs',
]) {
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.length > 1000, `${file} looks truncated`);
  assert.ok(!/--ext-uuid', 'eda', script\b/.test(text), `${file} still passes the script positionally`);
}

console.log('CLI ADAPTER VERIFICATION PASSED', {
  parityCases: parityCases.length,
  generatedScripts: Object.keys(LcedaScripts).length,
  catalogRules: catalogRuleCount,
  codeFileThreshold: CLI_CODE_SAFE_BYTES,
});
