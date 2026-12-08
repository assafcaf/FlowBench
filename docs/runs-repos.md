# Add a repo from the Run dialog

assaf, 2026-11-30: add a repo right in the Run dialog's list, an existing folder or a brand-new
one, without restarting the app with `FLOWBENCH_READ_DIRS`.

## What the person sees

Under the repository list, two quiet actions:

- **Add a folder…** opens the computer's own folder picker. The picked folder joins the list and is
  selected. A folder that is not a git repository shows "Not a git repository yet" with one button,
  **Make it a git repository** (git init on main; what is there becomes the first commit). Nothing
  runs git before that press.
- **New repository…** opens a small form in place: a name, and where it goes ("Change…" opens the
  folder picker). The default place is beside the newest repo in the list. Create makes a new
  folder, git on main, a `README.md` and a first commit, and selects it. It never writes into a
  folder that exists.
- A repo added here shows **Remove from list** when selected. The folder stays as it is. Repos from
  `FLOWBENCH_READ_DIRS` stay until the app is started without them.

Patterns: GitHub Desktop's "Add local repository" (pick a folder; offers to create a repository when
the folder is not one) and "Create a new repository" (name, local path with Choose…, README); VS
Code's Open Folder (the OS picker, not a path typed in a web form).

## Why the computer's picker (design-2 §1.4)

Where a run may write is where an agent may change files, so the browser must not be able to widen
it on its own: a CSRF or DNS-rebinding slip would become code execution. The server opens the OS
picker (Windows folder dialog, macOS `choose folder`, zenity or kdialog on Linux) and only the person
at the computer answers it. The browser may only name a parent that is beside a repo already in the
list, or a folder picked in that picker during this session, and only to create a new empty folder
in it. Drives and the home folder itself are refused as repos. POSTs keep the runs rule: JSON only,
never cross-site.

Added repos live in `.flowbench/config.json` as `runs.repos`. They are not the Assistant's read
access (`assistant.readDirs`, PR #32): adding a repo for runs does not let the Assistant read it.

## Repo settings and preflight

The Spec to built tickets v4 run on mini-repo failed at Preflight after compile, check, dress and
commit had passed: `.flowbench/config.env` is written once, at the first dress, so settings a newer
version added (game_command, test_file_command, …) were never in it, and preflight checks every one.
The dress commit had already landed.

- A re-dress now appends the keys the harness has and the file lacks, with their notes and
  defaults. Lines already there are never changed (`addMissingKeys`, dress action `merge`).
- The plan reads config.env as it will be after the dress. Settings still empty are listed under
  **Repo settings** in the dialog; Run writes them into config.env and commits them with the dress
  (or alone, as "Set FlowBench settings: …"), before preflight.

### Only the chosen workflow's settings (2026-11-30, assaf)

A harness holds every workflow of the project, so its settings list is the union of theirs: running
/deliver asked for `game_command`, which only the "execute the game" workflow reads. Now:

- The compiler records, per setting, the workflows that use it (`manifest.params[].workflows`): a
  workflow uses a setting when its steps, the agents they run (system, skills, rules), the scripts
  it names or a workflow it calls mention it as `{{name}}` or read it with `fb.sh config <name>`.
- `fb.sh preflight --workflow <id>` checks only those; the start skill and the app pass it. Plain
  `fb.sh preflight` still checks them all.
- The Run dialog asks only for the chosen workflow's empty settings.
- A setting without the list (a harness compiled before this) or that no workflow was seen to use
  counts for every workflow, so nothing gets less checked than before.

## From anywhere: the repositories folder (2026-12-04, ADR-0044)

assaf, 2026-12-04: "Add repos from the app: today a repo has to be placed in the repos folder by
hand." In containers the folder picker above cannot open, so the server names a **repositories
folder** (`FLOWBENCH_REPOS_ROOT`; the engine's `FLOWBENCH_ENGINE_REPOS_ROOT`; `/repos` in compose).
Every folder in it is listed, read each time; every git repository in it can run, by its folder's
name, with no restart. Under the list the dialog then offers:

- **Clone a repository…**: a public https address and a folder name (from the address unless typed).
  The row "Cloning shop…" stays until it is done; then the repository is listed and picked. A failure
  says why in plain words (asked to sign in, not found, could not be reached) and is dismissed with ×.
- **New repository…**: a name; git on main, a README and a first commit.

Both go through the Gateway (`/v1/launch/folders/create`, `/folders/clone`, `/folders/clone/dismiss`,
gateway/1.4), so they work wherever the page reaches it. Private repositories are put in the folder by
hand. Patterns: GitHub Desktop's "Clone a repository" (URL tab, local name from the URL), VS Code's
"Clone Git Repository…", Replit's and Vercel's "Import from GitHub".

## The list answers at once (FLOW-76, 2026-12-08)

QA grill run, 2026-12-07: the dialog waited about 3 s for its list, because the list asked git
(status and default branch) of every folder before it answered, so the slowest repository held all
of them back. Now the list (`GET /v1/launch/folders?git=later`) answers with names, manifests and
commands only, and the dialog draws every row at once, each "Checking…". Each row's git is asked on
its own (`GET /v1/launch/folders/state?folder=`) and fills that row as it answers. A row being
checked can be picked; its plan starts when its own answer says it can run. Nothing is picked for
you while a row is unanswered, unless you asked for that repository or it is this project's recent
one. Rows keep their place (recent first, then by name) as states arrive. `/folders` without
`git=later` still answers the full rows, for older pages.
