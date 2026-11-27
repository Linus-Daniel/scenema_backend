const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { once } = require('node:events');

async function port() {
  const server = createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const number = server.address().port; await new Promise(resolve => server.close(resolve)); return number;
}
function launch(command, args, options = {}) {
  const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; let failure;
  const output = chunk => { log = (log + chunk).slice(-12000); };
  child.stdout.on('data', output); child.stderr.on('data', output); child.on('error', error => { failure = error; });
  const done = new Promise(resolve => child.once('close', resolve));
  return {
    async ready(check, timeout = 35000) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (failure || child.exitCode !== null) throw failure || new Error(log);
        if (await check(log)) return;
        await sleep(100);
      }
      throw new Error(`Service did not become ready: ${log}`);
    },
    async stop() { if (child.exitCode === null) child.kill('SIGTERM'); await done; },
    async success() { if (await done !== 0) throw failure || new Error(log); },
  };
}

async function fixture(test, origin, scheduleFile = '') {
  const directory = await mkdtemp(path.join(tmpdir(), 'watchparty-db-'));
  const dbPort = await port();
  const mongo = launch(process.env.MONGOD_BIN || 'mongod', ['--dbpath', directory, '--port', String(dbPort), '--bind_ip', '127.0.0.1', '--nounixsocket']);
  let server;
  test.after(async () => { await server?.stop(); await mongo.stop(); await rm(directory, { recursive: true, force: true }); });
  await mongo.ready(log => /Waiting for connections|mongod startup complete/i.test(log));
  const apiPort = await port();
  const base = `http://127.0.0.1:${apiPort}`;
  const uri = `mongodb://127.0.0.1:${dbPort}/watchparty_test`;
  server = launch(process.execPath, ['src/server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, NODE_ENV: 'test', MONGO_URI: uri, JWT_SECRET: randomBytes(32).toString('hex'), PORT: String(apiPort), CLIENT_ORIGINS: origin || 'http://localhost:3000', STUN_URL: 'stun:127.0.0.1:9', TURN_SECRET: '', TURN_URLS: '', PILOT_SCHEDULE_FILE: scheduleFile } });
  await server.ready(log => log.includes('Backend listening on'));
  async function api(method, route, token, body) {
    const response = await fetch(`${base}/api${route}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) };
  }
  async function signup(name) {
    const result = await api('POST', '/auth/register', null, { name, email: `${name}@example.test`, password: 'test-password' });
    if (result.status !== 201) throw new Error(JSON.stringify(result));
    return result.body;
  }
  return { uri, base, api, signup };
}
module.exports = { fixture, port, launch };
