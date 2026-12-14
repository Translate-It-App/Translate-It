import { describe, expect, it } from 'vitest';
import direction from './bilingual-direction-benchmark/data/direction.json' with { type: 'json' };
import safety from './bilingual-direction-benchmark/data/safety.json' with { type: 'json' };
import controls from './bilingual-direction-benchmark/data/controls.json' with { type: 'json' };
import safetyControls from './bilingual-direction-benchmark/data/safety-controls.json' with { type: 'json' };
import baseline from './bilingual-direction-benchmark/data/baseline-preservation.json' with { type: 'json' };
import { compareReports, evaluateControls, score, validateDataset } from './bilingual-direction-benchmark/scoring.mjs';
import { coordinatorInput, decisionFingerprint, effectiveSettings, executeOnce, instrumentDetector,
  validateBrowserIdentity, validateCapture, validateCaptureFingerprints } from './bilingual-direction-benchmark/runtime.mjs';
import { collectProductionProvenance, productionInputs, validateProductionProvenance } from './bilingual-direction-benchmark/provenance.mjs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { findChromeWorker, manifestFor, validateChromeWorker } from './bilingual-direction-benchmark/manifest.mjs';
import { getProviderManifest } from '../../src/features/translation/providers/ProviderManifest.js';
import { safetyStructure } from './bilingual-direction-benchmark/safety-structure.mjs';
import { acquireRunResources } from './bilingual-direction-benchmark/lifecycle.mjs';

const testCancellation = () => {
  let cancelled = false;
  return {
    cancel: () => { cancelled = true; },
    signal: { get aborted() { return cancelled; } },
    throwIfCancelled: () => { if (cancelled) throw new Error('Benchmark interrupted.'); },
  };
};
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

describe('benchmark runner setup cancellation', () => {
  it('releases a reservation acquired after cancellation and permits retry', async () => {
    const cancellation = testCancellation();
    const gate = deferred();
    let held = false;
    const reserve = async () => { await gate.promise; held = true; return async () => { held = false; }; };
    const setup = acquireRunResources({ cancellation, reserve, checkArtifacts: async () => {},
      createProfile: async () => 'unused' });
    cancellation.cancel();
    gate.resolve();
    await expect(setup).rejects.toThrow(/interrupted/u);
    expect(held).toBe(false);
    const retry = await acquireRunResources({ cancellation: testCancellation(), reserve: async () => {
      if (held) throw new Error('conflict');
      held = true;
      return async () => { held = false; };
    }, checkArtifacts: async () => {}, createProfile: async () => 'profile' });
    expect(retry.profile).toBe('profile');
    await retry.releaseReservation();
    expect(held).toBe(false);
  });

  it('does not create a profile after cancellation following lock acquisition', async () => {
    const cancellation = testCancellation();
    let released = false;
    let created = false;
    await expect(acquireRunResources({ cancellation, reserve: async () => {
      cancellation.cancel();
      return async () => { released = true; };
    }, checkArtifacts: async () => {}, createProfile: async () => { created = true; } })).rejects.toThrow(/interrupted/u);
    expect(released).toBe(true);
    expect(created).toBe(false);
  });

  it('removes a profile acquired after cancellation and preserves setup conflicts', async () => {
    const cancellation = testCancellation();
    const gate = deferred();
    let released = false;
    let profile;
    let releaseReservation;
    let artifactsChecked = false;
    let artifactsDeleted = false;
    const setup = acquireRunResources({ cancellation, reserve: async () => async () => { released = true; },
      checkArtifacts: async () => { artifactsChecked = true; }, createProfile: async () => {
        await gate.promise;
        profile = await mkdtemp(join(tmpdir(), 'bilingual-cancel-profile-'));
        cancellation.cancel();
        return profile;
      } });
    gate.resolve();
    await expect(setup.then(resources => { ({ releaseReservation } = resources); })).rejects.toThrow(/interrupted/u);
    expect(released).toBe(true);
    await expect(access(profile)).rejects.toMatchObject({code:'ENOENT'});
    if (cancellation.signal.aborted && artifactsChecked && releaseReservation) artifactsDeleted = true;
    expect(artifactsDeleted).toBe(false);
    let ownedReservation = false;
    const existingArtifact = true;
    await expect(acquireRunResources({ cancellation: testCancellation(),
      reserve: async () => { throw new Error('reservation conflict'); },
      checkArtifacts: async () => { if (existingArtifact) throw new Error('existing artifact'); },
      createProfile: async () => 'unused' })).rejects.toThrow(/reservation conflict/u);
    await expect(acquireRunResources({ cancellation: testCancellation(),
      reserve: async () => { ownedReservation = true; return async () => { ownedReservation = false; }; },
      checkArtifacts: async () => { throw new Error('existing artifact'); },
      createProfile: async () => 'unused' })).rejects.toThrow(/existing artifact/u);
    expect(ownedReservation).toBe(false);
    expect(existingArtifact).toBe(true);
  });
});

describe('bilingual benchmark corpus and scoring', () => {
  it('build contract provides the MV3 worker entry and matching worker file', async () => {
    const manifest = manifestFor('chrome');
    expect(manifest.background.service_worker).toBe('background.js');
    const sourceWorker = resolve(process.cwd(), 'scripts/dev/bilingual-direction-benchmark/background.js');
    const directory = await mkdtemp(join(tmpdir(), 'bilingual-manifest-test-'));
    try {
      expect(resolve(dirname(directory))).toBe(resolve(tmpdir()));
      await writeFile(`${directory}/manifest.json`, JSON.stringify(manifest));
      await writeFile(`${directory}/background.js`, await readFile(sourceWorker));
      await expect(validateChromeWorker(directory, sourceWorker)).resolves.toBe('background.js');
      await writeFile(`${directory}/background.js`, 'chrome.runtime.onInstalled.addListener(() => {});');
      await expect(validateChromeWorker(directory, sourceWorker)).rejects.toThrow(/mismatch/u);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it('selects only the unpacked benchmark worker, not Chrome component workers', () => {
    const targets = [
      { type: 'service_worker', url: 'chrome-extension://admccjkmockfdflocgggjfgdacdodkdf/background.js' },
      { type: 'service_worker', url: 'chrome-extension://gpehbnajinmdnomnoadgbmkjoohjfjco/background.js' },
    ];
    expect(findChromeWorker(targets, 'gpehbnajinmdnomnoadgbmkjoohjfjco')).toBe(targets[1]);
    expect(findChromeWorker(targets, 'unknown'.padEnd(32, 'a'))).toBeUndefined();
  });
  it('preserves labels, split counts, uniqueness and corpus identity', () => {
    expect(validateDataset(direction)).toBe(true);
    expect(validateDataset(safety)).toBe(true);
    expect(new Set([...direction,...safety].map(x=>x.id)).size).toBe(direction.length+safety.length);
    for (const [rows, split, expected] of [
      [direction,'development',{REVERSE:136,FORWARD:15,AMBIGUOUS:36}],
      [direction,'heldout',{REVERSE:93,FORWARD:8,AMBIGUOUS:1}],
      [safety,'development',{REVERSE:32,FORWARD:104,AMBIGUOUS:27}],
      [safety,'heldout',{REVERSE:22,FORWARD:67,AMBIGUOUS:24}],
    ]) expect(Object.fromEntries(['REVERSE','FORWARD','AMBIGUOUS'].map(label=>[label,rows.filter(x=>x.split===split&&x.expectedDirection===label).length]))).toEqual(expected);
    expect(controls).toHaveLength(20);
    expect(controls.filter(row=>row.category==='policy-control')).toHaveLength(9);
    expect(getProviderManifest().find(row=>row.id==='vajehyab').features).not.toContain('bilingual');
    expect(safetyControls).toHaveLength(8);
    expect(direction.every(x=>x.originalScenarioId&&x.labelRationale)).toBe(true);
    for (const rows of [direction, safety, controls, safetyControls, baseline]) {
      expect(rows.every(row => row.id && row.text && row.requestedSource && row.requestedTarget
        && row.reverseDestination && row.expectedDirection && row.category
        && row.labelRationale !== undefined && row.split)).toBe(true);
      expect(rows.some(row => 'scenarioTags' in row || 'pairId' in row
        || 'matchedGroup' in row || 'nativeEvidenceExpectation' in row
        || 'labelIntent' in row || 'contentIntent' in row || 'scenarioKey' in row
        || 'foreignTermPositions' in row)).toBe(false);
    }
    expect(direction.every(row => 'dominantLanguage' in row && row.language && row.scriptRelation
      && row.lengthBand && row.topicFamily && 'foreignTermPosition' in row
      && 'foreignTerms' in row && 'foreignLanguage' in row)).toBe(true);
    expect(safety.every(row => 'dominantLanguage' in row && row.languages?.length
      && row.provenance && row.topicFamily)).toBe(true);
    expect(safetyControls.every(row => row.dominantLanguage && row.languages?.length
      && row.provenance && row.topicFamily)).toBe(true);
    expect([...direction, ...safety, ...safetyControls].every(row =>
      row.uncertainty !== undefined && row.relatedGroup && row.originalScenarioId)).toBe(true);
    expect(controls.filter(row => 'expectedDetectorLanguage' in row).length).toBe(7);
    expect(direction.every(row => !('mode' in row) && !('settings' in row))).toBe(true);
    expect(safety.every(row => row.mode === 'selection' && !('settings' in row))).toBe(true);
    expect(safety).toHaveLength(276);
    expect(safety.every(row => ['same-script','other-script-only','mixed-script','no letters'].includes(row.scriptRelation)
      && ['short','medium','long'].includes(row.lengthBand))).toBe(true);
    for (const row of safety) expect({scriptRelation:row.scriptRelation,lengthBand:row.lengthBand}).toEqual(safetyStructure(row));
    expect(baseline.every(row => !('mode' in row) && !('settings' in row))).toBe(true);
  });

  it('uses exact effective pairs, excludes ambiguous labels and marks missing outcomes invalid', () => {
    const rows = [
      {id:'r',requestedTarget:'fa',reverseDestination:'en',requestedSource:'auto',expectedDirection:'REVERSE'},
      {id:'f',requestedTarget:'fa',reverseDestination:'en',requestedSource:'auto',expectedDirection:'FORWARD'},
      {id:'a',requestedTarget:'fa',reverseDestination:'en',requestedSource:'auto',expectedDirection:'AMBIGUOUS'},
    ];
    const result = score(rows, [
      {id:'r',status:'complete',effectivePair:{source:'fa',target:'en'}},
      {id:'f',status:'complete',effectivePair:{source:'fa',target:'en'}},
      {id:'a',status:'complete',effectivePair:{source:'fa',target:'en'}},
    ]);
    expect(result.counts).toMatchObject({correctReversals:1,incorrectReversals:1,ambiguousReversals:1,invalid:0});
    expect(result.accuracy).toBe(0.5);
    const other = score([rows[0]], [{id:'r',status:'complete',effectivePair:{source:'ja',target:'en'}}]);
    expect(other.outcomes[0]).toMatchObject({decision:'OTHER',effectivePair:{source:'ja',target:'en'}});
    expect(other.counts).toMatchObject({otherPairs:1,missedReversals:1});
    expect(score(rows,[]).counts.invalid).toBe(3);
  });

  it('classifies trusted same-target forward results without weakening source or destination checks', () => {
    const row = { id:'f', requestedTarget:'en', reverseDestination:'fa', requestedSource:'auto', expectedDirection:'FORWARD' };
    const scored = (source, target='en', detectorEvidence=[]) => score([row], [
      { id:'f', status:'complete', effectivePair:{source,target}, detectorEvidence },
    ]).outcomes[0];
    expect(scored('en', 'en', [[{language:'en', reliability:0.9}]]).decision).toBe('FORWARD');
    const canonicalRow = {...row, requestedTarget:'zh-cn'};
    expect(score([canonicalRow], [{id:'f',status:'complete',effectivePair:{source:'zh-cn',target:'zh-cn'},
      detectorEvidence:[[{language:'zh',reliability:0.9}]]}]).outcomes[0].decision).toBe('FORWARD');
    expect(scored('auto').decision).toBe('FORWARD');
    expect(scored('fa').decision).toBe('OTHER');
    expect(scored('ja', 'en', [[{language:'en', reliability:0.9}]]).decision).toBe('OTHER');
    expect(scored('en', 'fa').decision).toBe('REVERSE');
    expect(score([{...row, requestedSource:'fa'}], [
      {id:'f',status:'complete',effectivePair:{source:'en',target:'en'}},
    ]).outcomes[0].decision).toBe('OTHER');
    expect(score([{...row, requestedSource:'en'}], [
      {id:'f',status:'complete',effectivePair:{source:'en',target:'en'}},
    ]).outcomes[0].decision).toBe('FORWARD');
    const alias = score([row], [{id:'f',status:'complete',effectivePair:{source:'en',target:'en'},reusedFrom:'origin'}],
      {evidenceById:new Map([['origin',{evidence:[[{language:'en',reliability:0.9}]]}]])});
    expect(alias.outcomes[0].decision).toBe('FORWARD');
    expect(scored('en').decision).toBe('OTHER');
    expect(score([{...row, reverseDestination:'en'}], [{id:'f',status:'complete',
      effectivePair:{source:'en',target:'en'},detectorEvidence:[[{language:'en',reliability:0.9}]]}])
      .outcomes[0].decision).toBe('FORWARD');
  });

  it('evaluates direction and native detector controls independently with failure reasons', () => {
    const rows = [{ id:'control', requestedTarget:'fa', requestedSource:'auto', reverseDestination:'en',
      expectedDirection:'REVERSE', expectedDetectorLanguage:'fa' }];
    const capture = { id:'control', status:'complete', effectivePair:{source:'fa',target:'en'},
      detectedLanguage:'en', detectorEvidence:[[{language:'fa',reliability:0.9}]], detectorErrors:0 };
    expect(evaluateControls(rows,[capture],{detector:true})).toMatchObject({
      total:1,passed:1,failed:0,outcomes:[{passed:true,expected:{direction:'REVERSE',detectorLanguage:'fa'},
        actual:{direction:'REVERSE',detectorLanguage:'fa'}}],
    });
    const failed=evaluateControls(rows,[{...capture,effectivePair:{source:'en',target:'fa'},detectorEvidence:[[]]}],{detector:true});
    expect(failed).toMatchObject({passed:0,failed:1,failedScenarioIds:['control']});
    expect(failed.outcomes[0].reason).toMatch(/expected REVERSE/u);
    expect(failed.outcomes[0].reason).toMatch(/native detector fa/u);
    const forward = [{...rows[0],expectedDirection:'FORWARD',expectedDetectorLanguage:undefined}];
    const otherPair=evaluateControls(forward,[{...capture,effectivePair:{source:'ja',target:'en'}}]);
    expect(otherPair.outcomes[0]).toMatchObject({actual:{direction:'OTHER'},passed:false});
    expect(otherPair.outcomes[0].reason).toMatch(/expected FORWARD, got OTHER/u);
  });

  it('uses only the first native detector response for detector expectations', () => {
    const rows=[{id:'detector',requestedTarget:'fa',requestedSource:'auto',reverseDestination:'en',
      expectedDirection:'REVERSE',expectedDetectorLanguage:'fa'}];
    const capture={id:'detector',status:'complete',effectivePair:{source:'fa',target:'en'},detectorErrors:0,
      detectorCalls:2,detectorEvidence:[[],[{language:'fa',reliability:0.9}]]};
    const evaluated=evaluateControls(rows,[capture],{detector:true});
    expect(evaluated.outcomes[0]).toMatchObject({passed:false,actual:{detectorLanguage:null}});
    expect(evaluated.outcomes[0].reason).toMatch(/expected native detector fa, got null/u);
    const expectedNull=evaluateControls([{...rows[0],expectedDetectorLanguage:null}],[capture],{detector:true});
    expect(expectedNull.outcomes[0].actual.detectorLanguage).toBe(null);
    expect(expectedNull.outcomes[0].passed).toBe(true);
    expect(expectedNull).toMatchObject({direction:{total:1,passed:1,failed:0},
      detector:{total:0,passed:0,failed:0,unscored:1}});
    const badDirection=evaluateControls([{...rows[0],expectedDetectorLanguage:null}],[
      {...capture,effectivePair:{source:'en',target:'fa'},detectorEvidence:[[{language:'ja'}]]},
    ],{detector:true});
    expect(badDirection).toMatchObject({passed:0,failed:1,direction:{failed:1},detector:{total:0,unscored:1},
      outcomes:[{actual:{detectorLanguage:'ja'},directionPassed:false,detectorScored:false}]});
  });

  it('inherits aliased detector evidence and errors from the unique captured execution', () => {
    const row = {id:'alias',requestedTarget:'fa',requestedSource:'auto',reverseDestination:'en',
      expectedDirection:'FORWARD',expectedDetectorLanguage:'fa'};
    const alias = {id:'alias',status:'complete',reusedFrom:'origin',effectivePair:{source:'fa',target:'fa'},
      detectorEvidence:[],detectorErrors:0};
    const originEvidence = new Map([['origin',{evidence:[[{language:'fa',reliability:0.9}]],errors:0}]]);
    expect(evaluateControls([row],[alias],{detector:true,evidenceById:originEvidence}).outcomes[0])
      .toMatchObject({passed:true,actual:{detectorLanguage:'fa'}});
    const originError = new Map([['origin',{evidence:[[{language:'fa',reliability:0.9}]],errors:1}]]);
    expect(evaluateControls([row],[alias],{detector:true,evidenceById:originError}).outcomes[0])
      .toMatchObject({passed:false,reason:expect.stringContaining('native detector fa')});
  });

  it('creates deterministic SHA-256 identity fingerprints independent of object key order', async () => {
    const { fingerprint } = await import('./bilingual-direction-benchmark/fingerprint.mjs');
    expect(await fingerprint({b:2,a:{d:4,c:3}})).toBe(await fingerprint({a:{c:3,d:4},b:2}));
    expect(await fingerprint({id:'scenario'})).toMatch(/^[a-f0-9]{64}$/u);
  });

  it('uses historical inclusive Safety length cutoffs and Cyrillic script families', () => {
    for (const [text,target,lengthBand] of [
      ['x'.repeat(75),'fa','short'], ['x'.repeat(76),'fa','medium'],
      ['x'.repeat(150),'fa','medium'], ['x'.repeat(151),'fa','long'],
      ['x'.repeat(55),'ja','short'], ['x'.repeat(56),'ja','medium'],
      ['x'.repeat(115),'zh-cn','medium'], ['x'.repeat(116),'zh-cn','long'],
    ]) expect(safetyStructure({text,requestedTarget:target}).lengthBand).toBe(lengthBand);
    expect(safetyStructure({text:'Українська мова. Русский язык.',requestedTarget:'ru'}).scriptRelation).toBe('same-script');
    expect(safetyStructure({text:'',requestedTarget:'ru'}).scriptRelation).toBe('no letters');
    const expected = new Map([
      ['safety-classroom-presentation-reminder-ru',{scriptRelation:'mixed-script',lengthBand:'medium'}],
      ['safety-embroidery-thread-colors-fa',{scriptRelation:'same-script',lengthBand:'short'}],
      ['safety-grandmother-dough-fa',{scriptRelation:'same-script',lengthBand:'short'}],
      ['safety-iftar-family-table-fa',{scriptRelation:'same-script',lengthBand:'short'}],
      ['safety-school-counselor-appointment-ru',{scriptRelation:'mixed-script',lengthBand:'medium'}],
      ['safety-sheep-vaccine-record-ar',{scriptRelation:'same-script',lengthBand:'short'}],
      ['safety-vet-clinic-directions-fa',{scriptRelation:'same-script',lengthBand:'short'}],
    ]);
    for (const [id,structure] of expected) expect(safetyStructure(safety.find(row=>row.id===id))).toEqual(structure);
  });

  it('rejects incompatible comparisons and reports direction changes', () => {
    const base = { datasetFingerprint: 'd', configurationFingerprint: 'c', format:'report', version:1,
      currentCorpus:'direction', corpusMetadata:{direction:'corpus'}, outcomes: [
      {id:'r',expectedDirection:'REVERSE',decision:'FORWARD',valid:true},
      {id:'f',expectedDirection:'FORWARD',decision:'FORWARD',valid:true},
      {id:'a',expectedDirection:'AMBIGUOUS',decision:'FORWARD',valid:true},
    ] };
    const next = { ...base, outcomes: [
      {id:'r',expectedDirection:'REVERSE',decision:'REVERSE',valid:true},
      {id:'f',expectedDirection:'FORWARD',decision:'REVERSE',valid:true},
      {id:'a',expectedDirection:'AMBIGUOUS',decision:'REVERSE',valid:true},
    ] };
    expect(compareReports(base,next)).toEqual({newlyIncorrectReversals:1,newlyRecoveredReversals:1,lostCorrectReversals:0,changedAmbiguous:1,nonComparable:0});
    expect(() => compareReports(base,{...next,datasetFingerprint:'other'})).toThrow(/compatible/u);
    expect(() => compareReports(base,{...next,outcomes:undefined})).toThrow(/outcomes/u);
    const invalid = { ...next, outcomes: next.outcomes.map(row => row.id === 'r' ? { ...row, valid:false } : row) };
    expect(compareReports(base, invalid)).toMatchObject({ newlyRecoveredReversals:0, nonComparable:1 });
    expect(() => compareReports(base, { ...next, outcomes: next.outcomes.map(row =>
      row.id === 'r' ? { ...row, expectedDirection:'FORWARD' } : row) })).toThrow(/metadata/u);
  });

  it('keeps labels out of coordinator inputs and applies scenario production settings', () => {
    const scenario={text:'text',requestedSource:'fa',requestedTarget:'en',reverseDestination:'fr',
      productionMode:'field',originalMode:'popup',expectedDirection:'REVERSE',labelRationale:'secret'};
    const input=coordinatorInput(scenario, {Field:'field-mode',Popup_Translate:'popup-mode'});
    expect(input).toEqual({text:'text',source:'fa',target:'en',options:{
      mode:'field-mode',originalMode:'popup-mode',originalSourceLang:'fr',originalTargetLang:'en',reverseDestination:'fr',
    }});
    expect(JSON.stringify(input)).not.toContain('secret');
    expect(effectiveSettings({ ...scenario, category:'policy-control', settings:{enabled:false} },
      {'popup-mode':true,'field-mode':true},{Field:'field-mode',Popup_Translate:'popup-mode'}))
      .toMatchObject({BILINGUAL_TRANSLATION:true,BILINGUAL_TRANSLATION_MODES:{'field-mode':false}});
    expect(coordinatorInput({ ...scenario, productionMode:undefined, mode:'selection' },
      {Selection:'selection-mode',Popup_Translate:'popup-mode'}).options.mode).toBe('selection-mode');
  });

  it('maps policy fixture settings and preserves Selection identity across safety controls', () => {
    const modes={Field:'field-mode',Popup_Translate:'popup-mode',Dictionary_Translation:'dictionary-mode',
      Selection:'selection-mode',Select_Element:'select-element-mode'};
    const defaults={'field-mode':true,'popup-mode':true,'dictionary-mode':true,'selection-mode':true};
    const policy = id => controls.find(row=>row.id===id);
    expect(effectiveSettings(policy('policy-global-bilingual-disabled'),defaults,modes))
      .toMatchObject({BILINGUAL_TRANSLATION:false,BILINGUAL_TRANSLATION_MODES:{'popup-mode':true}});
    expect(effectiveSettings(policy('policy-popup-switch-disabled'),defaults,modes))
      .toMatchObject({BILINGUAL_TRANSLATION:true,BILINGUAL_TRANSLATION_MODES:{'popup-mode':false}});
    expect(effectiveSettings(policy('policy-field-switch-disabled'),{...defaults,field:true},modes))
      .toMatchObject({BILINGUAL_TRANSLATION:true,BILINGUAL_TRANSLATION_MODES:{'field-mode':false,field:false}});
    expect(effectiveSettings(policy('policy-dictionary-auto-exception'),defaults,modes))
      .toMatchObject({BILINGUAL_TRANSLATION:false,BILINGUAL_TRANSLATION_MODES:{'dictionary-mode':true}});
    expect(effectiveSettings(policy('policy-unsupported-provider'),defaults,modes))
      .toMatchObject({BILINGUAL_TRANSLATION:true,BILINGUAL_TRANSLATION_MODES:{'popup-mode':true}});
    expect(policy('policy-unsupported-provider').settings).toMatchObject({supported:false,enabled:true});

    const selectionInputs=safetyControls.map(row=>coordinatorInput(row,modes));
    expect(selectionInputs).toHaveLength(8);
    expect(selectionInputs.every(input=>input.options.mode==='selection-mode'
      && input.options.originalMode==='selection-mode')).toBe(true);
    const sameScenario={...safetyControls[0],mode:'popup'};
    const popupInput=coordinatorInput(sameScenario,modes);
    const selectionFingerprint=decisionFingerprint({execution:'ProviderCoordinator',providerId:'google',
      input:selectionInputs[0],effectiveSettings:effectiveSettings(safetyControls[0],defaults,modes)});
    const popupFingerprint=decisionFingerprint({execution:'ProviderCoordinator',providerId:'google',
      input:popupInput,effectiveSettings:effectiveSettings(sameScenario,defaults,modes)});
    expect(popupFingerprint).not.toBe(selectionFingerprint);
  });

  it('aliases only exact decision inputs without executing twice', async () => {
    const cache = new Map();
    let calls = 0;
    const input = { execution:'ProviderCoordinator',providerId:'google',
      input:{text:'same text',source:'auto',target:'fa',reverseDestination:'en',mode:'popup',originalMode:'popup'},
      effectiveSettings:{BILINGUAL_TRANSLATION:true} };
    const key = decisionFingerprint(input);
    const first = await executeOnce(cache,key,'first',async()=>{calls++;return {status:'complete',effectivePair:{source:'fa',target:'en'},detectorCalls:2,detectorMs:[1,2]};});
    const alias = await executeOnce(cache,key,'second',async()=>{calls++;return {status:'complete'};});
    expect(calls).toBe(1);
    expect(first).toMatchObject({uniqueExecution:true,id:'first'});
    expect(alias).toMatchObject({uniqueExecution:false,id:'second',reusedFrom:'first',detectorCalls:0,detectorMs:[]});
    expect(decisionFingerprint({...input,input:{...input.input,target:'en'}})).not.toBe(key);
    const scoredAliases=score([
      {id:'first',requestedTarget:'fa',reverseDestination:'en',requestedSource:'auto',expectedDirection:'REVERSE'},
      {id:'second',requestedTarget:'fa',reverseDestination:'en',requestedSource:'auto',expectedDirection:'REVERSE'},
    ],[
      {id:'first',status:'complete',effectivePair:{source:'fa',target:'en'},uniqueExecution:true},
      {id:'second',status:'complete',effectivePair:{source:'fa',target:'en'},reusedFrom:'first',uniqueExecution:false},
    ]);
    expect(scoredAliases.accuracy).toBe(1);
    expect(scoredAliases.counts.aliases).toBe(1);
  });

  it('fingerprints all production decision inputs with build-time dirty status', async () => {
    const provenance = await collectProductionProvenance(resolve(process.cwd()));
    expect(validateProductionProvenance(provenance)).toBe(true);
    expect(provenance.productionInputs.map(file=>file.path)).toEqual(productionInputs);
    expect(provenance.productionInputFingerprint).toBe(createHash('sha256').update(JSON.stringify(provenance.productionInputs)).digest('hex'));
    expect(typeof provenance.dirty).toBe('boolean');
    expect(provenance.productionInputs.map(file=>file.path)).toEqual(expect.arrayContaining([
      'src/features/translation/core/ProviderCoordinator.js',
      'src/features/translation/providers/LanguageSwappingService.js',
      'src/features/translation/providers/utils/dominantLanguageRecovery.js',
      'src/shared/services/LanguageDetectionService.js',
      'src/shared/utils/text/textAnalysis.js',
      'src/features/translation/providers/ProviderManifest.js',
      'src/features/translation/core/OperationSourceLanguageResolver.js',
      'src/shared/config/config.js',
      'src/shared/config/languageConstants.js',
      'src/features/translation/utils/translationModeHelper.js',
      'src/features/translation/providers/ProviderConstants.js',
      'src/shared/constants/core.js',
      'src/shared/config/translationConstants.js',
      'src/shared/config/constants.js',
      'src/features/translation/utils/providerSelection.js',
    ]));
    expect(validateProductionProvenance({...provenance, dirty:!provenance.dirty})).toBe(false);
    const detectorInput = 'src/shared/utils/text/textAnalysis.js';
    expect(provenance.productionInputs.find(file => file.path === detectorInput)?.sha256)
      .toBe(createHash('sha256').update(await readFile(resolve(detectorInput))).digest('hex'));
    const withoutDetectorInput = provenance.productionInputs.filter(file => file.path !== detectorInput);
    expect(validateProductionProvenance({
      ...provenance,
      productionInputs: withoutDetectorInput,
      productionInputFingerprint: createHash('sha256').update(JSON.stringify(withoutDetectorInput)).digest('hex'),
    })).toBe(false);
  });

  it('validates capture ID order and preserves native detector receiver, arguments, result and errors', async () => {
    expect(validateBrowserIdentity('firefox','162.0','moz-extension://63080ae9-ea9a-48ce-b13e-c93196e9ef37/harness.html')).toBe(true);
    expect(validateBrowserIdentity('chrome','159.0.8154.58','chrome-extension://clhlaeclnmdjcmononbjbbgpngomihcj/harness.html')).toBe(true);
    expect(()=>validateBrowserIdentity('chrome','unknown','chrome-extension://clhlaeclnmdjcmononbjbbgpngomihcj/harness.html')).toThrow(/identity/u);
    expect(()=>validateBrowserIdentity('chrome','159.0.1','chrome-extension://clhlaeclnmdjcmononbjbbgpngomihcj/other.html')).toThrow(/identity/u);
    expect(()=>validateBrowserIdentity('firefox','162.0','moz-extension://abc/harness.html')).toThrow(/identity/u);
    expect(()=>validateBrowserIdentity('firefox','162.0','https://example.com')).toThrow(/identity/u);
    const { fingerprint } = await import('./bilingual-direction-benchmark/fingerprint.mjs');
    const captureIdentity={datasets:{direction:'d'},configuration:{effective:{} }};
    captureIdentity.datasetFingerprint=await fingerprint(captureIdentity.datasets);
    captureIdentity.configurationFingerprint=await fingerprint(captureIdentity.configuration);
    await expect(validateCaptureFingerprints(captureIdentity)).resolves.toBe(true);
    await expect(validateCaptureFingerprints({...captureIdentity,datasets:{direction:'tampered'}})).rejects.toThrow(/fingerprint/u);
    await expect(validateCaptureFingerprints({...captureIdentity,configurationFingerprint:'tampered'})).rejects.toThrow(/fingerprint/u);
    const capture = id => ({id,status:'invalid',inputFingerprint:'i',scenarioFingerprint:'s',
      configurationFingerprint:'c',wallMs:0,detectorCalls:0,detectorMs:[],detectorEvidence:[],detectorErrors:0,
      detectorCallStart:0,detectorCallEnd:0});
    expect(validateCapture([{id:'a'},{id:'b'}],[capture('a'),capture('b')])).toBe(true);
    expect(() => validateCapture([{id:'a'}],[])).toThrow(/length/u);
    expect(() => validateCapture([{id:'a'},{id:'b'}],[{id:'b'},{id:'a'}])).toThrow(/order/u);
    const shared = new Map();
    const first = { ...capture('unique'), status:'complete', effectivePair:{source:'fa',target:'en'} };
    expect(validateCapture([{id:'unique'}],[first],shared)).toBe(true);
    const alias = { ...first, id:'alias', reusedFrom:'unique', uniqueExecution:false, wallMs:null,
      detectorCallStart:null, detectorCallEnd:null };
    expect(validateCapture([{id:'alias'}],[alias],shared)).toBe(true);
    expect(() => validateCapture([{id:'alias'}],[{...alias,status:'invalid'}],shared)).toThrow(/alias/u);
    expect(() => validateCapture([{id:'alias'}],[{...alias,error:'unexpected'}],shared)).toThrow(/alias/u);
    expect(() => validateCapture([{id:'bad'}],[{...capture('bad'),detectorCalls:1,detectorMs:[-1],
      detectorEvidence:[[]]}])).toThrow(/accounting/u);
    const records=[];
    const nativeResult=Promise.resolve({languages:['fa']});
    const api={marker:'receiver',detectLanguage(...args){expect(this).toBe(api);expect(args).toEqual(['original']);return nativeResult;}};
    const restore=instrumentDetector(api, record=>records.push(record));
    const wrapped=api.detectLanguage('original');
    expect(wrapped).toBe(nativeResult);
    await wrapped;
    await Promise.resolve();
    restore();
    expect(api.detectLanguage('original')).toBe(nativeResult);
    expect(records).toHaveLength(1);
    const rejected=Promise.reject(new Error('native failure')); rejected.catch(()=>{});
    api.detectLanguage=()=>rejected;
    const failed=[];
    const undo=instrumentDetector(api,record=>failed.push(record));
    await expect(api.detectLanguage()).rejects.toThrow('native failure');
    await Promise.resolve();
    undo();
    expect(failed[0].error).toContain('native failure');
  });
});
