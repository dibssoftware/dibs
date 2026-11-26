// Imported first by bin/dibs.mjs. An agent whose folder was deleted under it (a worktree
// removed while its shell still sat in it) made every dibs call crash with exit 70 the first
// time anything asked for the working directory (2026-11-17). Running its command somewhere
// else could do harm, so dibs stops at once and says why: the command never ran.
try { process.cwd(); } catch (e) {
  if (e?.code !== 'ENOENT') throw e;
  process.stderr.write(`dibs: the folder you're in no longer exists${process.env.PWD ? ` (${process.env.PWD})` : ''}. cd to one that does and run the same command again. Nothing ran.\n`);
  process.exit(2);
}
