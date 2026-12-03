# Tasks for Vice

Your AI agent's plan as a live checklist. Give an agent a job with several steps: it lists the
steps, marks each one in progress and done as it works (done steps are struck through), and you
follow along next to its tab — or change the list while it works.

## What it does

- **Agent tools** (served by the Agent Tools module, so Claude Code, Codex, Gemini / Antigravity
  and other MCP agents get them):
  - `tasks_plan` — the steps of the job, in order. One list per Vice tab; a new plan replaces it.
  - `tasks_update` — a step (by number, id or text) is `doing`, `done`, `skipped` or `blocked`
    (with a note); reword a step or attach a note.
  - `tasks_add` — more steps, at the end or after / before a step.
  - `tasks_read` — the current list, plus what the user changed.
- **Live checklist** next to the agent's tab: every step, the current one spinning, finished ones
  struck through, done/total in the header. It closes itself a little after the last step.
- **Tasks tab**: every list (in progress, left unfinished, finished), with progress, the agent,
  the project folder and a link back to the agent's tab. Check or uncheck steps, edit them
  (double-click), add steps, drag to reorder, skip, block, add a note, delete, copy as Markdown.
- **Your changes reach the agent**: every check, edit, new or removed step is handed to the agent
  in the reply to its next `tasks_*` call ("Changed by the user since your last look"), once.

Lists are stored in the module's data folder (`tasks.json`); nothing leaves your computer.

## Requirements

- Vice with module support; the checklist card needs a Vice that knows `checklist` activity cards
  (older versions show the steps as a plain card).
- The **Agent Tools** module (gives agents the tools). Agent Tools 0.3.2+ adds the project folder
  and keeps its own call card out of the way.

## Development

```
npm install
npm run build:ui   # bundles ui-src into ui/dist (committed: Vice installs modules without building)
npm test
```

Load it unpacked with `VICE_MODULES_DEV_LOAD=<this folder>` or from Modules → Install from folder.

## License

Copyright © HeavyWorks Games. All rights reserved.
