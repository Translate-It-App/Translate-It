import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { compareReports } from './scoring.mjs';
const [beforeFile, afterFile, corpus = 'direction', outputFile] = process.argv.slice(2);
if (!beforeFile || !afterFile || !outputFile) throw new Error('Usage: node compare.mjs <before.json> <after.json> <direction|safety> <output.json>');
const before = JSON.parse(await readFile(beforeFile, 'utf8'));
const after = JSON.parse(await readFile(afterFile, 'utf8'));
if (before.format !== 'translate-it-bilingual-direction-report' || after.format !== before.format
  || before.version !== after.version || before.browser?.name !== after.browser?.name
  || before.browser?.version !== after.browser?.version
  || !before.datasetFingerprint || !after.datasetFingerprint
  || !before.configurationFingerprint || !after.configurationFingerprint
  || !before.corpusMetadata?.[corpus] || !after.corpusMetadata?.[corpus]) throw new Error('Browser/report identities or comparison metadata differ.');
const comparison = compareReports(
  { ...before, currentCorpus: corpus, outcomes: before.corpora?.[corpus]?.outcomes },
  { ...after, currentCorpus: corpus, outcomes: after.corpora?.[corpus]?.outcomes },
);
await writeFile(outputFile, `${JSON.stringify({ corpus, comparison }, null, 2)}\n`);
console.log(JSON.stringify(comparison));
