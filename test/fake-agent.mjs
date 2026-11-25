// Stands in for claude -p and codex exec in test/council.test.mjs: installed on
// PATH under both names, it answers like a council voice without a model call.
// It logs every call (which CLI, the system prompt, the prompt) to FAKE_AGENT_LOG,
// one JSON line each, so a test can check what each agent was asked.
// FAKE_AGENT_FAIL=<seat name>: that seat's calls fail with exit 3.
import fs from 'node:fs';

const args = process.argv.slice(2);
const cli = args[0] === '-p' ? 'claude' : args[0] === 'exec' ? 'codex' : 'other';
const after = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const system = after('--append-system-prompt') || '';
const prompt = args.at(-1);
const all = `${system}\n${prompt}`;
const seat = all.match(/Your name in this discussion is ([\w-]+)\./)?.[1] || 'judge';
if (process.env.FAKE_AGENT_LOG) fs.appendFileSync(process.env.FAKE_AGENT_LOG, JSON.stringify({ cli, seat, system, prompt, args }) + '\n');
if (process.env.FAKE_AGENT_FAIL === seat) { process.stderr.write('boom: the model is down\n'); process.exit(3); }

const names = [...prompt.matchAll(/^--- ([\w-]+)$/gm)].map(m => m[1]);
let answer;
if (/VERDICT:/.test(prompt)) answer = 'VERDICT: ship it.\nDISSENT: the skeptic said wait.\nOPEN: one load test.';
else if (/AGREED:/.test(prompt)) answer = `AGREED: everyone answered.\nSPLIT: ${names.join(' vs ')}\nANSWER: go with ${names[0]}.`;
else if (/Write your next post/.test(prompt)) answer = `REPLY: #1\nVOTE: +#2 -#1\n${seat} answers post 1.\nPOSITION: ${seat} holds after the debate`;
else if (/The other advisers answered/.test(prompt)) answer = `${seat} read the others.\nPOSITION: ${seat} changed its mind`;
else answer = `${seat} says hello.\nPOSITION: ${seat} thinks ${cli === 'codex' ? 'no' : 'yes'}`;

if (after('-o')) {
  fs.writeFileSync(after('-o'), answer);
  process.stderr.write('tokens used\n1,234\n');
  console.log(answer);
} else if (after('--output-format') === 'json') {
  console.log(JSON.stringify({ result: answer, is_error: false, total_cost_usd: 0.01, usage: { input_tokens: 100, output_tokens: 20 } }));
} else console.log(answer);
