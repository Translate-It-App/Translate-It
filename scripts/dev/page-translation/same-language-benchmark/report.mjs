import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { POLICY_IDS } from './fixtures.mjs';

function emptyPolicyStats(id) {
  return {
    policyId: id,
    totalEligible: 0,
    expectedSkip: 0,
    expectedTranslate: 0,
    ignoredOrFiltered: 0,
    correctSkips: 0,
    correctSkipsShort: 0,
    correctSkipsFull: 0,
    falseSkips: 0,
    missedSkips: 0,
    dispatchedItems: 0,
    dispatchedChars: 0,
    totalEligibleChars: 0,
    detectorCalls: 0,
    falseSkipDetails: [],
    missedSkipDetails: [],
    reportedSnippetOutcomes: [],
  };
}

function finalizeStats(statsById) {
  for (const id of POLICY_IDS) {
    const s = statsById[id];
    s.falseSkipRate = s.expectedTranslate > 0 ? Number((s.falseSkips / s.expectedTranslate).toFixed(4)) : 0;
    s.correctSkipRate = s.expectedSkip > 0 ? Number((s.correctSkips / s.expectedSkip).toFixed(4)) : 0;
    s.charReductionPct = s.totalEligibleChars > 0
      ? Number((((s.totalEligibleChars - s.dispatchedChars) / s.totalEligibleChars) * 100).toFixed(1))
      : 0;
  }
  return POLICY_IDS.map(id => statsById[id]);
}

function accumulateFixtures(fixtures) {
  const statsById = Object.fromEntries(POLICY_IDS.map(id => [id, emptyPolicyStats(id)]));

  for (const fixture of fixtures) {
    for (const node of fixture.nodes ?? []) {
      const eligible = node.shouldTranslate && node.expect !== 'ignore';
      if (!eligible) {
        for (const id of POLICY_IDS) statsById[id].ignoredOrFiltered += 1;
        continue;
      }

      for (const id of POLICY_IDS) {
        const s = statsById[id];
        const decision = node.policies?.[id] ?? { skip: false, reason: 'missing', calls: 0 };
        s.totalEligible += 1;
        s.totalEligibleChars += node.length;
        s.detectorCalls += decision.calls ?? 0;

        if (node.reportedExact) {
          s.reportedSnippetOutcomes.push({
            fixtureId: fixture.id,
            split: fixture.split ?? 'tuning',
            text: node.text,
            expect: node.expect,
            skip: decision.skip,
            reason: decision.reason,
          });
        }

        if (node.expect === 'skip') {
          s.expectedSkip += 1;
          if (decision.skip) {
            s.correctSkips += 1;
            if (node.segmentKind === 'short-fragment') s.correctSkipsShort += 1;
            else s.correctSkipsFull += 1;
          } else {
            s.missedSkips += 1;
            s.dispatchedItems += 1;
            s.dispatchedChars += node.length;
            s.missedSkipDetails.push({
              fixtureId: fixture.id,
              split: fixture.split ?? 'tuning',
              category: fixture.category,
              segmentKind: node.segmentKind,
              text: node.text,
              reason: decision.reason,
            });
          }
        } else {
          s.expectedTranslate += 1;
          if (decision.skip) {
            s.falseSkips += 1;
            s.falseSkipDetails.push({
              fixtureId: fixture.id,
              split: fixture.split ?? 'tuning',
              category: fixture.category,
              segmentKind: node.segmentKind,
              targetLanguage: fixture.targetLanguage,
              text: node.text,
              reason: decision.reason,
            });
          } else {
            s.dispatchedItems += 1;
            s.dispatchedChars += node.length;
          }
        }
      }
    }
  }

  return finalizeStats(statsById);
}

/**
 * Compute deterministic metrics separately for tuning, validation, and combined
 * splits, plus discovery accounting, scheduler verification, and PR #553 checks.
 */
export function scoreCapture(capture) {
  const fixtures = capture?.deterministicResults?.fixtures ?? [];
  const tuningFixtures = fixtures.filter(f => (f.split ?? 'tuning') === 'tuning');
  const validationFixtures = fixtures.filter(f => f.split === 'validation');

  const discoverySummary = {
    totalFixtures: fixtures.length,
    allAccountedFor: fixtures.every(f => f.discoveryAudit?.allAccountedFor !== false),
    failedFixtures: fixtures
      .filter(f => f.discoveryAudit && !f.discoveryAudit.allAccountedFor)
      .map(f => ({ id: f.id, audit: f.discoveryAudit })),
    totalExpectedBridgeUnits: fixtures.reduce((sum, f) => sum + (f.discoveryAudit?.expectedBridgeUnits ?? 0), 0),
    totalDiscoveredUnits: fixtures.reduce((sum, f) => sum + (f.discoveryAudit?.discoveredUnits ?? f.discoveredCount ?? 0), 0),
    totalEvaluatedUnits: fixtures.reduce((sum, f) => sum + (f.evaluatedCount ?? 0), 0),
  };

  const schedulerSummary = {
    totalFixtures: fixtures.length,
    checkedFixtures: fixtures.filter(f => Boolean(f.schedulerVerification)).length,
    allPassed: fixtures.every(f => !f.schedulerVerification || f.schedulerVerification.passed),
    failedFixtures: fixtures
      .filter(f => f.schedulerVerification && !f.schedulerVerification.passed)
      .map(f => ({ id: f.id, verification: f.schedulerVerification })),
    totalEnqueued: fixtures.reduce((sum, f) => sum + (f.schedulerVerification?.enqueuedCount ?? 0), 0),
    totalDispatched: fixtures.reduce((sum, f) => sum + (f.schedulerVerification?.dispatchedItems ?? 0), 0),
    totalBatches: fixtures.reduce((sum, f) => sum + (f.schedulerVerification?.batchCount ?? 0), 0),
  };

  const pr553 = capture?.deterministicResults?.pr553Verification ?? [];
  const pr553Summary = {
    totalCases: pr553.length,
    passedCases: pr553.filter(c => c.passed).length,
    allPassed: pr553.length > 0 && pr553.every(c => c.passed),
    cases: pr553,
  };

  return {
    browser: capture.browser,
    browserVersion: capture.browserVersion,
    capturedAt: capture.capturedAt,
    elapsedMs: capture.elapsedMs,
    detectorStats: capture.detectorStats,
    policySummary: accumulateFixtures(fixtures),
    splitSummaries: {
      tuning: { fixtureCount: tuningFixtures.length, policies: accumulateFixtures(tuningFixtures) },
      validation: { fixtureCount: validationFixtures.length, policies: accumulateFixtures(validationFixtures) },
    },
    discoverySummary,
    schedulerSummary,
    pr553Summary,
    liveProviderDistortion: capture.liveProviderDistortion,
  };
}

function renderPolicyTable(policies) {
  const lines = [
    '| Policy | False Skips | Correct Skips (Short / Full) | Missed Skips | Char Reduction | Detector Calls |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const s of policies) {
    lines.push(
      `| \`${s.policyId}\` | ${s.falseSkips}/${s.expectedTranslate} (${(s.falseSkipRate * 100).toFixed(1)}%) `
      + `| ${s.correctSkips}/${s.expectedSkip} (${s.correctSkipsShort} short / ${s.correctSkipsFull} full) `
      + `| ${s.missedSkips} | ${s.charReductionPct}% | ${s.detectorCalls} |`,
    );
  }
  return lines;
}

export function renderMarkdownReport(report) {
  const lines = [
    `# Page Translation Same-Language Benchmark — ${report.browser ?? 'unknown'} (${report.browserVersion ?? 'unknown'})`,
    '',
    `- Captured: \`${report.capturedAt}\``,
    `- Total elapsed: \`${report.elapsedMs} ms\``,
    `- Native detector calls (total across harness): \`${report.detectorStats?.rawCalls ?? 0}\` (\`${report.detectorStats?.avgCallMs ?? 0} ms/call\`, \`${report.detectorStats?.totalMs ?? 0} ms\` detector time)`,
    '',
    '## Pipeline Verification',
    '',
    `- Discovery accounting: **${report.discoverySummary.allAccountedFor ? 'PASS' : 'FAIL'}** (${report.discoverySummary.totalDiscoveredUnits}/${report.discoverySummary.totalExpectedBridgeUnits} bridge units discovered, ${report.discoverySummary.totalEvaluatedUnits} eligible evaluated)`,
    `- Scheduler dispatch verification: **${report.schedulerSummary.allPassed ? 'PASS' : 'FAIL'}** (${report.schedulerSummary.totalDispatched}/${report.schedulerSummary.totalEnqueued} dispatched across ${report.schedulerSummary.totalBatches} script-pure AUTO batches)`,
    `- PR #553 independent AUTO verification: **${report.pr553Summary.passedCases}/${report.pr553Summary.totalCases} passed**`,
    '',
    `## Tuning Split (${report.splitSummaries.tuning.fixtureCount} fixtures)`,
    '',
    ...renderPolicyTable(report.splitSummaries.tuning.policies),
    '',
    `## Validation Split — Independent Holdout (${report.splitSummaries.validation.fixtureCount} fixtures)`,
    '',
    ...renderPolicyTable(report.splitSummaries.validation.policies),
    '',
    '## Combined Summary',
    '',
    ...renderPolicyTable(report.policySummary),
    '',
    '## Exact Reported Fragment (`"من قبلا"`) Outcomes',
    '',
    '| Policy | Fixture | Expected | Skipped? | Reason |',
    '| --- | --- | --- | --- | --- |',
  ];

  for (const s of report.policySummary) {
    for (const o of s.reportedSnippetOutcomes) {
      lines.push(`| \`${s.policyId}\` | \`${o.fixtureId}\` | \`${o.expect}\` | ${o.skip ? 'YES' : 'NO'} | \`${o.reason}\` |`);
    }
  }

  lines.push('', '## False Skip Details (Individual)', '');
  const anyFalseSkips = report.policySummary.some(s => s.falseSkipDetails.length > 0);
  if (!anyFalseSkips) {
    lines.push('None recorded.');
  } else {
    for (const s of report.policySummary) {
      if (s.falseSkipDetails.length === 0) continue;
      lines.push(`### \`${s.policyId}\` (${s.falseSkipDetails.length})`, '');
      for (const d of s.falseSkipDetails) {
        lines.push(`- [${d.split}] \`${d.fixtureId}\` (${d.category}, ${d.segmentKind}, target=\`${d.targetLanguage}\`): "${d.text}" (\`${d.reason}\`)`);
      }
      lines.push('');
    }
  }

  lines.push('', '## Live Provider Distortion (Separate)', '');
  lines.push(`- Included in deterministic run: \`${Boolean(report.liveProviderDistortion?.included)}\``);
  lines.push(`- Status: \`${report.liveProviderDistortion?.status ?? 'not-run'}\``);
  lines.push(`- Note: ${report.liveProviderDistortion?.note ?? ''}`);
  lines.push('');

  return `${lines.join('\n')}\n`;
}

// CLI entrypoint
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , browserArg, capturePath, reportJsonPath] = process.argv;
  if (!browserArg || !capturePath || !reportJsonPath) {
    console.error('Usage: node report.mjs <browser> <capture.json> <report.json>');
    process.exit(1);
  }
  const capture = JSON.parse(await readFile(capturePath, 'utf8'));
  capture.browser = capture.browser ?? browserArg;
  const report = scoreCapture(capture);
  await mkdir(dirname(reportJsonPath), { recursive: true });
  await writeFile(reportJsonPath, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(reportJsonPath.replace(/\.json$/u, '.md'), renderMarkdownReport(report));
  console.log(`Wrote report: ${reportJsonPath}`);
}
