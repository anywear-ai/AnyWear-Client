// The #554 clean-room chat dependency, layering and removal boundary.
//
// The chat surface is the pinned official assistant-ui external-store runtime
// over ordinary REST + fetch SSE. The AG-UI encoder, its packages/patched
// dependency, the run/event/interrupt/thread-node machinery and the old
// selection/revision protocol are removed, not flagged. These source assertions
// guard the claims the runtime tests and `pnpm build` cannot see on their own.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const sourceRoot = join(root, 'src');
const TEST_FILE = /\.test\.(?:ts|tsx)$/;

function walkSources(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkSources(full));
    else if (/\.(?:ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files.sort();
}

const sourceFiles = walkSources(sourceRoot);
const liveSourceFiles = sourceFiles.filter((file) => {
  const normalized = file.replaceAll('\\', '/');
  return !TEST_FILE.test(file)
    && !normalized.includes('/components/assistant-ui/')
    && !normalized.includes('/components/ui/');
});

function read(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`cannot read ${path}: ${error.message}`);
  }
}

function relative(file) {
  return file.slice(root.length).replaceAll('\\', '/');
}

/** Every module specifier in one source, classified by import kind. */
export function moduleReferences(source, fileName = 'source.ts', matches = () => true) {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const references = [];
  const add = (kind, node, specifier) => {
    if (matches(specifier)) {
      references.push({ kind, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, specifier });
    }
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const kind = node.importClause === undefined
        ? 'import-side-effect'
        : node.importClause.isTypeOnly ? 'import-type' : 'import';
      add(kind, node, node.moduleSpecifier.text);
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && ts.isStringLiteral(node.moduleSpecifier)) {
      add(node.isTypeOnly ? 'export-type' : 'export', node, node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node)) {
      const [argument] = node.arguments;
      if (argument !== undefined && ts.isStringLiteral(argument)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) add('dynamic-import', node, argument.text);
        else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') add('require', node, argument.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return references;
}

/** The source without comments, for symbol searches that must ignore prose. */
function codeText(file) {
  return read(file)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function packageJson() {
  return JSON.parse(read(join(root, 'package.json')));
}

const RETIRED_MODULES = [
  'src/lib/chat/agent-adapter.ts',
  'src/lib/chat/tree-history.ts',
  'src/lib/chat/tree.ts',
  'src/lib/chat/interrupts.ts',
  'src/lib/chat/durable-stop.ts',
  'src/lib/chat/history.ts',
  'src/lib/chat/chat-pointer-host.ts',
  'src/store/chatStore.ts',
  'src/lib/chat/actions-api.ts',
  'src/lib/chat/actions-api.test.ts',
  'src/components/stylist/ServiceActionCard.tsx',
  'src/components/stylist/ServiceActionCard.test.tsx',
  'src/components/stylist/service-action-context.ts',
  'src/components/stylist/delegated-approval-context.ts',
  'src/components/stylist/stylist-run-activity-context.ts',
];

test('[c1] the pinned official external-store runtime is the chat stack; AG-UI packages and the patch are gone', () => {
  const pkg = packageJson();
  assert.equal(pkg.dependencies['@assistant-ui/react'], '0.15.40');
  assert.equal(pkg.dependencies['@assistant-ui/react-ag-ui'], undefined);
  assert.equal(pkg.dependencies['@ag-ui/client'], undefined);
  assert.equal(pkg.dependencies['@ag-ui/core'], undefined);
  const lock = read(join(root, 'pnpm-lock.yaml'));
  assert.match(lock, /@assistant-ui\/core@0\.3\.40/);
  assert.doesNotMatch(lock, /@assistant-ui\/react-ag-ui@/);
  assert.doesNotMatch(lock, /@ag-ui\/client@/);
  assert.doesNotMatch(lock, /@ag-ui\/core@/);
  assert.equal(existsSync(join(root, 'patches/@assistant-ui__react-ag-ui@0.1.15.patch')), false);
  assert.doesNotMatch(read(join(root, 'pnpm-workspace.yaml')), /react-ag-ui|patchedDependencies/);

  // Check this worktree's own install (nested worktrees can resolve a parent
  // checkout's node_modules, which would hide a removed dependency).
  assert.equal(existsSync(join(root, 'node_modules/@ag-ui/client')), false);
  assert.equal(existsSync(join(root, 'node_modules/@assistant-ui/react-ag-ui')), false);
  const installedReact = JSON.parse(read(join(root, 'node_modules/@assistant-ui/react/package.json')));
  assert.equal(installedReact.version, '0.15.40');

  // The old `ai`/assistant-cloud boundary still holds.
  for (const name of ['ai', 'assistant-cloud']) {
    assert.equal(pkg.dependencies[name], undefined, `${name} is not a dependency`);
  }
  for (const file of liveSourceFiles) {
    const refs = moduleReferences(read(file), file, (specifier) => (
      specifier === 'ai' || specifier.startsWith('@ai-sdk/') || specifier === 'assistant-cloud'
      || specifier === '@ag-ui/client' || specifier === '@ag-ui/core' || specifier === '@assistant-ui/react-ag-ui'
    ));
    assert.deepEqual(refs, [], `${relative(file)} must not import a retired/forbidden chat package`);
  }
});

test('[c2] the pinned external-store seam is used with toBranchable repository, setMessages and every callback', () => {
  const hook = join(sourceRoot, 'pages/stylist/useStylistConversation.ts');
  assert.ok(existsSync(hook), 'the external-store conversation hook exists');
  const text = read(hook);
  for (const required of [
    'useExternalStoreRuntime(adapter)',
    'ExportedMessageRepository.fromBranchableArray(',
    'messageRepository,',
    'setMessages,',
    'onNew: handleNew',
    'onEdit: handleEdit',
    'onReload: handleReload',
    'onCancel: handleCancel',
    'unstable_onBranchChange',
    'headId: state.selectedHeadId ?? state.defaultHeadId',
    'isRunning,',
  ]) {
    assert.ok(text.includes(required), `the conversation hook must contain \`${required}\``);
  }
  const refs = moduleReferences(text, hook, (specifier) => specifier === '@assistant-ui/react');
  assert.ok(refs.some((ref) => ref.kind === 'import'), 'useStylistConversation imports the public @assistant-ui/react entry');

  // The pinned public hook, not an invented class or experimental repository seam.
  for (const file of liveSourceFiles) {
    const code = codeText(file);
    for (const banned of [
      'unstable_messageRepositoryInstance',
      'onRespondToToolApproval',
      'canResume',
      'useAgUiRuntime',
      'AnyWearChatAgent',
      'ReplyRefreshOrchestrator',
      'transcript_revision',
      'expectedRevision',
      'unstable_getPendingInterrupts',
      'unstable_respondToToolApproval',
      'unstable_submitInterruptResponses',
      'respondToToolApproval',
      'ChildGateApproval',
      'StylistRunTruth',
      'StylistChildError',
      'SUBAGENT_ERROR',
      'approval_id',
      'expires_at',
      'open-summaries',
      '/chat/actions/',
      'ServiceActionsClient',
      'ServiceActionCard',
      'openSummariesRevision',
      'after_seq',
      'native_thread_tree',
      'agui.interrupts',
      'agui-activity',
    ]) {
      assert.ok(!code.includes(banned), `${relative(file)} must not use retired runtime symbol \`${banned}\``);
    }
  }
});

test('[c3] the retired AG-UI adapter, replay, interrupt, pointer and store modules are removed with no live import', () => {
  for (const path of RETIRED_MODULES) {
    assert.equal(existsSync(join(root, path)), false, `${path} is removed`);
  }
  for (const file of liveSourceFiles) {
    const code = codeText(file);
    for (const banned of [
      'agent-adapter',
      'tree-history',
      'durable-stop',
      'chat-pointer-host',
      'store/chatStore',
      'actions-api',
      'service-action-context',
      'ServiceActionCard',
      'delegated-approval-context',
      'stylist-run-activity-context',
    ]) {
      assert.ok(!code.includes(banned), `${relative(file)} must not reference retired module \`${banned}\``);
    }
  }
  const hook = read(join(sourceRoot, 'pages/stylist/useStylistConversation.ts'));
  assert.ok(!hook.includes('/chat/runs/'), 'the new hook reads no run-scoped route');
  assert.ok(!hook.includes('/chat/approvals'), 'the new hook reads no approval-park route');
  assert.ok(!hook.includes('/tree'), 'the new hook reads no thread-node tree');
});

test('[c4] durable v8 REST/SSE routes, Agent cards and the capability gates exist; legacy protocol fields do not', () => {
  const api = read(join(sourceRoot, 'lib/chat/chat-session-api.ts'));
  assert.ok(!api.includes('reply_id'), 'the v8 MessageView/ReplyView/AdmissionReceipt types and parsers carry no reply_id');
  assert.ok(!api.includes('approval_id'), 'the v8 chat session API carries no Service approval id');
  assert.ok(api.includes('parseMessageView(data)'), 'the SSE snapshot/update/done frames are parsed as bare MessageView');
  for (const route of [
    '/messages?',
    '/messages/${encodeURIComponent(sourceMessageId)}/edit',
    '/messages/${encodeURIComponent(sourceMessageId)}/reload',
    '/action-state',
    '/chat/replies/${encodeURIComponent(replyId)}/stream',
    '/chat/replies/${encodeURIComponent(replyId)}/stop',
    '/wardrobe/adds/',
    '/vto/generations/${encodeURIComponent(generationId)}/cancel',
  ]) {
    const file = route.startsWith('/vto/') || route.startsWith('/wardrobe/')
      ? read(join(sourceRoot, 'lib/chat/action-effects-api.ts'))
      : api;
    assert.ok(file.includes(route), `the chat client must implement \`${route}\``);
  }
  assert.equal(existsSync(join(sourceRoot, 'lib/chat/actions-api.ts')), false, 'the Service action API client is removed');
  const effects = read(join(sourceRoot, 'lib/chat/action-effects-api.ts'));
  for (const route of [
    '/vto/generations',
    '/wardrobe/upload',
    '/vto/generations/${encodeURIComponent(generationId)}',
    '/vto/generations/${encodeURIComponent(generationId)}/cancel',
    '/wardrobe/adds/${encodeURIComponent(addId)}',
    '/wardrobe/adds/${encodeURIComponent(addId)}/cancel',
  ]) {
    assert.ok(effects.includes(route), `action-effects-api must call the existing Service route \`${route}\``);
  }
  assert.ok(!effects.includes('/chat/actions'), 'Allow/Deny/cancel never call a Service action API');
  const card = read(join(sourceRoot, 'components/stylist/AgentActionCard.tsx'));
  assert.ok(card.includes('data-slot="stylist-service-action"'), 'the Agent card keeps the stable E2E slot');
  assert.ok(card.includes('data-action-id={action.action_id}'), 'the Agent card exposes the Agent action_id seam');
  assert.ok(card.includes('Allow') && card.includes('Deny'), 'Allow/Deny are accessible controls on the card');
  const key = read(join(sourceRoot, 'lib/chat/action-confirmation.ts'));
  assert.ok(key.includes("ACTION_CONFIRMATION_PREFIX = 'chat-action:v1:'"));
  assert.ok(key.includes("'SHA-256'"));
  assert.ok(key.includes('TextEncoder'));
  assert.ok(!/randomUUID|Math\.random|expires|expiry/.test(codeText(join(sourceRoot, 'lib/chat/action-confirmation.ts'))), 'the stable key is not random or an expiry token');
  const capabilities = read(join(sourceRoot, 'lib/chat/capabilities.ts'));
  assert.ok(capabilities.includes('durable_messages'));
  assert.ok(capabilities.includes('try_on_selection'));
  assert.ok(capabilities.includes("'durable-messages-v2'"));
  assert.ok(capabilities.includes('MINIMUM_CHAT_CLIENT_VERSION = 27'));
  assert.ok(!capabilities.includes('durable-messages-v1'));
  const imageService = read(join(sourceRoot, 'lib/chat/image-service.ts'));
  assert.ok(imageService.includes('body.image_input'));
  assert.ok(imageService.includes('body.image_output'));
  assert.ok(!imageService.includes('native_thread_tree'));
  assert.ok(!imageService.includes('parseNativeThreadTreeCapability'));
  assert.equal(JSON.parse(read(join(root, 'client-version.json'))).client_version, 27);

  for (const file of liveSourceFiles) {
    const code = codeText(file);
    for (const banned of [
      '/chat/approvals',
      '/chat/runs/',
      'thread_nodes',
      'transcript_revision',
      'expectedRevision',
      'onRespondToToolApproval',
      'canResume',
      '/chat/actions/',
      'open-summaries',
      'approval_id',
      'expires_at',
      'after_seq',
      'native_thread_tree',
      'chat.events',
      'chat.runs',
      'chat.approvals',
      'agui.interrupts',
      'agui-activity',
      '/threads/${',
    ]) {
      if (banned === '/threads/${') {
        assert.ok(!code.includes(`${banned}')}/tree`), `${relative(file)} must not read the removed tree route`);
      } else {
        assert.ok(!code.includes(banned), `${relative(file)} must not contain retired protocol text \`${banned}\``);
      }
    }
  }
});

test('[c5] the boundary predicates are not vacuous', () => {
  const found = moduleReferences(
    "import { x } from '@ag-ui/client';\nimport type { T } from '@assistant-ui/react';\n",
    'sample.ts',
    (specifier) => specifier.startsWith('@'),
  );
  assert.deepEqual(found.map((ref) => ref.specifier), ['@ag-ui/client', '@assistant-ui/react']);
  assert.ok(codeText(join(sourceRoot, 'lib/chat/failure.ts')).includes('ChatFailure'));
  assert.ok(!existsSync(join(root, 'src/lib/chat/agent-adapter.ts')));
});
