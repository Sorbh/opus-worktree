# Opus Worktree

A small VS Code extension that creates a git worktree, starts a Claude Code session in it, and lets you merge or delete the session later — all from one panel.

## Why

If you regularly spin up short-lived branches for Claude-assisted work, this keeps the workflow tight:

- one place to start sessions
- one place to merge or discard
- no shell script glue

## Features

- Create worktrees and branches for `feature/*` or `bugfix/*`.
- Launch Claude CLI in a terminal rooted at the worktree.
- Merge or delete sessions from the panel.
- Keep worktrees under `.wt/` inside the repo.

## Requirements

- Git installed and available on PATH.
- Claude Code CLI installed (`claude`).

## Quick Start

1. Install locally (dev build):

```bash
cd claude-wt-vscode
npm install
npm run compile
npm run package
npm run install:local
```

2. Reload VS Code.
3. Click **Opus WT** in the Activity Bar.
4. Choose session type, enter a title, and click **Start**.

Claude will run in a right-side terminal, using the new worktree.

## Configuration

| Setting | Default | Description |
| --- | --- | --- |
| `claudeWt.worktreeBaseDir` | `.wt` | Base directory for worktrees. Supports `${repoRoot}`. |
| `claudeWt.worktreePrefix` | `wt-` | Prefix for worktree folder names. |
| `claudeWt.mainBranch` | `main` | Main branch to merge into. |
| `claudeWt.autoAddWorkspaceFolder` | `false` | Add worktree folder to the current workspace. |
| `claudeWt.claudeCommand` | `claude` | Claude CLI command to run. |
| `claudeWt.claudeArgs` | `.` | Arguments passed to Claude CLI. |

## Commands

- `Claude Worktree: Start Session`
- `Claude Worktree: Open Claude Terminal`
- `Claude Worktree: Merge Session`
- `Claude Worktree: Delete Session`

## Notes

- If the repo has uncommitted changes, the extension will ask whether to create the worktree from the last commit (HEAD).
- Worktrees are stored under `.wt/` and ignored via `.gitignore`.

## Troubleshooting

- **Session list doesn’t update**: reload the window (`Developer: Reload Window`).
- **Claude terminal opens in panel**: terminals are hard-coded to open on the right side.
- **Git errors**: make sure Git is available and the repo is not in a conflicted state.

## Contributing

See `CONTRIBUTING.md` for setup and guidelines.

## License

MIT. See `LICENSE`.
