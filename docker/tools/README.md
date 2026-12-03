# Tool servers' files (compose)

This folder is mounted read-only at `/tools` in the engine container (`FLOWBENCH_TOOLS_DIR` names
another one). Put here what a tool server needs that the image does not carry: a script, a built
MCP server, a config file. Nothing here is committed or built into an image.

See docs/docker.md, "Tool servers".
