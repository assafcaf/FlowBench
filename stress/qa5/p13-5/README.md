# P13-5: harness-hash mismatch on a freshly saved version (QA5 phase 13, 2026-12-06)

The Run dialog's Check refuses the throwaway project `matt-peacock-qa-copy` (id 0f8acf36-c6c0-4bf3-a378-aa23395c83d1). It says the compiler or kit changed since the version was published. The refusal comes for v1 straight after import, and again for v2 saved about a minute before the Check, with no change to the stack in between.

## Stack

- Host checkout (docker-run) HEAD: `23748993a6bc188f58d9bee933c86af0362f5321`. The watcher loads code from it.
- /readyz build: `a09eb1b31c718a2f567ceb8233ae25a74bc965b8` (stale image label). Contracts: gateway/1.9, registry/1.3, library/1.0.
- Compiler on both version rows: `@flowbench/core 0.1.0 · kit 0.7.0`.

## How the copy was made

1. Took matt-peacock v2's document from the Registry (`version.get`).
2. Renamed `harness.name` to `matt-peacock-qa-copy`.
3. Gave `main` three steps: a trigger `start` (command `matt-peacock-qa`), a sub-workflow block `develop` and an end `done`, wired topic→topic and pr→pr.
4. Added a stdio plugin `mock-tracker` (provides `tracker`).
5. Imported the file as a new project: Projects › Import, the `input[data-import=new]` file input. The file is `matt-peacock-qa-copy.workflow.json`.
6. The import made v1. In the editor I changed the Main description (Draft · 1 change) and pressed Save version → "Saved v2".

## Hashes

| | v1 | v2 |
|---|---|---|
| Registry row `hash` | sha256:256878995a09c0667900f0bb941fc84ac1ad99a6d415d7e19740a224b69f8595 | sha256:df550c50056b178c9021b883ebb8d03432d26d6c623d3452a23a5d79f50db265 |
| Run dialog: Compile line | "v1 compiles (#ca1629fd)" | "v2 compiles (#7df44588)" |
| Check: pinned | sha256:ca1629fd35f0cf39ec504f3cf1db037490646f2331cd00949ec2508e88754301 | sha256:7df445883d1338db39dfab8c8ca09b9a8797a8cc0bbd491cb61df8a661f8f246 |
| Check: "this compiler makes" | sha256:11ec0cd8057f774a9a72790377c073d14a0ed7d4b19f480ee784c0e2d0130eb7 | sha256:0e4573a4718f739ddb9c832a753557e73f8106ebcc03a9ba0e7141dc3fd62431 |
| Dialog header | – | "v2 · matt-peacock-qa-copy 0.1.2 · #0e4573a4" |

## Check messages, verbatim

v1:

> The harness this compiler makes for the document (sha256:11ec0cd8057f774a9a72790377c073d14a0ed7d4b19f480ee784c0e2d0130eb7) is not the one pinned (sha256:ca1629fd35f0cf39ec504f3cf1db037490646f2331cd00949ec2508e88754301): the compiler or its kit changed since that version was published. Publish the version again, or dress with the compiler it was published with.

v2:

> The harness this compiler makes for the document (sha256:0e4573a4718f739ddb9c832a753557e73f8106ebcc03a9ba0e7141dc3fd62431) is not the one pinned (sha256:7df445883d1338db39dfab8c8ca09b9a8797a8cc0bbd491cb61df8a661f8f246): the compiler or its kit changed since that version was published. Publish the version again, or dress with the compiler it was published with.

Under both: "Set it up in Settings › Runs." with an "Open Settings › Runs" button. That action does not fit this error.

## Files

- `qa-copy-v1.json`: v1's stored document.
- `qa-copy-v1.version.json`, `qa-copy-v2.version.json`: the Registry `version.get` responses.
- `check-v2.txt`: the v2 Run dialog text.
- `matt-peacock-qa-copy.workflow.json`: the file that was imported.

The repo picked in the dialog was `flowbench-dogfood` (a local clone with no remote). No run started.
