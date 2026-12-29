#!/usr/bin/env node
/**
 * CLI to validate a matchedPairs dataset and write blinded cases, a separate
 * answer key, unmatched/failed metadata, and a deterministic validation report.
 *
 * Reuses the single shared parser/validator/hashing module in ./public/schema.js.
 * Does NOT modify source text, Unicode marks, whitespace, punctuation, or outputs.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { splitImportedMatchedPairsDataset } from './public/schema.js';

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TOOL_DIR, '../../../../');
const DEFAULT_OUTPUT_DIR = path.join(
  REPO_ROOT,
  'dist/dev/inline-translation-quality-benchmark/human-evaluation',
);

function parseArgs(argv) {
  const opts = {
    input: null,
    outputDir: DEFAULT_OUTPUT_DIR,
    datasetId: undefined,
    datasetLabel: undefined,
    evidenceStatus: undefined,
    evidenceNote: undefined,
    unmatchedFile: null,
    allowMarkerLeak: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--input' || arg === '-i') opts.input = argv[++i];
    else if (arg === '--output-dir' || arg === '-o') opts.outputDir = argv[++i];
    else if (arg === '--dataset-id') opts.datasetId = argv[++i];
    else if (arg === '--dataset-label') opts.datasetLabel = argv[++i];
    else if (arg === '--evidence-status') opts.evidenceStatus = argv[++i];
    else if (arg === '--evidence-note') opts.evidenceNote = argv[++i];
    else if (arg === '--unmatched-file') opts.unmatchedFile = argv[++i];
    else if (arg === '--allow-marker-leak') opts.allowMarkerLeak = true;
    else if (!arg.startsWith('-') && !opts.input) opts.input = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function printUsage() {
  console.log(`Usage:
  node prepare-dataset.mjs --input <matched-pairs.json> [options]

Options:
  -i, --input <path>             Path to matchedPairs JSON dataset (required)
  -o, --output-dir <path>        Output directory (default: dist/dev/inline-translation-quality-benchmark/human-evaluation)
  --dataset-id <id>              Override datasetId
  --dataset-label <label>        Override display label
  --evidence-status <status>     previously-observed | unseen | synthetic-example | custom-imported
  --evidence-note <note>         Override methodological note
  --unmatched-file <path>        Optional JSON file describing unmatched/failed/deferred context
  --allow-marker-leak            Record marker leaks in validation report instead of rejecting
  -h, --help                     Show this help`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }
  if (!opts.input) {
    printUsage();
    throw new Error('Missing required --input <matched-pairs.json> argument.');
  }

  const inputPath = path.resolve(opts.input);
  const outputDir = path.resolve(opts.outputDir);
  const raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));

  let extraUnmatched = null;
  if (opts.unmatchedFile) {
    extraUnmatched = JSON.parse(fs.readFileSync(path.resolve(opts.unmatchedFile), 'utf8'));
  }

  const fallbackLabel = path.basename(inputPath, path.extname(inputPath));
  const { blindDataset, answerKey, unmatchedOrFailed, validationReport } =
    await splitImportedMatchedPairsDataset(raw, fallbackLabel, {
      datasetId: opts.datasetId,
      datasetLabel: opts.datasetLabel,
      evidenceStatus: opts.evidenceStatus,
      evidenceNote: opts.evidenceNote,
      unmatchedOrFailed: extraUnmatched,
      strictNoMarkerLeak: !opts.allowMarkerLeak,
    });

  if (opts.allowMarkerLeak && validationReport.anyMarkerLeak) {
    console.error(
      'WARNING: Marker leak detected and recorded in dataset-validation.json because --allow-marker-leak was explicitly enabled.',
    );
  }

  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(
    path.join(outputDir, 'blind-cases.json'),
    JSON.stringify(blindDataset, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(outputDir, 'answer-key.json'),
    JSON.stringify(answerKey, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(outputDir, 'unmatched-and-failed.json'),
    JSON.stringify(unmatchedOrFailed, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(outputDir, 'dataset-validation.json'),
    JSON.stringify(validationReport, null, 2) + '\n',
    'utf8',
  );

  // Never print randomized/derived strategy assignments.
  console.log(
    JSON.stringify(
      {
        status: 'ok',
        datasetId: blindDataset.datasetId,
        datasetHash: blindDataset.datasetHash.slice(0, 16) + '…',
        evidenceStatus: blindDataset.evidenceStatus,
        matchedCases: blindDataset.caseCount,
        unmatchedCases: unmatchedOrFailed.cases.length,
        languagePairCounts: validationReport.languagePairCounts,
        categoryCounts: validationReport.categoryCounts,
        allSlotsMatch: validationReport.allSlotsMatch,
        anyMarkerLeak: validationReport.anyMarkerLeak,
        outputDir,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(`prepare-dataset failed: ${err.message}`);
  process.exit(1);
});
