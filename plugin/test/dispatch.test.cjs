const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  findActionTaskComment,
  parseArgs,
  resolveAutomationDecision,
  resolvePipelineJobUrl,
  resolveReviewEnabled,
  resolveRuntimeResumeDecision,
  runPrMerged,
  runAuto,
  runPipelineFailed,
  runReview,
  runReviewComment,
  runComment,
  runResume,
} = require('../skills/issue-flow/scripts/dispatch.cjs');
const agentrix = require('../skills/issue-flow/scripts/runtimes/agentrix.cjs');
const pipelineFailed = require('../skills/issue-flow/scripts/pipeline-failed.cjs');
const { providers } = require('../skills/issue-flow/scripts/providers.cjs');
const { buildGitlabBridgePayload } = require('../skills/issue-flow/scripts/events.cjs');
const { buildVisualArtifactPublishedComment } = require('../skills/issue-flow/scripts/submit.cjs');

function withEnv(values, callback) {
  const previous = {};
  for (const [key, value] of Object.entries(values)) {
    previous[key] = process.env[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  return Promise.resolve()
    .then(callback)
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    });
}

test('dispatch parser accepts runtime and Agentrix path options', () => {
  assert.deepEqual(parseArgs([
    'auto',
    '--event',
    '/tmp/event.json',
    '--runtime',
    'agentrix',
    '--prompts-dir',
    '.issue-flow/prompts',
    '--templates-dir',
    '.issue-flow/templates',
    '--plan-root-dir',
    '.issue-flow/issues',
    '--pr-number',
    '12',
    '--review-enabled',
    'true',
    '--agent',
    'plan-agent',
    '--model',
    'model-x',
    '--reasoning-effort',
    'high',
  ]), {
    command: 'auto',
    options: {
      _: [],
      event: '/tmp/event.json',
      runtime: 'agentrix',
      promptsDir: '.issue-flow/prompts',
      templatesDir: '.issue-flow/templates',
      planRootDir: '.issue-flow/issues',
      prNumber: '12',
      reviewEnabled: 'true',
      agent: 'plan-agent',
      model: 'model-x',
      reasoningEffort: 'high',
    },
  });
});

test('dispatch rejects workflow and plugin directory overrides', () => {
  assert.throws(
    () => parseArgs(['auto', '--workflow-dir', '.github/workflows/custom']),
    /Unknown option: --workflow-dir/
  );
  assert.throws(
    () => parseArgs(['auto', '--plugin-dir', '.agentrix/plugins/custom']),
    /Unknown option: --plugin-dir/
  );
});

test('dispatch automation treats old flow::review as unsupported issue flow', () => {
  assert.deepEqual(
    resolveAutomationDecision(
      {
        state: 'open',
        labels: ['status::active', 'flow::review', 'automation::build'],
      },
      agentrix,
      { autoDefault: 'build' }
    ),
    {
      shouldRun: false,
      reason: 'unsupported_flow',
      flowLabel: 'flow::review',
      automationLabel: 'automation::build',
    }
  );
});

test('dispatch resume treats old flow::review as unsupported issue flow', () => {
  assert.deepEqual(
    resolveRuntimeResumeDecision(
      {
        state: 'open',
        labels: ['status::active', 'flow::review'],
      },
      agentrix
    ),
    {
      shouldRun: false,
      reason: 'unsupported_flow',
      flowLabel: 'flow::review',
    }
  );
});

test('dispatch review uses its own enable flag', async () => {
  assert.equal(resolveReviewEnabled({ reviewEnabled: 'true' }), true);
  assert.equal(resolveReviewEnabled({ reviewEnabled: '1' }), true);
  assert.equal(resolveReviewEnabled({ reviewEnabled: 'false' }), false);

  await withEnv({
    ISSUE_FLOW_AUTO_DEFAULT: 'build',
    ISSUE_FLOW_REVIEW_ENABLED: undefined,
  }, async () => {
    assert.deepEqual(await runReview({ dryRun: true }), {
      action: 'skipped',
      reason: 'review_disabled',
    });
  });
});

test('dispatch review queues runtime review when enabled', async () => {
  const result = await runReview(
    {
      dryRun: true,
      reviewEnabled: '1',
    },
    {
      payload: {
        pull_request: {
          number: 9,
          state: 'open',
          draft: false,
          merged: false,
          title: 'Build #42: Add widget support',
          body: '<!-- issue-flow:source-issue=42 -->',
          html_url: 'https://github.com/example/platform/pull/9',
          base: { ref: 'main' },
          head: { ref: '42-add-widget-support/build', sha: 'abc123' },
          labels: [{ name: 'mr-by::build' }],
          user: { login: 'alice' },
        },
        repository: { full_name: 'example/platform' },
      },
    }
  );

  assert.equal(result.action, 'review');
  assert.equal(result.result.status, 'dry-run');
});

test('dispatch review passes current pull request head as checkout data', async () => {
  const originalRun = agentrix.run;
  let capturedData;
  agentrix.run = (_action, _issue, _options, data) => {
    capturedData = data;
    return { runId: 'review-task', status: 'dry-run' };
  };

  try {
    const result = await runReview(
      {
        dryRun: true,
        reviewEnabled: '1',
      },
      {
        payload: {
          pull_request: {
            number: 9,
            state: 'open',
            draft: false,
            merged: false,
            title: 'Build #42: Add widget support',
            body: '<!-- issue-flow:source-issue=42 -->',
            html_url: 'https://github.com/example/platform/pull/9',
            base: { ref: 'main' },
            head: { ref: '42-add-widget-support/build', sha: 'abc123' },
            labels: [{ name: 'mr-by::build' }],
            user: { login: 'alice' },
          },
          repository: { full_name: 'example/platform' },
        },
      }
    );

    assert.equal(result.action, 'review');
    assert.equal(capturedData.checkoutRef, '42-add-widget-support/build');
    assert.equal(capturedData.checkoutSha, 'abc123');
  } finally {
    agentrix.run = originalRun;
  }
});

test('dispatch review skips a PR with review::off and resumes after removal', async () => {
  const payload = {
    pull_request: {
      number: 9,
      state: 'open',
      draft: false,
      merged: false,
      title: 'Build #42: Add widget support',
      body: '<!-- issue-flow:source-issue=42 -->',
      html_url: 'https://github.com/example/platform/pull/9',
      base: { ref: 'main' },
      head: { ref: '42-add-widget-support/build', sha: 'abc123' },
      labels: [{ name: 'mr-by::build' }, { name: 'review::off' }],
      user: { login: 'alice' },
    },
    repository: { full_name: 'example/platform' },
  };

  const paused = await runReview({ dryRun: true, reviewEnabled: '1' }, { payload });
  assert.equal(paused.action, 'skipped');
  assert.equal(paused.reason, 'pull_request_review_disabled');

  payload.pull_request.labels = [{ name: 'mr-by::build' }];
  const resumed = await runReview({ dryRun: true, reviewEnabled: '1' }, { payload });
  assert.equal(resumed.action, 'review');
  assert.equal(resumed.result.status, 'dry-run');
});

function githubReviewCommentPayload(overrides = {}) {
  const payload = {
    action: overrides.action || 'created',
    comment: {
      id: overrides.commentId || 101,
      body: overrides.commentBody || 'Please handle this edge case.',
      html_url: `https://github.com/example/platform/pull/9#discussion_r${overrides.commentId || 101}`,
      in_reply_to_id: overrides.inReplyToId,
      path: 'src/app.js',
      line: 42,
      side: 'RIGHT',
      user: { login: overrides.author || 'reviewer', type: overrides.userType || 'User' },
    },
    pull_request: {
      number: 9,
      state: overrides.state || 'open',
      draft: Boolean(overrides.draft),
      merged: Boolean(overrides.merged),
      title: 'Build #42: Add widget support',
      body: overrides.body === undefined
        ? '<!-- issue-flow:source-issue=42 -->\n<!-- issue-flow:source source_task_id=task-123 source_runtime=agentrix -->\nBody'
        : overrides.body,
      html_url: 'https://github.com/example/platform/pull/9',
      base: { ref: 'main' },
      head: { ref: '42-add-widget-support/build', sha: 'abc123' },
      labels: overrides.labels || [{ name: 'mr-by::build' }],
      user: { login: 'alice' },
    },
    repository: { full_name: 'example/platform' },
  };
  if (overrides.reviewId !== undefined) {
    payload.comment.pull_request_review_id = overrides.reviewId;
  }
  if (overrides.issueComment) {
    payload.issue = {
      number: payload.pull_request.number,
      state: payload.pull_request.state,
      title: payload.pull_request.title,
      body: payload.pull_request.body,
      html_url: payload.pull_request.html_url,
      labels: payload.pull_request.labels,
      user: payload.pull_request.user,
      pull_request: { url: 'https://api.github.com/repos/example/platform/pulls/9' },
    };
    delete payload.pull_request;
  }
  return payload;
}

function githubIssueCommentPayload(overrides = {}) {
  return {
    action: overrides.action || 'created',
    comment: {
      id: overrides.commentId || 501,
      body: overrides.commentBody || '@agentrix here is the missing product constraint',
      html_url: 'https://github.com/example/platform/issues/42#issuecomment-501',
      user: { login: overrides.author || 'reviewer', type: overrides.userType || 'User' },
    },
    issue: {
      number: 42,
      state: overrides.state || 'open',
      title: 'Need clarification',
      body: 'Context',
      html_url: 'https://github.com/example/platform/issues/42',
      labels: overrides.labels || [{ name: 'status::active' }, { name: 'flow::clarify' }],
      user: { login: 'alice' },
    },
    repository: { full_name: 'example/platform' },
  };
}

test('dispatch comment without instruction does not auto-run clarify flow', async () => {
  const result = await runComment(
    { dryRun: true, reviewEnabled: 'true' },
    { payload: githubIssueCommentPayload({ commentBody: '@agentrix' }) }
  );

  assert.equal(result.action, 'skipped');
  assert.equal(result.reason, 'unsupported_flow');
  assert.equal(result.flowLabel, 'flow::clarify');
});

test('dispatch comment resumes the only resumable issue task while clarifying', async () => {
  const originalList = providers.github.listIssueComments;
  providers.github.listIssueComments = async () => [
    {
      id: 300,
      html_url: 'https://github.com/example/platform/issues/42#issuecomment-300',
      body: agentrix.buildTaskComment('triage', { status: 'dry-run', runId: 'task-triage' }),
    },
  ];

  try {
    const result = await runComment(
      { dryRun: true },
      { payload: githubIssueCommentPayload() }
    );

    assert.equal(result.action, 'task_resume');
    assert.equal(result.taskId, 'task-triage');
    assert.equal(result.taskAction, 'triage');
    assert.equal(result.issueNumber, 42);
    assert.equal(result.result.status, 'dry-run');
  } finally {
    providers.github.listIssueComments = originalList;
  }
});

test('dispatch comment falls back to general when clarify has multiple resumable issue tasks', async () => {
  const originalList = providers.github.listIssueComments;
  providers.github.listIssueComments = async () => [
    {
      id: 300,
      body: agentrix.buildTaskComment('triage', { status: 'dry-run', runId: 'task-triage' }),
    },
    {
      id: 301,
      body: agentrix.buildTaskComment('build', { status: 'dry-run', runId: 'task-build' }),
    },
  ];

  try {
    const result = await runComment(
      { dryRun: true },
      { payload: githubIssueCommentPayload() }
    );

    assert.equal(result.action, 'general');
    assert.equal(result.result.status, 'dry-run');
  } finally {
    providers.github.listIssueComments = originalList;
  }
});

test('dispatch review-comment resumes the PR body task id on created event', async () => {
  const result = await runReviewComment(
    { dryRun: true, reviewEnabled: 'true' },
    { payload: githubReviewCommentPayload({ userType: 'Bot', author: 'agentrix-bot' }) }
  );

  assert.equal(result.action, 'task_resume');
  assert.equal(result.taskId, 'task-123');
  assert.equal(result.pullRequest, 9);
  assert.equal(result.sourceIssue, 42);
  assert.equal(result.reviewComment, '101');
  assert.equal(result.result.status, 'dry-run');
});

test('dispatch review-comment resumes GitHub PR ordinary issue comments', async () => {
  const result = await runReviewComment(
    { dryRun: true, reviewEnabled: 'true' },
    { payload: githubReviewCommentPayload({ issueComment: true }) }
  );

  assert.equal(result.action, 'task_resume');
  assert.equal(result.taskId, 'task-123');
  assert.equal(result.pullRequest, 9);
  assert.equal(result.sourceIssue, 42);
  assert.equal(result.reviewComment, '101');
});

test('dispatch review-comment ignores reviewer switches', async () => {
  const globallyDisabled = await runReviewComment(
    { dryRun: true, reviewEnabled: 'false' },
    { payload: githubReviewCommentPayload() }
  );
  assert.equal(globallyDisabled.action, 'task_resume');
  assert.equal(globallyDisabled.taskId, 'task-123');

  const pullRequestDisabled = await runReviewComment(
    { dryRun: true, reviewEnabled: 'true' },
    { payload: githubReviewCommentPayload({ labels: [{ name: 'mr-by::build' }, { name: 'review::off' }] }) }
  );
  assert.equal(pullRequestDisabled.action, 'task_resume');
  assert.equal(pullRequestDisabled.taskId, 'task-123');
  assert.equal(pullRequestDisabled.reviewComment, '101');
});

test('dispatch review-comment resumes builder when automatic review is paused', async () => {
  const originalReaction = providers.github.addReviewCommentReaction;
  const originalResume = agentrix.resumeTask;
  let reactions = 0;
  let resumes = 0;
  providers.github.addReviewCommentReaction = async () => {
    reactions += 1;
  };
  agentrix.resumeTask = async () => {
    resumes += 1;
  };

  try {
    const result = await runReviewComment(
      { dryRun: true, reviewEnabled: 'true' },
      { payload: githubReviewCommentPayload({ labels: [{ name: 'review::off' }] }) }
    );

    assert.equal(result.action, 'task_resume');
    assert.equal(result.taskId, 'task-123');
    assert.equal(reactions, 1);
    assert.equal(resumes, 1);
  } finally {
    providers.github.addReviewCommentReaction = originalReaction;
    agentrix.resumeTask = originalResume;
  }
});

test('dispatch Plan PR comment uses the standard PR review reply instruction', async () => {
  const originalReviewInstruction = agentrix.buildReviewCommentResumeInstruction;
  let reviewInstructionInput;
  agentrix.buildReviewCommentResumeInstruction = (pullRequest, comment, data) => {
    reviewInstructionInput = { pullRequest, comment, data };
    return 'standard review reply instruction';
  };

  try {
    const result = await runReviewComment(
      { dryRun: true, reviewEnabled: 'true' },
      {
        payload: githubReviewCommentPayload({
          issueComment: true,
          commentBody: '## Visual Plan Review\n\n请修改。',
          body: [
            '<!-- issue-flow:source-issue=42 -->',
            '<!-- issue-flow:source source_task_id=task-plan-42 source_agent=codex source_runtime=agentrix -->',
            '<!-- issue-flow:plan-artifact artifact=plan format=json issue=42 branch=42-login/plan commit=abc123 path=.issue-flow/issues/42-login/plan/data/plan.json.isv -->',
          ].join('\n'),
          labels: [{ name: 'mr-by::plan' }],
        }),
      }
    );

    assert.equal(result.action, 'task_resume');
    assert.equal(result.taskId, 'task-plan-42');
    assert.equal(reviewInstructionInput.data.sourceIssueNumber, 42);
    assert.equal(reviewInstructionInput.comment.body, '## Visual Plan Review\n\n请修改。');
    assert.match(reviewInstructionInput.pullRequest.body, /format=json/);
  } finally {
    agentrix.buildReviewCommentResumeInstruction = originalReviewInstruction;
  }
});

test('dispatch review-comment skips issue-flow sourced comments', async () => {
  const result = await runReviewComment(
    { dryRun: true, reviewEnabled: 'true' },
    {
      payload: githubReviewCommentPayload({
        commentBody: '<!-- issue-flow:source source_task_id=task-123 source_agent=codex source_runtime=agentrix -->\nAgent output.',
      }),
    }
  );

  assert.equal(result.action, 'skipped');
  assert.equal(result.reason, 'source_provenance');
  assert.equal(result.sourceTaskId, 'task-123');
  assert.equal(result.sourceAgent, 'codex');
});

test('dispatch review-comment skips all Plan publication notifications', async () => {
  const publications = [
    { artifact: 'decision', format: 'json' },
    { artifact: 'plan', format: 'json' },
    { artifact: 'plan', format: 'markdown' },
  ];

  for (const publication of publications) {
    const result = await runReviewComment(
      { dryRun: true, reviewEnabled: 'true' },
      {
        payload: githubReviewCommentPayload({
          issueComment: true,
          commentBody: buildVisualArtifactPublishedComment({
            ...publication,
            commit: 'abc123',
            sourceTaskId: 'task-plan-42',
            url: 'https://flow.example/repos/gitlab-main/43326/plan/42',
          }),
        }),
      }
    );

    assert.equal(result.action, 'skipped');
    assert.equal(result.reason, 'source_provenance');
    assert.equal(result.sourceTaskId, 'task-plan-42');
    assert.equal(result.sourceAgent, 'issue-flow');
  }
});

test('dispatch review-comment skips unsupported edited events', async () => {
  const result = await runReviewComment(
    { dryRun: true, reviewEnabled: 'true' },
    { payload: githubReviewCommentPayload({ action: 'edited' }) }
  );

  assert.equal(result.action, 'skipped');
  assert.equal(result.reason, 'unsupported_event_action');
});

test('dispatch review-comment skips review comment replies', async () => {
  const result = await runReviewComment(
    { dryRun: true, reviewEnabled: 'true' },
    { payload: githubReviewCommentPayload({ inReplyToId: 100 }) }
  );

  assert.equal(result.action, 'skipped');
  assert.equal(result.reason, 'review_comment_reply');
});

test('dispatch review-comment skips missing PR task marker and closed PRs', async () => {
  const missingTask = await runReviewComment(
    { dryRun: true, reviewEnabled: 'true' },
    { payload: githubReviewCommentPayload({ body: '<!-- issue-flow:source-issue=42 -->\nBody' }) }
  );
  assert.equal(missingTask.action, 'skipped');
  assert.equal(missingTask.reason, 'missing_agentrix_task');

  const closed = await runReviewComment(
    { dryRun: true, reviewEnabled: 'true' },
    { payload: githubReviewCommentPayload({ state: 'closed' }) }
  );
  assert.equal(closed.action, 'skipped');
  assert.equal(closed.reason, 'pull_request_not_open');
});

test('dispatch review-comment acknowledges without posting another task message', async () => {
  const originalCreate = providers.github.createPullRequestComment;
  const originalUpdate = providers.github.updatePullRequestComment;
  const originalReaction = providers.github.addReviewCommentReaction;
  const reactions = [];
  const comments = [];
  providers.github.createPullRequestComment = async (pr, body) => {
    comments.push({ pr: pr.number, body });
    return { id: 104, body };
  };
  providers.github.updatePullRequestComment = async () => {
    throw new Error('review-comment resume should not update a PR task comment');
  };
  providers.github.addReviewCommentReaction = async (pr, comment, content) => {
    reactions.push({ pr: pr.number, comment: comment.id, content });
  };

  try {
    const result = await runReviewComment(
      { dryRun: true, reviewEnabled: 'true' },
      { payload: githubReviewCommentPayload({ commentId: 103, reviewId: 901 }) }
    );

    assert.equal(result.action, 'task_resume');
    assert.equal(result.reviewComment, '103');
    assert.deepEqual(reactions, [{ pr: 9, comment: '103', content: 'eyes' }]);
    assert.deepEqual(comments, []);
  } finally {
    providers.github.createPullRequestComment = originalCreate;
    providers.github.updatePullRequestComment = originalUpdate;
    providers.github.addReviewCommentReaction = originalReaction;
  }
});

test('dispatch review task lock is scoped to the PR and records the reviewed head SHA', () => {
  const comments = [
    {
      body: agentrix.buildTaskComment('review', { status: 'starting' }, {
        pullRequest: { headSha: 'old-sha' },
      }),
    },
  ];

  assert.equal(
    findActionTaskComment(comments, 'review', agentrix, { pullRequest: { headSha: 'new-sha' } }),
    comments[0]
  );
  assert.equal(
    agentrix.extractReviewHeadShaFromTaskComment(comments[0]),
    'old-sha'
  );
});

test('dispatch review resumes the existing reviewer task for a new PR head', async () => {
  const originalList = providers.github.listPullRequestComments;
  const originalCreate = providers.github.createPullRequestComment;
  const originalUpdate = providers.github.updatePullRequestComment;
  const updates = [];
  const existing = {
    id: 300,
    body: agentrix.buildTaskComment('review', { status: 'dry-run', runId: 'task-review' }, {
      pullRequest: { headSha: 'old-sha' },
    }),
    html_url: 'https://github.com/example/platform/pull/9#issuecomment-300',
  };
  providers.github.listPullRequestComments = async () => [existing];
  providers.github.createPullRequestComment = async () => {
    throw new Error('review resume should not create a new task comment');
  };
  providers.github.updatePullRequestComment = async (_pr, commentId, body) => {
    updates.push({ commentId, body });
  };

  try {
    const result = await runReview(
      {
        dryRun: true,
        reviewEnabled: '1',
      },
      {
        payload: {
          pull_request: {
            number: 9,
            state: 'open',
            draft: false,
            merged: false,
            title: 'Build #42: Add widget support',
            body: '<!-- issue-flow:source-issue=42 -->',
            html_url: 'https://github.com/example/platform/pull/9',
            base: { ref: 'main' },
            head: { ref: '42-add-widget-support/build', sha: 'new-sha' },
            labels: [{ name: 'mr-by::build' }],
            user: { login: 'alice' },
          },
          repository: { full_name: 'example/platform' },
        },
      }
    );

    assert.equal(result.action, 'review');
    assert.equal(result.resumed, true);
    assert.equal(result.result.taskId, 'task-review');
    assert.equal(updates.length, 1);
    assert.equal(updates[0].commentId, 300);
    assert.match(updates[0].body, /Review task: `task-review`/);
    assert.match(updates[0].body, /Head: `new-sha`/);
  } finally {
    providers.github.listPullRequestComments = originalList;
    providers.github.createPullRequestComment = originalCreate;
    providers.github.updatePullRequestComment = originalUpdate;
  }
});

test('dispatch resolves the current pipeline job URL from CI environment', () => {
  assert.equal(resolvePipelineJobUrl({}), '');
  assert.equal(
    resolvePipelineJobUrl({
      GITHUB_SERVER_URL: 'https://github.example/',
      GITHUB_REPOSITORY: 'example/platform',
      GITHUB_RUN_ID: '123',
      GITHUB_RUN_ATTEMPT: '1',
    }),
    'https://github.example/example/platform/actions/runs/123'
  );
  assert.equal(
    resolvePipelineJobUrl({ GITHUB_REPOSITORY: 'example/platform', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2' }),
    'https://github.com/example/platform/actions/runs/123/attempts/2'
  );
  assert.equal(
    resolvePipelineJobUrl({ CI_JOB_URL: 'https://gitlab.example/group/project/-/jobs/77' }),
    'https://gitlab.example/group/project/-/jobs/77'
  );
  assert.equal(
    resolvePipelineJobUrl({ ISSUE_FLOW_JOB_URL: 'https://ci.example/job/1', CI_JOB_URL: 'https://gitlab.example/-/jobs/77' }),
    'https://ci.example/job/1'
  );
});

test('dispatch task comments link the triggering pipeline job', async () => {
  const originalList = providers.github.listPullRequestComments;
  const originalUpdate = providers.github.updatePullRequestComment;
  const updates = [];
  providers.github.listPullRequestComments = async () => [{
    id: 300,
    body: agentrix.buildTaskComment('review', { status: 'dry-run', runId: 'task-review' }, {
      pullRequest: { headSha: 'old-sha' },
    }),
  }];
  providers.github.updatePullRequestComment = async (_pr, commentId, body) => {
    updates.push({ commentId, body });
  };

  try {
    await withEnv({
      ISSUE_FLOW_JOB_URL: undefined,
      CI_JOB_URL: undefined,
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REPOSITORY: 'example/platform',
      GITHUB_RUN_ID: '4242',
      GITHUB_RUN_ATTEMPT: '1',
    }, () => runReview(
      {
        dryRun: true,
        reviewEnabled: '1',
      },
      {
        payload: {
          pull_request: {
            number: 9,
            state: 'open',
            draft: false,
            merged: false,
            title: 'Build #42: Add widget support',
            body: '<!-- issue-flow:source-issue=42 -->',
            html_url: 'https://github.com/example/platform/pull/9',
            base: { ref: 'main' },
            head: { ref: '42-add-widget-support/build', sha: 'new-sha' },
            labels: [{ name: 'mr-by::build' }],
            user: { login: 'alice' },
          },
          repository: { full_name: 'example/platform' },
        },
      }
    ));

    assert.equal(updates.length, 1);
    assert.match(updates[0].body, /^- Job: https:\/\/github\.com\/example\/platform\/actions\/runs\/4242$/m);
  } finally {
    providers.github.listPullRequestComments = originalList;
    providers.github.updatePullRequestComment = originalUpdate;
  }
});

test('dispatch review skips the existing reviewer task for the same PR head', async () => {
  const originalList = providers.github.listPullRequestComments;
  providers.github.listPullRequestComments = async () => [
    {
      id: 300,
      body: agentrix.buildTaskComment('review', { status: 'dry-run', runId: 'task-review' }, {
        pullRequest: { headSha: 'same-sha' },
      }),
      html_url: 'https://github.com/example/platform/pull/9#issuecomment-300',
    },
  ];

  try {
    const result = await runReview(
      {
        dryRun: true,
        reviewEnabled: '1',
      },
      {
        payload: {
          pull_request: {
            number: 9,
            state: 'open',
            draft: false,
            merged: false,
            title: 'Build #42: Add widget support',
            body: '<!-- issue-flow:source-issue=42 -->',
            html_url: 'https://github.com/example/platform/pull/9',
            base: { ref: 'main' },
            head: { ref: '42-add-widget-support/build', sha: 'same-sha' },
            labels: [{ name: 'mr-by::build' }],
            user: { login: 'alice' },
          },
          repository: { full_name: 'example/platform' },
        },
      }
    );

    assert.equal(result.action, 'review');
    assert.equal(result.skipped, true);
    assert.equal(result.reason, 'duplicate_task');
    assert.equal(result.existingCommentId, 300);
  } finally {
    providers.github.listPullRequestComments = originalList;
  }
});

test('dispatch auto skips non-routing labeled events', async () => {
  const result = await runAuto(
    {
      dryRun: true,
    },
    {
      payload: {
        action: 'labeled',
        label: { name: 'priority::p2' },
        issue: {
          number: 42,
          state: 'open',
          labels: [{ name: 'status::active' }, { name: 'flow::build' }, { name: 'automation::build' }],
        },
        repository: { full_name: 'example/platform' },
      },
    }
  );

  assert.deepEqual(result, {
    action: 'skipped',
    reason: 'label_not_routing',
  });
});

test('dispatch auto skips legacy Plan events', async () => {
  const result = await runAuto(
    { dryRun: true, autoDefault: 'build' },
    {
      payload: {
        action: 'labeled',
        label: { name: 'flow::plan' },
        issue: {
          number: 42,
          state: 'open',
          labels: [
            { name: 'status::active' },
            { name: 'flow::plan' },
            { name: 'automation::plan' },
            { name: 'size::M' },
          ],
        },
        repository: { full_name: 'example/platform' },
      },
    },
  );

  assert.equal(result.action, 'skipped');
  assert.equal(result.reason, 'unsupported_flow');
});

test('dispatch intakes an unpaused GitLab issue and starts triage only once on repeated events', async (t) => {
  let labels = [];
  const comments = [];
  t.mock.method(providers.gitlab, 'hasToken', () => true);
  t.mock.method(providers.gitlab, 'fetchCurrentIssue', async (issue) => ({ ...issue, labels }));
  const applyLabels = t.mock.method(providers.gitlab, 'applyLabels', async (_issue, added) => {
    labels = [...labels, ...added];
  });
  t.mock.method(providers.gitlab, 'listIssueComments', async () => comments);
  t.mock.method(providers.gitlab, 'createIssueComment', async (_issue, body) => {
    const comment = { id: 1, body };
    comments.push(comment);
    return comment;
  });
  t.mock.method(providers.gitlab, 'updateIssueComment', async (_issue, _id, body) => { comments[0].body = body; });
  t.mock.method(providers.gitlab, 'addIssueReaction', async () => {});
  const start = t.mock.method(agentrix, 'run', () => ({ status: 'queued', runId: 'task-triage' }));
  const payload = buildGitlabBridgePayload({
    GITLAB_BRIDGE_EVENT_NAME: 'issues',
    GITLAB_BRIDGE_EVENT_ACTION: 'unlabeled',
    GITLAB_BRIDGE_LABEL_NAME: 'automation::off',
    GITLAB_BRIDGE_ISSUE_NUMBER: '42',
    CI_PROJECT_PATH: 'example/platform',
  });

  const options = { provider: 'gitlab', autoDefault: 'build', config: '/nonexistent-issue-flow-test-config.json' };
  assert.equal((await runAuto(options, { payload })).action, 'triage');
  assert.equal((await runAuto(options, { payload })).reason, 'duplicate_task');
  assert.deepEqual(labels, ['status::active', 'flow::triage']);
  assert.equal(applyLabels.mock.callCount(), 1);
  assert.equal(start.mock.callCount(), 1);
});

test('dispatch auto blocks conflicting size labels before runtime starts', async () => {
  const result = await runAuto(
    {
      dryRun: true,
      autoDefault: 'build',
    },
    {
      payload: {
        action: 'labeled',
        label: { name: 'flow::build' },
        issue: {
          number: 42,
          state: 'open',
          labels: [
            { name: 'status::active' },
            { name: 'flow::build' },
            { name: 'automation::build' },
            { name: 'size::S' },
            { name: 'size::M' },
          ],
        },
        repository: { full_name: 'example/platform' },
      },
    }
  );

  assert.equal(result.action, 'skipped');
  assert.equal(result.code, 'multiple_size_labels');
  assert.equal(result.reason, 'This issue has more than one size:: label; choose one size label before continuing.');
  assert.deepEqual(result.labels, ['size::S', 'size::M']);
});

test('dispatch resume blocks conflicting size labels before runtime starts', async () => {
  const result = await runResume(
    {
      dryRun: true,
    },
    {
      payload: {
        issue: {
          number: 42,
          state: 'open',
          labels: [
            { name: 'status::active' },
            { name: 'flow::build' },
            { name: 'size::S' },
            { name: 'size::M' },
          ],
        },
        repository: { full_name: 'example/platform' },
      },
    }
  );

  assert.equal(result.action, 'skipped');
  assert.equal(result.code, 'multiple_size_labels');
  assert.deepEqual(result.labels, ['size::S', 'size::M']);
});

test('dispatch review manual path fetches PR/MR and skips draft state', async () => {
  const original = providers.github.fetchCurrentPullRequest;
  let fetched = false;
  providers.github.fetchCurrentPullRequest = async (pr) => {
    fetched = true;
    return {
      ...pr,
      state: 'open',
      draft: true,
      merged: false,
      title: 'Draft: work in progress',
      labels: [],
    };
  };

  try {
    const result = await runReview({
      provider: 'github',
      repo: 'example/platform',
      prNumber: '5',
      dryRun: true,
      reviewEnabled: 'true',
    });

    assert.equal(fetched, true);
    assert.equal(result.action, 'skipped');
    assert.equal(result.reason, 'draft_pull_request');
  } finally {
    providers.github.fetchCurrentPullRequest = original;
  }
});

test('dispatch pr-merged auto-resumes plan merges into build action', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-flow-dispatch-merged-test-'));
  const eventPath = path.join(root, 'event.json');
  fs.writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: {
        merged: true,
        labels: [{ name: 'mr-by::plan' }],
        body: '<!-- issue-flow:source-issue=42 -->\nSource issue: #42',
        title: 'Plan #42: Add widget support',
        head: { ref: '42-add-widget-support/plan' },
      },
      repository: { full_name: 'example/platform' },
    })
  );

  try {
    const result = await runPrMerged({
      event: eventPath,
      dryRun: true,
      autoDefault: 'build',
    });

    assert.equal(result.transition.action, 'applied');
    assert.equal(result.transition.flow, 'flow::build');
    assert.equal(result.autoResume.action, 'build');
    assert.equal(result.autoResume.result.status, 'dry-run');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dispatch Decision merge resumes the original Plan task', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-flow-dispatch-decision-merged-test-'));
  const eventPath = path.join(root, 'event.json');
  fs.writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: {
        number: 9,
        html_url: 'https://github.com/example/platform/pull/9',
        merged: true,
        labels: [{ name: 'mr-by::plan' }],
        body: [
          '<!-- issue-flow:source-issue=42 -->',
          '<!-- issue-flow:agentrix:task=task-plan-42 -->',
          '<!-- issue-flow:plan-artifact artifact=decision format=json issue=42 branch=42-add-widget-support/plan commit=abc123 path=.issue-flow/issues/42-add-widget-support/decision/data/decision.json.isv -->',
        ].join('\n'),
        title: 'Decision #42: Add widget support',
        head: { ref: '42-add-widget-support/plan' },
      },
      repository: { full_name: 'example/platform' },
    })
  );

  try {
    const result = await runPrMerged({
      event: eventPath,
      dryRun: true,
      autoDefault: 'build',
    });

    assert.equal(result.transition.kind, 'decision');
    assert.equal(result.transition.flow, 'flow::clarify');
    assert.equal(result.transition.taskId, 'task-plan-42');
    assert.equal(result.autoResume.action, 'task_resume');
    assert.equal(result.autoResume.result.status, 'dry-run');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dispatch pipeline-failed directly auto-resumes created failure issue', async () => {
  const original = pipelineFailed.runFailureIntake;
  pipelineFailed.runFailureIntake = async () => ({
    action: 'created',
    issueNumber: 563,
    issueUrl: 'https://github.com/example/platform/issues/563',
    labels: [
      'type::ops',
      'status::active',
      'flow::build',
      'automation::build',
      'priority::p2',
      'size::M',
      'failure::ci',
      'ci-fp::1234abcd',
    ],
    fingerprint: { label: 'ci-fp::1234abcd' },
  });

  try {
    const result = await runPipelineFailed({
      provider: 'github',
      repo: 'example/platform',
      dryRun: true,
      autoDefault: 'off',
    });

    assert.equal(result.failureIntake.action, 'created');
    assert.equal(result.autoResume.action, 'build');
    assert.equal(result.autoResume.result.status, 'dry-run');
  } finally {
    pipelineFailed.runFailureIntake = original;
  }
});

test('dispatch pipeline-failed does not auto-resume skipped intake', async () => {
  const original = pipelineFailed.runFailureIntake;
  pipelineFailed.runFailureIntake = async () => ({
    action: 'skipped',
    reason: 'github_workflow_run_not_failed',
  });

  try {
    const result = await runPipelineFailed({
      provider: 'github',
      repo: 'example/platform',
      dryRun: true,
      autoDefault: 'build',
    });

    assert.deepEqual(result, {
      action: 'skipped',
      reason: 'github_workflow_run_not_failed',
    });
  } finally {
    pipelineFailed.runFailureIntake = original;
  }
});

test('dispatch pr-merged accepts current GitLab bridge MR labels and body', async () => {
  await withEnv({
    GITLAB_BRIDGE_EVENT_NAME: 'pull_request',
    GITLAB_BRIDGE_EVENT_ACTION: 'closed',
    GITLAB_BRIDGE_PULL_REQUEST_MERGED: 'true',
    GITLAB_BRIDGE_PR_NUMBER: '7',
    GITLAB_BRIDGE_HEAD_REF: '42-add-widget-support/plan',
    GITLAB_BRIDGE_BASE_REF: 'main',
    GITLAB_BRIDGE_PR_TITLE: 'Plan #42: Add widget support',
    GITLAB_BRIDGE_PR_BODY: '<!-- issue-flow:source-issue=42 -->\nSource issue: #42',
    GITLAB_BRIDGE_PR_URL: 'https://gitlab.example/example/platform/-/merge_requests/7',
    GITLAB_BRIDGE_LABELS_JSON: '["mr-by::plan"]',
    CI_PROJECT_ID: '99',
    CI_PROJECT_PATH: 'example/platform',
    GITHUB_EVENT_PATH: undefined,
    GITLAB_EVENT_PATH: undefined,
  }, async () => {
    const result = await runPrMerged({
      provider: 'gitlab',
      dryRun: true,
      autoDefault: 'build',
    });

    assert.equal(result.transition.provider, 'gitlab');
    assert.equal(result.transition.action, 'applied');
    assert.equal(result.transition.issueNumber, 42);
    assert.equal(result.transition.flow, 'flow::build');
    assert.equal(result.autoResume.action, 'build');
    assert.equal(result.autoResume.result.status, 'dry-run');
  });
});
