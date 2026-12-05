# Important project rules

## Branches

Always create a new branch before making changes. Do not edit, commit, or release directly on `main`; merge into `main` only when the user explicitly asks.

## Dates

Use `moment` for all date/time parsing, formatting, comparison, and arithmetic in the app. Do not use JavaScript's native `Date` for those jobs in new code; use `Date.now()` only when a raw epoch-millisecond number is explicitly required. Keep display strings and time-zone handling in `moment` so they stay consistent.

## Mobile testing

For UI work that does not need system access (device APIs, native plugins, filesystem, networking, replication, or sync), use the browser MCP (`browser` tool) against the web dev server (`cd web && npm run dev`) instead of the Android emulator. The browser loop is much faster for layout, styling, and component behavior; drop to the emulator only when the feature touches native or multi-device behavior.

For mobile features that involve replication, sync, or more than one device, run the behavior end to end on two Android emulators before calling it done. Unit tests and a single-device build are not enough evidence for multi-device behavior.

<!-- BACKLOG.MD GUIDELINES START -->
<!-- backlog.md-instructions-version: 1.57.4 -->
<CRITICAL_INSTRUCTION>

## Backlog.md Workflow

This project uses Backlog.md for task and project management.

**At the beginning of each conversation in this project, run `backlog instructions overview` before answering or taking action. Re-read it only if you have not read it yet in the current conversation.**

Use the overview to decide whether to search, read, create, or update Backlog tasks.

Before task lifecycle actions, read the matching detailed guide:
- `backlog instructions task-creation` before creating or splitting tasks
- `backlog instructions task-execution` before planning, changing status or assignee, adding a plan or implementation notes, or implementing task work
- `backlog instructions task-finalization` before checking acceptance criteria, writing final summaries, or moving tasks to terminal statuses

Use `backlog <command> --help` before running unfamiliar commands. Help shows options, fields, and examples.

Do not edit Backlog task, draft, document, decision, or milestone markdown files directly. Use the `backlog` CLI so metadata, relationships, and history stay consistent.

</CRITICAL_INSTRUCTION>
<!-- BACKLOG.MD GUIDELINES END -->
