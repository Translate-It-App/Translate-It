/**
 * Pure statistics aggregation and JSON/CSV export formatting
 * for offline blinded human semantic evaluation.
 *
 * Explicitly avoids:
 * - Combined arbitrary weighted scores.
 * - Automatic GO/NO-GO verdicts.
 * - Statistical significance claims on small datasets.
 */
import { CRITERIA, ISSUE_TAGS } from './schema.js';

function createBucket() {
  return {
    totalCases: 0,
    candidateWins: 0,
    baselineWins: 0,
    ties: 0,
    bothUnacceptable: 0,
    unable: 0,
    skipped: 0,
  };
}

function finalizeBucket(b) {
  const decisiveTotal = b.candidateWins + b.baselineWins;
  const evaluableTotal = b.candidateWins + b.baselineWins + b.ties + b.bothUnacceptable;
  const answeredTotal = evaluableTotal + b.unable;
  return {
    ...b,
    decisiveTotal,
    evaluableTotal,
    answeredTotal,
    rates: {
      candidateAmongDecisive:
        decisiveTotal > 0 ? { numerator: b.candidateWins, denominator: decisiveTotal } : null,
      baselineAmongDecisive:
        decisiveTotal > 0 ? { numerator: b.baselineWins, denominator: decisiveTotal } : null,
      candidateAmongEvaluable:
        evaluableTotal > 0 ? { numerator: b.candidateWins, denominator: evaluableTotal } : null,
      baselineAmongEvaluable:
        evaluableTotal > 0 ? { numerator: b.baselineWins, denominator: evaluableTotal } : null,
      candidateAmongAllCases: { numerator: b.candidateWins, denominator: b.totalCases },
      baselineAmongAllCases: { numerator: b.baselineWins, denominator: b.totalCases },
      tiesAmongAllCases: { numerator: b.ties, denominator: b.totalCases },
      bothUnacceptableAmongAllCases: { numerator: b.bothUnacceptable, denominator: b.totalCases },
      unableAmongAllCases: { numerator: b.unable, denominator: b.totalCases },
      skippedAmongAllCases: { numerator: b.skipped, denominator: b.totalCases },
    },
  };
}

export function formatRatio(ratio) {
  if (!ratio || ratio.denominator === 0) return '— (0/0)';
  const pct = Math.round((ratio.numerator / ratio.denominator) * 1000) / 10;
  return `${ratio.numerator}/${ratio.denominator} (${pct}%)`;
}

function mapVoteToStrategy(vote, slotStrategy) {
  if (!vote) return 'skipped';
  if (vote === 'A') return slotStrategy.A;
  if (vote === 'B') return slotStrategy.B;
  return vote;
}

function recordVote(bucket, outcome) {
  bucket.totalCases += 1;
  if (outcome === 'candidate') bucket.candidateWins += 1;
  else if (outcome === 'baseline') bucket.baselineWins += 1;
  else if (outcome === 'tie') bucket.ties += 1;
  else if (outcome === 'both_unacceptable') bucket.bothUnacceptable += 1;
  else if (outcome === 'unable') bucket.unable += 1;
  else bucket.skipped += 1;
}

export function computeRevealedReport({ blindDataset, answerKey, session }) {
  const caseById = new Map(blindDataset.cases.map((c) => [c.caseId, c]));

  const byCriterion = {};
  for (const crit of CRITERIA) {
    byCriterion[crit.id] = createBucket();
  }

  const byPair = new Map();
  const byCategory = new Map();
  const byIssue = new Map();
  for (const issue of ISSUE_TAGS) {
    byIssue.set(issue.id, {
      id: issue.id,
      labelFa: issue.labelFa,
      labelEn: issue.labelEn,
      candidateCount: 0,
      baselineCount: 0,
      bothCount: 0,
      totalCasesFlagged: 0,
    });
  }

  const getOrCreateCritMap = (outerMap, key) => {
    let inner = outerMap.get(key);
    if (!inner) {
      inner = new Map();
      outerMap.set(key, inner);
    }
    return inner;
  };

  const getOrCreateBucket = (critMap, critId) => {
    let bucket = critMap.get(critId);
    if (!bucket) {
      bucket = createBucket();
      critMap.set(critId, bucket);
    }
    return bucket;
  };

  const revealedCases = [];

  for (const caseId of session.order) {
    const c = caseById.get(caseId);
    const keyEntry = answerKey.entries[caseId];
    const ab = session.abMap[caseId];
    const resp = session.responses[caseId] || { votes: {}, issues: {}, notes: '', skipped: false };

    const slotStrategy = {
      A: keyEntry[ab.A],
      B: keyEntry[ab.B],
    };

    const votesMapped = {};
    for (const crit of CRITERIA) {
      const rawVote = resp.skipped ? null : resp.votes?.[crit.id] || null;
      const outcome = mapVoteToStrategy(rawVote, slotStrategy);
      votesMapped[crit.id] = {
        displayedVote: rawVote || 'skipped',
        revealedOutcome: outcome,
      };
      recordVote(byCriterion[crit.id], outcome);

      recordVote(getOrCreateBucket(getOrCreateCritMap(byPair, c.pair), crit.id), outcome);
      recordVote(getOrCreateBucket(getOrCreateCritMap(byCategory, keyEntry.category), crit.id), outcome);
    }

    const issuesMapped = {};
    if (!resp.skipped && resp.issues) {
      for (const issue of ISSUE_TAGS) {
        const side = resp.issues[issue.id] || null;
        if (!side) continue;
        const issueStats = byIssue.get(issue.id);
        let revealedSide;
        if (side === 'both') {
          revealedSide = 'both';
          issueStats.bothCount += 1;
          issueStats.candidateCount += 1;
          issueStats.baselineCount += 1;
        } else {
          const strat = slotStrategy[side];
          revealedSide = strat;
          if (strat === 'candidate') issueStats.candidateCount += 1;
          if (strat === 'baseline') issueStats.baselineCount += 1;
        }
        issueStats.totalCasesFlagged += 1;
        issuesMapped[issue.id] = {
          displayedSide: side,
          revealedStrategy: revealedSide,
        };
      }
    }

    const baselineNodes = slotStrategy.A === 'baseline' ? c.variants[ab.A] : c.variants[ab.B];
    const candidateNodes = slotStrategy.A === 'candidate' ? c.variants[ab.A] : c.variants[ab.B];

    revealedCases.push({
      caseId,
      fixture: keyEntry.fixture,
      category: keyEntry.category,
      pair: c.pair,
      sourceLang: c.sourceLang,
      targetLang: c.targetLang,
      effectiveLanguagePair: keyEntry.effectiveLanguagePair,
      browser: keyEntry.browser,
      baselineOrigin: keyEntry.baselineOrigin,
      candidateOrigin: keyEntry.candidateOrigin,
      displayedAssignment: {
        A: slotStrategy.A,
        B: slotStrategy.B,
      },
      template: c.template,
      sourceNodes: c.sourceNodes,
      sourcePlainText: keyEntry.sourcePlainText || c.sourceNodes.join(''),
      baselineNodes,
      candidateNodes,
      baselineText: baselineNodes.join(''),
      candidateText: candidateNodes.join(''),
      slotANodes: c.variants[ab.A],
      slotBNodes: c.variants[ab.B],
      skipped: Boolean(resp.skipped),
      votes: votesMapped,
      issues: issuesMapped,
      notes: typeof resp.notes === 'string' ? resp.notes : '',
    });
  }

  const finalizedByCriterion = {};
  for (const crit of CRITERIA) {
    finalizedByCriterion[crit.id] = finalizeBucket(byCriterion[crit.id]);
  }

  const finalizeGroupedMap = (outerMap) => {
    const out = Object.create(null);
    for (const [key, critMap] of outerMap.entries()) {
      const inner = Object.create(null);
      for (const crit of CRITERIA) {
        inner[crit.id] = finalizeBucket(critMap.get(crit.id) || createBucket());
      }
      out[key] = inner;
    }
    return out;
  };

  const finalizedByPair = finalizeGroupedMap(byPair);
  const finalizedByCategory = finalizeGroupedMap(byCategory);

  return {
    type: 'ti-inline-eval-report',
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    dataset: {
      datasetId: blindDataset.datasetId,
      datasetLabel: blindDataset.datasetLabel,
      datasetHash: blindDataset.datasetHash,
      evidenceStatus: answerKey.evidenceStatus || blindDataset.evidenceStatus || 'custom-imported',
      evidenceNote: answerKey.evidenceNote || blindDataset.evidenceNote || '',
      totalDatasetCases: blindDataset.cases.length,
    },
    session: {
      sessionId: session.sessionId,
      selectedPairs: session.selectedPairs,
      evaluatedCaseCount: session.order.length,
      createdAt: session.createdAt,
      completedAt: session.completedAt,
    },
    methodologyNotes: [
      'هیچ امتیاز وزنی ترکیبی محاسبه نشده است.',
      'هیچ تصمیم خودکار GO یا NO-GO صادر نمی‌شود.',
      'با توجه به اندازه کوچک نمونه، هیچ ادعای معناداری آماری مطرح نمی‌شود.',
      'موارد ردشده، بدون پاسخ، مساوی، هر دو نامناسب و غیرقابل‌ارزیابی به‌صورت جداگانه با مخرج صریح گزارش شده‌اند.',
    ],
    summaryByCriterion: finalizedByCriterion,
    breakdownByLanguagePair: finalizedByPair,
    breakdownByCategory: finalizedByCategory,
    breakdownByIssue: Array.from(byIssue.values()),
    unmatchedOrFailed: answerKey.unmatchedOrFailed || null,
    cases: revealedCases,
  };
}

function csvCell(value) {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

export function formatReportCsv(report) {
  const headers = [
    'datasetId',
    'evidenceStatus',
    'sessionId',
    'caseId',
    'fixture',
    'category',
    'pair',
    'effectivePairBaseline',
    'effectivePairCandidate',
    'strategyA',
    'strategyB',
    'skipped',
    'semantic_outcome',
    'fluency_outcome',
    'formatting_outcome',
    'overall_outcome',
    'semantic_displayed',
    'fluency_displayed',
    'formatting_displayed',
    'overall_displayed',
    'issues_candidate',
    'issues_baseline',
    'issues_both',
    'notes',
    'sourcePlainText',
    'baselineText',
    'candidateText',
  ];

  const rows = [headers.map(csvCell).join(',')];

  for (const item of report.cases) {
    const issuesCandidate = [];
    const issuesBaseline = [];
    const issuesBoth = [];
    for (const [issueId, info] of Object.entries(item.issues || {})) {
      if (info.revealedStrategy === 'candidate') issuesCandidate.push(issueId);
      else if (info.revealedStrategy === 'baseline') issuesBaseline.push(issueId);
      else if (info.revealedStrategy === 'both') issuesBoth.push(issueId);
    }

    rows.push(
      [
        report.dataset.datasetId,
        report.dataset.evidenceStatus,
        report.session.sessionId,
        item.caseId,
        item.fixture,
        item.category,
        item.pair,
        item.effectiveLanguagePair?.baseline || '',
        item.effectiveLanguagePair?.candidate || '',
        item.displayedAssignment.A,
        item.displayedAssignment.B,
        item.skipped ? 'true' : 'false',
        item.votes.semantic.revealedOutcome,
        item.votes.fluency.revealedOutcome,
        item.votes.formatting.revealedOutcome,
        item.votes.overall.revealedOutcome,
        item.votes.semantic.displayedVote,
        item.votes.fluency.displayedVote,
        item.votes.formatting.displayedVote,
        item.votes.overall.displayedVote,
        issuesCandidate.join(';'),
        issuesBaseline.join(';'),
        issuesBoth.join(';'),
        item.notes,
        item.sourcePlainText,
        item.baselineText,
        item.candidateText,
      ]
        .map(csvCell)
        .join(','),
    );
  }

  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}
