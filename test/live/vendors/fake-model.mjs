// A scripted model for driving the real Codex, Gemini CLI and OpenCode binaries without
// a paid model call (test/live/vendors/run.mjs). It answers the API each tool speaks:
//   POST .../responses                          OpenAI Responses (Codex), streamed
//   POST .../chat/completions                   OpenAI Chat Completions (OpenCode), streamed
//   POST .../models/<m>:streamGenerateContent   Gemini API (Gemini CLI), streamed
// Each request gets the next step of the script: a shell command, a file write, or the
// final text. The tool is picked from the tools the request offers, so the same script
// fits every tool. Every request body goes to <log>/req-N.json, so the run shows what the
// model saw after each step (a deny's reason, a message from the person, the primer).
//
//   node fake-model.mjs <port> <log dir> <script.json>
// script.json: [{ "shell": "xcodebuild build" }, { "write": "/abs/file", "content": "x" }, { "text": "done" }]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const [port, logDir, scriptFile] = process.argv.slice(2);
const script = JSON.parse(fs.readFileSync(scriptFile, 'utf8'));
fs.mkdirSync(logDir, { recursive: true });
let n = 0;

const SHELL = ['exec_command', 'shell_command', 'shell', 'run_shell_command', 'bash', 'Shell'];
// Not every tool's shell takes the same arguments: params() reads them from the request.
const WRITE = ['apply_patch', 'write_file', 'write', 'Write'];

// The tool names a request offers, whatever the API.
function toolNames(body) {
  const out = [];
  for (const t of body.tools || []) {
    if (t.name) out.push(t.name);
    if (t.function?.name) out.push(t.function.name);
    for (const f of t.functionDeclarations || t.function_declarations || []) out.push(f.name);
  }
  return out;
}

// A tool's parameter names and types, from the request's own schema.
function params(body, name) {
  for (const t of body.tools || []) {
    const decls = [t, t.function, ...(t.functionDeclarations || t.function_declarations || [])].filter(Boolean);
    const d = decls.find(x => x.name === name);
    if (d) return (d.parameters || d.parametersJsonSchema || {}).properties || {};
  }
  return {};
}

// The step as one call: { name, args } for a function call, { name, input } for Codex's
// freeform apply_patch, or { text }. Argument names follow the tool's schema.
function callFor(step, names, body) {
  if (step.text) return { text: step.text };
  if (step.shell) {
    const name = SHELL.find(s => names.includes(s));
    if (!name) return { text: `no shell tool offered: ${names.join(', ')}` };
    const p = params(body, name);
    if (p.cmd) return { name, args: { cmd: step.shell } };
    const args = { command: p.command?.type === 'array' ? ['bash', '-lc', step.shell] : step.shell };
    if (p.description) args.description = 'scripted';
    return { name, args };
  }
  const name = WRITE.find(s => names.includes(s));
  if (!name) return { text: `no write tool offered: ${names.join(', ')}` };
  if (name === 'apply_patch') {
    const patch = `*** Begin Patch\n*** Add File: ${step.write}\n+${step.content}\n*** End Patch\n`;
    const freeform = (body.tools || []).find(t => t.name === 'apply_patch')?.type === 'custom';
    return freeform ? { name, input: patch } : { name, args: { [Object.keys(params(body, name))[0] || 'input']: patch } };
  }
  const p = params(body, name);
  const key = ['file_path', 'filePath', 'path'].find(k => p[k]) || 'file_path';
  return { name, args: { [key]: step.write, content: step.content } };
}

const sse = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const e of events) res.write(`${e.event ? `event: ${e.event}\n` : ''}data: ${JSON.stringify(e.data)}\n\n`);
  res.end();
};

function responses(res, c, id) {
  const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
  const item = c.text ? { type: 'message', role: 'assistant', id: `msg_${id}`, content: [{ type: 'output_text', text: c.text, annotations: [] }] }
    : c.input ? { type: 'custom_tool_call', id: `ctc_${id}`, call_id: `call_${id}`, name: c.name, input: c.input }
      : { type: 'function_call', id: `fc_${id}`, call_id: `call_${id}`, name: c.name, arguments: JSON.stringify(c.args) };
  sse(res, [
    { event: 'response.created', data: { type: 'response.created', response: { id: `resp_${id}` } } },
    { event: 'response.output_item.done', data: { type: 'response.output_item.done', output_index: 0, item } },
    { event: 'response.completed', data: { type: 'response.completed', response: { id: `resp_${id}`, usage } } },
  ]);
}

function chat(res, c, id) {
  const base = { id: `chatcmpl-${id}`, object: 'chat.completion.chunk', created: 1, model: 'fake' };
  const delta = c.text ? { role: 'assistant', content: c.text }
    : { role: 'assistant', tool_calls: [{ index: 0, id: `call_${id}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }] };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: c.text ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
  res.end('data: [DONE]\n\n');
}

function gemini(res, c) {
  const part = c.text ? { text: c.text } : { functionCall: { name: c.name, args: c.args } };
  sse(res, [{ data: { candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }, modelVersion: 'fake' } }]);
}

http.createServer((req, res) => {
  let raw = '';
  req.on('data', d => (raw += d));
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch {}
    const url = req.url || '';
    // Gemini CLI asks for a token count and the like before generating: answer those plainly.
    if (url.includes(':countTokens')) return res.end(JSON.stringify({ totalTokens: 1 }));
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'fake', object: 'model' }], models: [] })); }
    const gen = /responses$|chat\/completions$|:streamGenerateContent|:generateContent/.test(url.split('?')[0]);
    if (!gen) { fs.writeFileSync(path.join(logDir, `other-${Date.now()}.json`), JSON.stringify({ url, body }, null, 1)); res.writeHead(404); return res.end('{}'); }
    const names = toolNames(body);
    // A request with no tools is the tool's own side request (a title, a summary): answer it
    // without using up a step of the script.
    if (!names.length) {
      fs.writeFileSync(path.join(logDir, `side-${Date.now()}.json`), JSON.stringify({ url, body }, null, 1));
      const side = { text: 'scripted run' };
      if (url.includes('chat/completions')) return chat(res, side, 0);
      if (url.includes('GenerateContent')) return gemini(res, side);
      return responses(res, side, 0);
    }
    const id = ++n;
    const step = script[Math.min(id - 1, script.length - 1)];
    const c = callFor(step, names, body);
    fs.writeFileSync(path.join(logDir, `req-${id}.json`), JSON.stringify({ url, tools: names, answer: c, body }, null, 1));
    if (url.includes('chat/completions')) return chat(res, c, id);
    if (url.includes('GenerateContent')) return gemini(res, c);
    return responses(res, c, id);
  });
}).listen(Number(port), '127.0.0.1', () => console.log(`fake model on ${port}`));
