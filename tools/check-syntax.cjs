const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const scripts = path.join(__dirname, '../scripts');
for (const name of fs.readdirSync(scripts).filter(name => name.endsWith('.js'))) {
  execFileSync(process.execPath, ['--input-type=module', '--check'], {input: fs.readFileSync(path.join(scripts, name)), stdio: ['pipe', 'inherit', 'inherit']});
  console.log(`Syntax OK: ${name}`);
}
