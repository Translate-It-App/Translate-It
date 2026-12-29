#!/usr/bin/env node
/**
 * Zero-dependency localhost HTTP server for the offline blinded human
 * semantic evaluation tool.
 *
 * - Binds strictly to 127.0.0.1 with a strict Content-Security-Policy.
 * - Resolves all tool paths relative to import.meta.url.
 * - Serves generated datasets from --data-dir / EVAL_DATA_DIR or
 *   dist/dev/inline-translation-quality-benchmark/human-evaluation/.
 * - Falls back automatically to the committed synthetic example dataset
 *   (prepared in memory) so a fresh checkout launches immediately without
 *   any pre-existing local artifacts.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { splitImportedMatchedPairsDataset } from './public/schema.js';

const TOOL_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TOOL_DIR, '../../../../');
const PUBLIC_DIR = path.join(TOOL_DIR, 'public');
const DEFAULT_DATA_DIR = path.join(
  REPO_ROOT,
  'dist/dev/inline-translation-quality-benchmark/human-evaluation',
);
const SYNTHETIC_DATASET_PATH = path.join(TOOL_DIR, 'examples/synthetic-dataset.json');

const HOST = '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function parseArgs(argv) {
  const opts = {
    port: Number.parseInt(process.env.PORT || '4173', 10),
    dataDir: process.env.EVAL_DATA_DIR || null,
    synthetic: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--port' || arg === '-p') opts.port = Number.parseInt(argv[++i], 10);
    else if (arg === '--data-dir' || arg === '-d') opts.dataDir = argv[++i];
    else if (arg === '--synthetic') opts.synthetic = true;
    else if (/^\d+$/.test(arg)) opts.port = Number.parseInt(arg, 10);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new Error(`Invalid port: ${String(opts.port)}`);
  }
  return opts;
}

async function resolveDataSource(opts) {
  if (!opts.synthetic) {
    const candidateDir = path.resolve(opts.dataDir || DEFAULT_DATA_DIR);
    const blindFile = path.join(candidateDir, 'blind-cases.json');
    if (fs.existsSync(blindFile)) {
      return { mode: 'dir', dir: candidateDir, label: candidateDir };
    }
    if (opts.dataDir) {
      throw new Error(`Dataset directory does not contain blind-cases.json: ${candidateDir}`);
    }
  }

  const raw = JSON.parse(fs.readFileSync(SYNTHETIC_DATASET_PATH, 'utf8'));
  const { blindDataset, answerKey, unmatchedOrFailed, validationReport } =
    await splitImportedMatchedPairsDataset(raw, 'Synthetic Example');
  const files = new Map([
    ['blind-cases.json', JSON.stringify(blindDataset, null, 2) + '\n'],
    ['answer-key.json', JSON.stringify(answerKey, null, 2) + '\n'],
    ['unmatched-and-failed.json', JSON.stringify(unmatchedOrFailed, null, 2) + '\n'],
    ['dataset-validation.json', JSON.stringify(validationReport, null, 2) + '\n'],
  ]);
  return { mode: 'memory', files, label: 'synthetic example (in-memory)' };
}

function resolvePublicPath(urlPath) {
  let clean;
  try {
    clean = decodeURIComponent(urlPath.split('?')[0]);
  } catch {
    return null;
  }
  if (clean === '/' || clean === '') return path.join(PUBLIC_DIR, 'index.html');
  const rel = clean.replace(/^\/+/, '');
  const full = path.resolve(PUBLIC_DIR, rel);
  return full.startsWith(PUBLIC_DIR + path.sep) ? full : null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`Usage: node serve.mjs [--port <port>] [--data-dir <dir>] [--synthetic]`);
    return;
  }

  const dataSource = await resolveDataSource(opts);

  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const reqUrl = req.url || '/';
    let cleanPath;
    try {
      cleanPath = decodeURIComponent(reqUrl.split('?')[0]);
    } catch {
      res.writeHead(400, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (cleanPath.startsWith('/data/')) {
      const rel = cleanPath.slice('/data/'.length);
      if (dataSource.mode === 'memory') {
        const body = dataSource.files.get(rel);
        if (!body) {
          res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }

      const full = path.resolve(dataSource.dir, rel);
      if (!full.startsWith(dataSource.dir + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
        res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(full).pipe(res);
      return;
    }

    const filePath = resolvePublicPath(reqUrl);
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(filePath).pipe(res);
  });

  server.listen(opts.port, HOST, () => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : opts.port;
    console.log(`Blinded human evaluation tool running at http://${HOST}:${port}/`);
    console.log(`Dataset source: ${dataSource.label}`);
    console.log('Offline-only (bound to 127.0.0.1). Press Ctrl+C to stop.');
  });

  process.on('SIGINT', () => server.close(() => process.exit(0)));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
}

main().catch((err) => {
  console.error(`serve failed: ${err.message}`);
  process.exit(1);
});
