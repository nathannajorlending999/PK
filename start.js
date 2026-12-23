// Starts PK, and starts it again when you finish setup or change a connection (it stops with code 75 for that).
const { spawn } = require('child_process');
const path = require('path');
let child, ending = false;
function run() {
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, 'server.js')], { stdio: 'inherit', env: process.env });
  child.on('exit', (code, sig) => { if (code === 75 && !ending) return run(); process.exit(ending ? 0 : code ?? (sig ? 1 : 0)); }); // a planned stop is not a crash
}
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { ending = true; child.kill(s); });
run();
