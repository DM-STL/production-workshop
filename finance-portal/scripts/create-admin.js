// Usage: npm run create-admin -- admin@yourco.com "Full Name"
// Prompts for a password (not echoed to shell history).
import readline from 'node:readline';
import { openDb } from '../src/db.js';
import { hashPassword, passwordProblem } from '../src/auth.js';
import { loadConfig } from '../src/server.js';

const [email, name = 'Administrator'] = process.argv.slice(2);
if (!email) {
  console.error('Usage: npm run create-admin -- <email> "<name>"');
  process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
rl._writeToOutput = (s) => rl.output.write(s.includes('Password') ? s : '');
rl.question('Password (min 12 chars): ', (pw) => {
  rl.close();
  console.log();
  const problem = passwordProblem(pw);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  const db = openDb(loadConfig().dbFile);
  db.prepare(
    `INSERT INTO users (email, name, role, password_hash) VALUES (?, ?, 'admin', ?)
     ON CONFLICT(email) DO UPDATE SET role = 'admin', active = 1, password_hash = excluded.password_hash`,
  ).run(email.toLowerCase(), name, hashPassword(pw));
  console.log(`Admin ${email} is ready.`);
});
