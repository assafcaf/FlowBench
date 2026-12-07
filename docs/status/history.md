# How we got here

| When | Phase | What came out of it |
|---|---|---|
| Oct 26 – Nov 8 | **Concept and mock** | The concept, agreed section by section. A compiler model (primitives Agent, Skill, Plugin, Resource, Artifact, Instructions; Step blocks; rules C1–C36). A clickable HTML mock with five expert design rounds ([flowbnech/flowbench-mock](https://github.com/flowbnech/flowbench-mock)). Team context pages in Confluence. An architecture proposal. |
| Nov 29 | **Compiler** | #1: define a workflow, compile it to a harness, dress any repository. Editor redesign from four expert reviews (#8). |
| Nov 30 – Dec 1 | **Runs in the app** | Run workflows from the app: run page, inbox, history, talk to a run, MCP run tools, Codex and Pi steps. The run engine moved out of dressed repositories into the platform (#43–#51). |
| Dec 2 | **Engine from first principles** | Too many one-off bug fixes, so the engine was redesigned: an event log, a fold and one scheduler with a simulator (#81). The engineering standard now covers design, architecture and stack (#84), with an independent review (#85). |
| Dec 2 – 3 | **Services** | The app split into services, each owning its data behind versioned contracts: Engine plus Gateway (#89), Registry (#86), Library (#96), Compiler (#98), Assistant (#97). The web app moved onto them (#101). |
| Dec 3 – 4 | **Docker** | One image per service process (#114), dev mode (#119), image cleanup (#129). The app works fully in Docker. First real feature demo, end to end on a real repository. |
| Dec 6 | **Stress tests** | Four parallel stress tests (install, authoring, runs, integrations), plus real-agent QA on the owner's PC. A tech lead ruled on each bug with an ADR (0046–0055). All 12 verdicts were built and verified on the PC the same day. |
| Dec 7 | **Hardening and scale** | Published versions freeze their build (ADR-0058). A run may push with a granted credential. Continue any run (ADR-0059). OAuth for remote tool servers (ADR-0057). A realistic grill-spec-TDD run froze Docker, which led to machine capacity (ADR-0061) and live run controls (ADR-0060). Development tracking moved to Jira. |

The full trail is the ADR log ([../decisions/](../decisions/)) and the merged PRs.
