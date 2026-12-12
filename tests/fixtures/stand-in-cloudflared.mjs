// Imitates the cloudflared commands the studio uses, recording each call in CF_DIR/calls.jsonl.
// It shows the studio issues the intended commands; it says nothing about the real program.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const dir = process.env.CF_DIR;
const file = (name) => path.join(dir, name);
appendFileSync(file('calls.jsonl'), `${JSON.stringify({ args, token: process.env.TUNNEL_TOKEN ?? null })}\n`);

const id = '11111111-2222-3333-4444-555555555555';
if (args.includes('login')) writeFileSync(file('cert.pem'), 'cert');
else if (args.includes('list')) {
  console.log(existsSync(file('name')) ? JSON.stringify([{ id, name: readFileSync(file('name'), 'utf8') }]) : 'null');
} else if (args.includes('create')) {
  writeFileSync(file('name'), args.at(-1));
  writeFileSync(file(`${id}.json`), '{}');
} else if (args.includes('route')) {
  if (args.at(-1) === 'taken.example.com') {
    console.error('An A, AAAA, or CNAME record with that host already exists.');
    process.exit(1);
  }
} else if (args.includes('run')) {
  console.error('INF Registered tunnel connection connIndex=0');
  setInterval(() => {}, 1000);
}
