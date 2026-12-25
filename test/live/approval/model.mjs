// Stands in for the model: answers Claude Code's Messages API calls from a script. Local, free.
import http from 'node:http'; import fs from 'node:fs';
const steps = JSON.parse(fs.readFileSync(process.argv[2])), log = process.argv[3]; let n = 0;
const sse = (res, ev) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const e of ev) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); res.end(); };
http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
  if (!/\/v1\/messages(\?|$)/.test(req.url)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"input_tokens":10}'); }
  let j = {}; try { j = JSON.parse(b); } catch {}
  const main = (j.tools || []).some(t => t.name === 'Bash');
  const last = j.messages?.at(-1);
  const got = Array.isArray(last?.content) ? last.content.filter(c => c.type === 'tool_result').map(c => (typeof c.content === 'string' ? c.content : JSON.stringify(c.content))) : [];
  if (got.length) fs.appendFileSync(log, `TOOL RESULT TO MODEL: ${got.join('\n')}\n`);
  const s = main ? steps[n++] || { text: 'Done.' } : { text: 'ok' };
  const block = s.command ? { type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: {} } : { type: 'text', text: '' };
  const delta = s.command ? { type: 'input_json_delta', partial_json: JSON.stringify({ command: s.command, ...(s.description && { description: s.description }) }) } : { type: 'text_delta', text: s.text };
  const m = { id: `msg_${n}`, type: 'message', role: 'assistant', model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (!j.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ...m, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' })); }
  sse(res, [{ type: 'message_start', message: m }, { type: 'content_block_start', index: 0, content_block: block }, { type: 'content_block_delta', index: 0, delta }, { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: s.command ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }, { type: 'message_stop' }]);
}); }).listen(Number(process.argv[4]), '127.0.0.1');
