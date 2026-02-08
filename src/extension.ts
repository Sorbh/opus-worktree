import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { execFile, type ExecFileException } from 'child_process';

type SessionType = 'feature' | 'bugfix';

type SessionStatus = 'active' | 'merged' | 'deleted';

type Session = {
  id: string;
  type: SessionType;
  name: string;
  slug: string;
  branch: string;
  worktreePath: string;
  repoRoot: string;
  createdAt: number;
  status: SessionStatus;
};

type ScriptConfig = {
  worktreeBaseDir: string;
  worktreePrefix: string;
  mainBranch: string;
  autoAddWorkspaceFolder: boolean;
  claudeCommand: string;
  claudeArgs: string;
};

const SESSIONS_KEY = 'claudeWt.sessions';

class LauncherViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'claudeWt.launcher';
  private view?: vscode.WebviewView;

  constructor(
    private readonly sessions: Map<string, Session>,
    private readonly extensionUri: vscode.Uri,
    private readonly onAction: (action: WebviewAction) => Promise<void>
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = {
      enableScripts: true
    };

    view.webview.onDidReceiveMessage(async (message: WebviewAction) => {
      await this.onAction(message);
    });

    this.render();
  }

  render(): void {
    if (!this.view) {
      return;
    }
    const sessions = Array.from(this.sessions.values()).sort((a, b) => b.createdAt - a.createdAt);
    this.view.webview.html = getWebviewHtml(this.view.webview, this.extensionUri, sessions);
  }
}

type WebviewAction =
  | { type: 'start'; sessionType: SessionType; sessionName: string }
  | { type: 'merge'; sessionId: string }
  | { type: 'delete'; sessionId: string }
  | { type: 'openTerminal'; sessionId: string };

export function activate(context: vscode.ExtensionContext): void {
  const sessions = new Map<string, Session>(
    loadSessions(context).map((session) => [session.id, session])
  );

  const provider = new LauncherViewProvider(sessions, context.extensionUri, async (action: WebviewAction) => {
    try {
      switch (action.type) {
        case 'start':
          await startSessionFromInputs(context, sessions, provider, action.sessionType, action.sessionName);
          break;
        case 'merge':
          await mergeSession(context, sessions, provider, sessions.get(action.sessionId));
          break;
        case 'delete':
          await deleteSession(context, sessions, provider, sessions.get(action.sessionId));
          break;
        case 'openTerminal':
          await openClaudeTerminal(context, sessions, provider, sessions.get(action.sessionId));
          break;
        default:
          break;
      }
    } finally {
      provider.render();
    }
  });

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(LauncherViewProvider.viewType, provider),
    vscode.commands.registerCommand('claudeWt.start', async () => {
      await startSessionFlow(context, sessions, provider);
    }),
    vscode.commands.registerCommand('claudeWt.merge', async () => {
      await mergeSession(context, sessions, provider);
    }),
    vscode.commands.registerCommand('claudeWt.delete', async () => {
      await deleteSession(context, sessions, provider);
    }),
    vscode.commands.registerCommand('claudeWt.openTerminal', async () => {
      await openClaudeTerminal(context, sessions, provider);
    })
  );

  provider.render();
}

function loadSessions(context: vscode.ExtensionContext): Session[] {
  const raw = context.workspaceState.get<Session[]>(SESSIONS_KEY, []);
  return raw.filter((session) => fs.existsSync(session.worktreePath));
}

async function persistSessions(
  context: vscode.ExtensionContext,
  sessions: Map<string, Session>,
  provider: LauncherViewProvider
): Promise<void> {
  const list = Array.from(sessions.values());
  await context.workspaceState.update(SESSIONS_KEY, list);
  provider.render();
}

async function startSessionFlow(
  context: vscode.ExtensionContext,
  sessions: Map<string, Session>,
  provider: LauncherViewProvider
): Promise<void> {
  const sessionType = await pickSessionType();
  if (!sessionType) {
    return;
  }

  const sessionName = await pickSessionName();
  if (!sessionName) {
    return;
  }

  await startSessionFromInputs(context, sessions, provider, sessionType, sessionName);
}

async function startSessionFromInputs(
  context: vscode.ExtensionContext,
  sessions: Map<string, Session>,
  provider: LauncherViewProvider,
  sessionType: SessionType,
  sessionName: string
): Promise<void> {
  const workspaceFolder = await pickWorkspaceFolder();
  if (!workspaceFolder) {
    return;
  }

  const config = getConfig(workspaceFolder);
  const repoRoot = await getRepoRoot(workspaceFolder.uri.fsPath);
  if (!repoRoot) {
    void vscode.window.showErrorMessage('Unable to determine git repo root.');
    return;
  }

  const slug = sanitize(sessionName);
  const branchPrefix = sessionType === 'feature' ? 'feature/' : 'bugfix/';
  const branch = `${branchPrefix}${slug}`;
  const worktreePath = resolveWorktreePath(config, repoRoot, sessionType, slug);

  const existingWorktree = Array.from(sessions.values()).some((s) => s.worktreePath === worktreePath);
  if (existingWorktree) {
    void vscode.window.showErrorMessage('A session already exists for this worktree path.');
    return;
  }

  const existingBranch = await gitHasBranch(repoRoot, branch);
  if (existingBranch) {
    void vscode.window.showErrorMessage(`Branch already exists: ${branch}`);
    return;
  }

  if (fs.existsSync(worktreePath)) {
    void vscode.window.showErrorMessage(`Worktree directory already exists: ${worktreePath}`);
    return;
  }

  const clean = await gitIsClean(repoRoot);
  if (!clean) {
    const proceed = await vscode.window.showWarningMessage(
      'Repo has uncommitted changes. Create worktree from last commit anyway?',
      { modal: true },
      'Create Worktree'
    );
    if (proceed !== 'Create Worktree') {
      return;
    }
  }

  try {
    await runGit(repoRoot, ['fetch', 'origin', '--prune']);
  } catch {
    // ignore fetch errors
  }

  try {
    await runGit(repoRoot, ['worktree', 'add', worktreePath, '-b', branch]);
  } catch (error) {
    void vscode.window.showErrorMessage(`Failed to create worktree: ${(error as Error).message}`);
    return;
  }

  if (config.autoAddWorkspaceFolder) {
    addWorkspaceFolder(worktreePath, `${sessionType}:${slug}`);
  }

  const session: Session = {
    id: `${sessionType}-${slug}-${Date.now()}`,
    type: sessionType,
    name: sessionName,
    slug,
    branch,
    worktreePath,
    repoRoot,
    createdAt: Date.now(),
    status: 'active'
  };

  sessions.set(session.id, session);
  await persistSessions(context, sessions, provider);
  await openClaudeTerminal(context, sessions, provider, session);
  provider.render();
}

async function mergeSession(
  context: vscode.ExtensionContext,
  sessions: Map<string, Session>,
  provider: LauncherViewProvider,
  targetSession?: Session
): Promise<void> {
  const session = await pickSessionIfMissing(sessions, targetSession, 'Merge');
  if (!session) {
    return;
  }

  const config = getConfig();
  try {
    await runGit(session.repoRoot, ['checkout', config.mainBranch]);
    await runGit(session.repoRoot, ['pull', 'origin', config.mainBranch]);
    await runGit(session.repoRoot, ['checkout', session.branch]);
    await runGit(session.repoRoot, ['rebase', config.mainBranch]);
  } catch {
    void vscode.window.showWarningMessage(
      'Rebase failed. Resolve conflicts, then run the Merge action again to continue.'
    );
    return;
  }

  try {
    await runGit(session.repoRoot, ['checkout', config.mainBranch]);
    await runGit(session.repoRoot, ['merge', '--no-ff', session.branch]);
  } catch {
    void vscode.window.showWarningMessage(
      'Merge failed. Resolve conflicts, then run the Merge action again to continue.'
    );
    return;
  }

  session.status = 'merged';
  await cleanupSession(session, true);
  sessions.delete(session.id);
  await persistSessions(context, sessions, provider);
  void vscode.window.showInformationMessage(`Merged ${session.branch} into ${config.mainBranch}.`);
}

async function deleteSession(
  context: vscode.ExtensionContext,
  sessions: Map<string, Session>,
  provider: LauncherViewProvider,
  targetSession?: Session
): Promise<void> {
  const session = await pickSessionIfMissing(sessions, targetSession, 'Delete');
  if (!session) {
    return;
  }

  const confirm = await vscode.window.showWarningMessage(
    `Delete worktree and branch ${session.branch}?`,
    { modal: true },
    'Delete'
  );
  if (confirm !== 'Delete') {
    return;
  }

  session.status = 'deleted';
  await cleanupSession(session, false);
  sessions.delete(session.id);
  await persistSessions(context, sessions, provider);
}

async function openClaudeTerminal(
  context: vscode.ExtensionContext,
  sessions: Map<string, Session>,
  provider: LauncherViewProvider,
  targetSession?: Session
): Promise<void> {
  const session = await pickSessionIfMissing(sessions, targetSession, 'Open Terminal');
  if (!session) {
    return;
  }

  const config = getConfig();
  const terminalName = `Claude WT (${session.type}:${session.slug})`;
  const terminal = vscode.window.createTerminal({
    name: terminalName,
    cwd: session.worktreePath,
    location: { viewColumn: vscode.ViewColumn.Beside }
  });

  const command = buildClaudeCommand(config.claudeCommand, config.claudeArgs);
  terminal.show();
  terminal.sendText(command, true);

  await persistSessions(context, sessions, provider);
}

async function pickSessionIfMissing(
  sessions: Map<string, Session>,
  targetSession: Session | undefined,
  actionLabel: string
): Promise<Session | undefined> {
  if (targetSession) {
    return targetSession;
  }

  const list = Array.from(sessions.values());
  if (!list.length) {
    void vscode.window.showInformationMessage('No active Claude worktree sessions.');
    return undefined;
  }

  const picked = await vscode.window.showQuickPick(
    list.map((session) => ({
      label: `${session.type}/${session.name}`,
      description: session.branch,
      detail: session.worktreePath,
      session
    })),
    { placeHolder: `${actionLabel} which session?` }
  );

  return picked?.session;
}

function getConfig(folder?: vscode.WorkspaceFolder): ScriptConfig {
  const config = vscode.workspace.getConfiguration('claudeWt', folder?.uri);
  return {
    worktreeBaseDir: config.get<string>('worktreeBaseDir', '..'),
    worktreePrefix: config.get<string>('worktreePrefix', 'wt-'),
    mainBranch: config.get<string>('mainBranch', 'main'),
    autoAddWorkspaceFolder: config.get<boolean>('autoAddWorkspaceFolder', false),
    claudeCommand: config.get<string>('claudeCommand', 'claude'),
    claudeArgs: config.get<string>('claudeArgs', '.')
  };
}

async function pickWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    void vscode.window.showErrorMessage('Open a workspace folder before starting a Claude worktree session.');
    return undefined;
  }

  if (folders.length === 1) {
    return folders[0];
  }

  return vscode.window.showWorkspaceFolderPick({
    placeHolder: 'Select the workspace folder for the Claude worktree session'
  });
}

async function pickSessionType(): Promise<SessionType | undefined> {
  const picks: vscode.QuickPickItem[] = [
    { label: 'feature', description: 'feature/<name>' },
    { label: 'bugfix', description: 'bugfix/<name>' }
  ];

  const picked = await vscode.window.showQuickPick(picks, {
    placeHolder: 'Choose the session type'
  });

  if (!picked) {
    return undefined;
  }

  return picked.label as SessionType;
}

async function pickSessionName(): Promise<string | undefined> {
  return vscode.window.showInputBox({
    prompt: 'Enter a session name (recommended: kebab-case)',
    validateInput: (value) => {
      if (!value.trim()) {
        return 'Session name is required.';
      }
      return null;
    }
  });
}

async function getRepoRoot(cwd: string): Promise<string | undefined> {
  try {
    const result = await runGit(cwd, ['rev-parse', '--show-toplevel']);
    return result.trim();
  } catch {
    return undefined;
  }
}

function resolveWorktreePath(config: ScriptConfig, repoRoot: string, type: string, slug: string): string {
  const baseDir = config.worktreeBaseDir.replace('${repoRoot}', repoRoot);
  const root = path.isAbsolute(baseDir) ? baseDir : path.resolve(repoRoot, baseDir);
  const dirName = `${config.worktreePrefix}${type}-${slug}`;
  return path.join(root, dirName);
}

function addWorkspaceFolder(folderPath: string, name: string): void {
  const existing = vscode.workspace.workspaceFolders ?? [];
  const uri = vscode.Uri.file(folderPath);
  const alreadyAdded = existing.some((folder) => folder.uri.fsPath === folderPath);
  if (alreadyAdded) {
    return;
  }

  vscode.workspace.updateWorkspaceFolders(existing.length, null, {
    uri,
    name
  });
}

function sanitize(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]/g, '-');
}

function buildClaudeCommand(command: string, args: string): string {
  const trimmed = args.trim();
  if (!trimmed) {
    return shellQuote(command);
  }

  return `${shellQuote(command)} ${trimmed}`;
}

function shellQuote(value: string): string {
  if (value === '') {
    return "''";
  }

  if (!/[^A-Za-z0-9_./:-]/.test(value)) {
    return value;
  }

  return `'${value.replace(/'/g, "'\\''")}'`;
}

async function gitIsClean(repoRoot: string): Promise<boolean> {
  const status = await runGit(repoRoot, ['status', '--porcelain']);
  return status.trim().length === 0;
}

async function gitHasBranch(repoRoot: string, branch: string): Promise<boolean> {
  try {
    await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

async function cleanupSession(session: Session, deleteBranch: boolean): Promise<void> {
  try {
    await runGit(session.repoRoot, ['worktree', 'remove', session.worktreePath, '--force']);
  } catch {
    // ignore cleanup errors
  }

  if (deleteBranch) {
    try {
      await runGit(session.repoRoot, ['branch', '-D', session.branch]);
    } catch {
      // ignore branch delete errors
    }
  }

  if (fs.existsSync(session.worktreePath)) {
    try {
      fs.rmSync(session.worktreePath, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

function runGit(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, encoding: 'utf8' }, (error: ExecFileException | null, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr || error.message));
        return;
      }
      resolve(stdout);
    });
  });
}


function getWebviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri, sessions: Session[]): string {
  const codiconUri = webview.asWebviewUri(
    vscode.Uri.joinPath(extensionUri, 'node_modules', '@vscode', 'codicons', 'dist', 'codicon.css')
  );
  const nonce = String(Date.now());
  const rows = sessions
    .map(
      (session) => `
        <div class="session">
          <div class="session-info">
            <div class="session-title">${escapeHtml(session.type)}/${escapeHtml(session.name)}</div>
            <div class="session-meta">${escapeHtml(session.branch)}</div>
            <div class="session-meta">${escapeHtml(path.basename(session.worktreePath))}</div>
          </div>
          <div class="session-actions">
            <button data-action="openTerminal" data-id="${session.id}" class="icon-btn" title="Open terminal" aria-label="Open terminal">
              <span class="codicon codicon-terminal"></span>
            </button>
            <button data-action="merge" data-id="${session.id}" class="icon-btn" title="Merge" aria-label="Merge">
              <span class="codicon codicon-git-merge"></span>
            </button>
            <button data-action="delete" data-id="${session.id}" class="icon-btn danger" title="Delete" aria-label="Delete">
              <span class="codicon codicon-trash"></span>
            </button>
          </div>
        </div>
      `
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src 'unsafe-inline' ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Claude WT</title>
  <link rel="stylesheet" href="${codiconUri}">
  <style>
    :root {
      --card-bg: var(--vscode-editorWidget-background);
      --card-border: var(--vscode-editorWidget-border);
      --muted: color-mix(in srgb, var(--vscode-foreground) 65%, transparent);
    }
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-foreground);
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    h3 {
      margin: 0 0 8px 0;
      font-size: 13px;
      letter-spacing: 0.02em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      padding: 12px;
      border-radius: 10px;
      box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--vscode-foreground) 6%, transparent);
    }
    .form-grid {
      display: grid;
      grid-template-columns: 1fr;
      gap: 10px;
    }
    label {
      display: block;
      margin-bottom: 6px;
      font-weight: 600;
      font-size: 12px;
      color: var(--muted);
    }
    select, input {
      width: 100%;
      padding: 8px 10px;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border);
      border-radius: 8px;
    }
    select {
      appearance: menulist;
    }
    .row {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .row .grow { flex: 1; }
    button {
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--vscode-button-border, transparent);
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      font-weight: 600;
    }
    .icon-btn {
      width: 36px;
      height: 36px;
      padding: 0;
      border-radius: 10px;
      background: var(--vscode-button-secondaryBackground, rgba(255, 255, 255, 0.08));
      color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
    }
    .icon-btn .codicon {
      font-size: 16px;
    }
    .icon-btn.danger {
      background: color-mix(in srgb, #c74b4b 70%, transparent);
      color: #fff;
      border: none;
    }
    .session {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 10px;
      padding: 12px;
      border: 1px solid var(--vscode-editorGroup-border);
      border-radius: 10px;
      background: color-mix(in srgb, var(--card-bg) 85%, transparent);
    }
    .session-title { font-weight: 700; }
    .session-meta { font-size: 12px; color: var(--muted); }
    .session-actions { display: flex; gap: 6px; align-items: center; }
    .empty { opacity: 0.7; font-size: 12px; }
  </style>
</head>
<body>
  <div>
    <h3>New Session</h3>
    <div class="card">
      <div class="form-grid">
        <div>
          <label for="sessionType">Session type</label>
          <select id="sessionType">
            <option value="feature">Feature</option>
            <option value="bugfix">Bugfix</option>
          </select>
        </div>
        <div>
          <label for="sessionName">Title</label>
          <div class="row">
            <input id="sessionName" class="grow" type="text" placeholder="e.g. inventory-sync" />
            <button id="startBtn">Start</button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div>
    <h3>Active Sessions</h3>
    ${rows || '<div class="empty">No active sessions yet.</div>'}
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();

    document.getElementById('startBtn').addEventListener('click', () => {
      const type = document.getElementById('sessionType').value;
      const name = document.getElementById('sessionName').value.trim();
      if (!name) {
        return;
      }
      vscode.postMessage({ type: 'start', sessionType: type, sessionName: name });
      document.getElementById('sessionName').value = '';
    });

    document.querySelectorAll('button[data-action]').forEach((button) => {
      button.addEventListener('click', () => {
        vscode.postMessage({
          type: button.dataset.action,
          sessionId: button.dataset.id
        });
      });
    });
  </script>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function deactivate(): void {}
