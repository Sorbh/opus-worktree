# Contributing

Thanks for your interest in improving Claude Worktree Launcher.

## Development setup

```bash
cd claude-wt-vscode
npm install
npm run compile
code --extensionDevelopmentPath="$(pwd)"
```

## Workflow

- Keep changes scoped and focused.
- Prefer readable, explicit code over cleverness.
- Update `CHANGELOG.md` for user-facing changes.

## Testing

There are no automated tests yet. Please verify:

- Session creation
- Terminal launch
- Merge and delete flows
- Dirty repo prompt

## Pull requests

- Include a short description of the change and the reasoning.
- Mention any breaking behavior.
