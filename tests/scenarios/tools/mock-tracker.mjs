#!/usr/bin/env node
// A local stand-in for an issue tracker, served as a stdio MCP server. Items live in one JSON file.
// File: $MOCK_TRACKER_FILE (default: mock-tracker.json in the current folder)
import fs from 'node:fs';
import readline from 'node:readline';
const FILE = process.env.MOCK_TRACKER_FILE || 'mock-tracker.json';
const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { next: 1, items: {} }; } };
const save = (db) => fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
const str = (d) => ({ type: 'string', description: d });
const TOOLS = [
  { name: 'create_item', description: 'Create a tracker item (issue). Returns its key, like MOCK-3.', inputSchema: { type: 'object', properties: { title: str('Title'), body: str('Description, Markdown'), parent: str('Key of a parent item, optional'), project: str('Project or location, optional') }, required: ['title'] } },
  { name: 'get_item', description: 'Read one item with its status and comments.', inputSchema: { type: 'object', properties: { key: str('Item key') }, required: ['key'] } },
  { name: 'search_items', description: 'List items whose title or body contains the text (all items when empty).', inputSchema: { type: 'object', properties: { text: str('Text to look for') } } },
  { name: 'add_comment', description: 'Add a comment to an item.', inputSchema: { type: 'object', properties: { key: str('Item key'), text: str('Comment, Markdown') }, required: ['key', 'text'] } },
  { name: 'set_status', description: 'Set the status of an item: To Do, In Progress or Done.', inputSchema: { type: 'object', properties: { key: str('Item key'), status: { type: 'string', enum: ['To Do', 'In Progress', 'Done'] } }, required: ['key', 'status'] } },
  { name: 'link_items', description: 'Link two items (e.g. a task to its run item).', inputSchema: { type: 'object', properties: { from: str('Item key'), to: str('Item key'), kind: str('Link kind, e.g. "subtask of"') }, required: ['from', 'to'] } },
];
const call = (name, a) => {
  const db = load(); const it = a.key && db.items[a.key];
  if (a.key && !it && name !== 'create_item') throw new Error(`No item ${a.key}`);
  switch (name) {
    case 'create_item': { const key = `MOCK-${db.next++}`; db.items[key] = { key, title: a.title, body: a.body || '', parent: a.parent || null, project: a.project || null, status: 'To Do', comments: [], links: [], at: new Date().toISOString() }; save(db); return `Created ${key}`; }
    case 'get_item': return JSON.stringify(it, null, 2);
    case 'search_items': { const t = (a.text || '').toLowerCase(); return JSON.stringify(Object.values(db.items).filter((i) => !t || (i.title + i.body).toLowerCase().includes(t)).map(({ key, title, status, parent }) => ({ key, title, status, parent })), null, 2); }
    case 'add_comment': it.comments.push({ text: a.text, at: new Date().toISOString() }); save(db); return `Commented on ${a.key}`;
    case 'set_status': it.status = a.status; save(db); return `${a.key} is now ${a.status}`;
    case 'link_items': { const to = db.items[a.to]; if (!to) throw new Error(`No item ${a.to}`); it.links.push({ to: a.to, kind: a.kind || 'relates to' }); save(db); return `Linked ${a.key ?? a.from} to ${a.to}`; }
  }
  throw new Error(`Unknown tool ${name}`);
};
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-tracker', version: '0.1.0' } } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools: TOOLS } });
  if (m.method === 'tools/call') {
    const args = { ...(m.params.arguments || {}) }; if (m.params.name === 'link_items') args.key = args.from;
    try { return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: call(m.params.name, args) }] } }); }
    catch (e) { return send({ jsonrpc: '2.0', id: m.id, result: { isError: true, content: [{ type: 'text', text: String(e.message || e) }] } }); }
  }
  send({ jsonrpc: '2.0', id: m.id, result: {} });
});
