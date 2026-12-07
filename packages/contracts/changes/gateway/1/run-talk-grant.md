A turn of a run talk (profile `run-ask`) gets a grant for that one run (GW20, ADR-0060). It reaches only `POST /v1/runs/<run>/commands` of type `control`, sent as the person through the orchestrator, plus `GET /v1/runs/<run>` and its events. A person's own `control` may not name `via`.
A grant refused for a request beyond what it reaches carries the reason `grant-scope`.
