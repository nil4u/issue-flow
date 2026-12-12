const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { providers } = require('../skills/issue-flow/scripts/providers.cjs');

const {
  applyIssueMilestone,
  collectClearKeys,
  collectDesiredLabels,
  computeLabelChanges,
  main: applyIssue,
  shouldSkipIssueBodyUpdate,
  validateFlowSizeGate,
} = require('../skills/issue-flow/scripts/apply.cjs');
const {
  MANAGED_LABELS,
  labelDefinitionFor,
  labelsForScope,
  resolveIssueSizeLabel,
} = require('../skills/issue-flow/scripts/labels.cjs');

test('triage can apply an explicit milestone without running-task guards', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-flow-apply-milestone-'));
  const config = path.join(dir, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ milestone: { enabled: true } }), 'utf8');
  const applied = [];
  const provider = {
    getMilestoneByTitle: async (_repo, title) => ({ id: 7, title, state: 'open' }),
    branchExists: async () => true,
    setIssueMilestone: async (_target, milestone) => applied.push(milestone),
  };
  try {
    assert.deepEqual(
      await applyIssueMilestone({ number: 42 }, provider, {}, { config, milestone: 'release/0721' }),
      { changed: true, milestone: 'release/0721' },
    );
    assert.deepEqual(
      await applyIssueMilestone({ number: 42 }, provider, {}, { config, milestone: 'none' }),
      { changed: true, milestone: null },
    );
    assert.deepEqual(applied, [
      { id: 7, title: 'release/0721', state: 'open' },
      null,
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('issue apply requires an explicit milestone only when entering build with candidates', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-flow-apply-milestone-guard-'));
  const config = path.join(dir, 'config.json');
  fs.writeFileSync(config, JSON.stringify({ milestone: { enabled: true } }), 'utf8');
  const provider = {
    listMilestones: async () => [
      { id: 7, title: 'release/0721', state: 'open' },
      { id: 8, title: 'integration/search', state: 'open' },
    ],
    branchExists: async () => true,
  };
  try {
    assert.deepEqual(
      await applyIssueMilestone(
        { number: 42 },
        provider,
        {},
        { config },
        { milestone: { title: 'release/current' } },
        { flow: 'flow::build' },
      ),
      { changed: false },
    );
    assert.deepEqual(
      await applyIssueMilestone(
        { number: 42 },
        provider,
        {},
        { config },
        {},
        { flow: 'flow::clarify' },
      ),
      { changed: false },
    );
    await assert.rejects(
      applyIssueMilestone({ number: 42 }, provider, {}, { config }, {}, { flow: 'flow::build' }),
      /Ask the user to choose one of: release\/0721, integration\/search, none/,
    );
    provider.listMilestones = async () => [];
    assert.deepEqual(
      await applyIssueMilestone(
        { number: 42 },
        provider,
        {},
        { config },
        {},
        { flow: 'flow::build' },
      ),
      { changed: false },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('catalog covers issue and PR/MR managed labels with stable metadata', () => {
  assert.deepEqual(
    labelsForScope('issue').map((label) => label.name),
    [
      'type::feature',
      'type::bug',
      'type::debt',
      'type::ops',
      'type::docs',
      'type::optimization',
      'status::active',
      'status::done',
      'status::drop',
      'status::suspend',
      'flow::triage',
      'flow::build',
      'flow::clarify',
      'flow::approve',
      'feature:visual-plan:on',
      'automation::off',
      'automation::build',
      'optimization::analyzing',
      'optimization::analyzed',
      'priority::p0',
      'priority::p1',
      'priority::p2',
      'priority::p3',
      'size::XS',
      'size::S',
      'size::M',
      'size::L',
      'size::XL',
    ]
  );
  assert.deepEqual(labelsForScope('merge_request').map((label) => label.name), [
    'mr-by::plan',
    'mr-by::build',
    'review::off',
  ]);

  for (const label of MANAGED_LABELS) {
    assert.match(label.color, /^[A-F0-9]{6}$/);
    assert.equal(typeof label.description, 'string');
    assert.notEqual(label.description.trim(), '');
  }
});

test('catalog exposes lookup by label name', () => {
  assert.equal(labelDefinitionFor('mr-by::plan').color, '0052CC');
  assert.deepEqual(labelDefinitionFor('review::off'), {
    name: 'review::off',
    color: '6A737D',
    description: 'Automatic review is disabled for this PR or MR',
    scope: 'merge_request',
    group: 'review',
    prefix: 'review::',
  });
  assert.equal(labelDefinitionFor('missing'), undefined);
});

test('apply script accepts explicit automation opt-out', () => {
  assert.throws(
    () => collectDesiredLabels({ automation: 'automation::plan' }),
    /automation must be one of: automation::off, automation::build/
  );
  assert.deepEqual(collectDesiredLabels({ automation: 'automation::off' }), { automation: 'automation::off' });
});

test('apply script replaces the source issue optimization state', () => {
  assert.deepEqual(collectDesiredLabels({ optimizationState: 'optimization::analyzed' }), { optimizationState: 'optimization::analyzed' });
  assert.deepEqual(
    computeLabelChanges(
      ['status::done', 'optimization::analyzing'],
      { optimizationState: 'optimization::analyzed' },
    ),
    { labelsToAdd: ['optimization::analyzed'], labelsToRemove: ['optimization::analyzing'] },
  );
});

test('apply script accepts the visual plan feature switch without touching review status', () => {
  assert.deepEqual(collectDesiredLabels({ visualPlanFeature: 'feature:visual-plan:on' }), { visualPlanFeature: 'feature:visual-plan:on' });
  assert.deepEqual(
    computeLabelChanges(
      [],
      { visualPlanFeature: 'feature:visual-plan:on' }
    ),
    { labelsToAdd: ['feature:visual-plan:on'], labelsToRemove: [] }
  );
  assert.deepEqual(collectClearKeys({ clearVisualPlanFeature: true }), ['visualPlanFeature']);
  assert.deepEqual(
    computeLabelChanges(['feature:visual-plan:on'], {}, ['visualPlanFeature']),
    { labelsToAdd: [], labelsToRemove: ['feature:visual-plan:on'] }
  );
});

test('apply script accepts and validates size labels', () => {
  assert.deepEqual(collectDesiredLabels({ size: 'size::M' }), { size: 'size::M' });
  assert.throws(
    () => collectDesiredLabels({ size: 'size::XXL' }),
    /size must be one of: size::XS, size::S, size::M, size::L, size::XL/
  );
});

test('apply script rejects review as an issue flow label', () => {
  assert.throws(
    () => collectDesiredLabels({ flow: 'flow::review' }),
    /flow must be one of: flow::triage, flow::build, flow::clarify, flow::approve/
  );
});

test('managed label changes remove only selected conflicting prefixes', () => {
  assert.deepEqual(
    computeLabelChanges(
      ['type::bug', 'status::active', 'priority::p3', 'automation::build', 'unmanaged'],
      { type: 'type::feature', priority: 'priority::p2', automation: 'automation::off' }
    ),
    {
      labelsToAdd: ['type::feature', 'priority::p2', 'automation::off'],
      labelsToRemove: ['type::bug', 'priority::p3', 'automation::build'],
    }
  );
});

test('managed label changes preserve automation label when no automation update is requested', () => {
  assert.deepEqual(
    computeLabelChanges(
      ['type::bug', 'status::active', 'flow::triage', 'automation::build'],
      { type: 'type::feature', flow: 'flow::build' }
    ),
    {
      labelsToAdd: ['type::feature', 'flow::build'],
      labelsToRemove: ['type::bug', 'flow::triage'],
    }
  );
});

test('managed label changes replace only the selected size prefix', () => {
  assert.deepEqual(
    computeLabelChanges(['size::S', 'type::feature', 'priority::p2'], { size: 'size::M' }),
    {
      labelsToAdd: ['size::M'],
      labelsToRemove: ['size::S'],
    }
  );
});

test('clarify flow never updates issue body', () => {
  assert.equal(shouldSkipIssueBodyUpdate({ flow: 'flow::clarify' }), true);
  assert.equal(shouldSkipIssueBodyUpdate({ flow: 'flow::build' }), false);
});

test('issue apply publishes the Build labels only after saving the confirmed issue body', async (t) => {
  const updates = [];
  const provider = providers.github;
  t.mock.method(provider, 'getIssueForApply', async () => ({ labels: ['flow::triage', 'size::S'] }));
  const writeBody = t.mock.method(provider, 'updateIssueBody', async (_target, body) => {
    updates.push(body);
  });
  const writeLabels = t.mock.method(provider, 'applyLabels', async (_target, added) => {
    updates.push(...added);
  });
  const args = [
    '--provider', 'github', '--repo', 'example/project', '--issue', '42',
    '--flow', 'flow::build', '--normalized-body', 'Confirmed requirements',
    '--config', '/nonexistent-issue-flow-test-config.json',
  ];

  writeBody.mock.mockImplementationOnce(async () => { throw new Error('Body write failed'); });
  await assert.rejects(applyIssue(args), /Body write failed/);
  assert.equal(writeLabels.mock.callCount(), 0);

  await applyIssue(args);
  assert.deepEqual(updates, ['Confirmed requirements', 'flow::build']);
});

test('build flow requires exactly one size label in final apply labels', () => {
  assert.throws(
    () => validateFlowSizeGate([], { flow: 'flow::build' }, [], { issueNumber: 123 }),
    /needs exactly one size:: label/
  );
  assert.throws(
    () => validateFlowSizeGate(['size::S', 'size::M'], { flow: 'flow::build' }, [], { issueNumber: 123 }),
    /more than one size:: label: size::S, size::M/
  );
  assert.deepEqual(
    validateFlowSizeGate(['size::S'], { flow: 'flow::build' }, [], { issueNumber: 123 }),
    { ok: true, label: 'size::S', weight: 1 }
  );
  assert.deepEqual(
    validateFlowSizeGate(['size::S', 'size::M'], { flow: 'flow::build', size: 'size::L' }, [], { issueNumber: 123 }),
    { ok: true, label: 'size::L', weight: 3 }
  );
  assert.equal(validateFlowSizeGate([], { flow: 'flow::triage' }, [], { issueNumber: 123 }), undefined);
});

test('single invalid size label is not accepted as a valid issue size', () => {
  assert.deepEqual(resolveIssueSizeLabel(['size::XXL']), {
    ok: false,
    code: 'invalid_size_label',
    reason: 'This issue has a size:: label that is not managed by issue-flow; choose one managed size label before continuing.',
    labels: ['size::XXL'],
  });
  assert.throws(
    () => validateFlowSizeGate(['size::XXL'], { flow: 'flow::build' }, [], { issueNumber: 123 }),
    /invalid size:: label: size::XXL/
  );
});
