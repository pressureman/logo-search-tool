// One serialized transaction per conversation. The local Web server runs in one process.
const fs = require('node:fs/promises');
const path = require('node:path');
const { serialize, deserialize } = require('node:v8');
const { randomUUID, createHash } = require('node:crypto');

function sessionStore(directory) {
  const memory = new Map();
  const queues = new Map();
  const maxAge = 30 * 86400000;
  const file = (key) => path.join(directory, key + '.session');
  async function read(key) {
    if (!directory) return memory.get(key);
    try {
      const data = deserialize(await fs.readFile(file(key)));
      if (data.expires > Date.now()) return data;
      await erase(key);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  async function erase(key) {
    if (directory) await fs.rm(file(key), { force: true });
    memory.delete(key);
  }
  async function write(key, data) {
    data.expires = Date.now() + maxAge;
    if (!directory) {
      memory.set(key, data);
      if (memory.size > 60) memory.delete(memory.keys().next().value);
      return;
    }
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const bytes = serialize(data);
    if (bytes.length > 128 * 1024 * 1024) throw Error('会话存储已满');
    const temp = file(key) + '.' + randomUUID();
    try {
      await fs.writeFile(temp, bytes, { mode: 0o600 });
      await fs.rename(temp, file(key));
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  function transaction(key, task) {
    const work = (queues.get(key) || Promise.resolve()).catch(() => {}).then(task);
    queues.set(key, work);
    return work.finally(() => {
      if (queues.get(key) === work) queues.delete(key);
    });
  }
  if (directory) {
    const sweep = async () => {
      for (const name of await fs.readdir(directory).catch(() => [])) {
        if (!/^[a-f0-9]{64}\.session$/.test(name)) continue;
        const key = name.split('.')[0];
        await transaction(key, async () => {
          const stat = await fs.stat(file(key)).catch(() => null);
          if (stat && Date.now() - stat.mtimeMs > maxAge) await erase(key);
        });
      }
    };
    const clean = () => sweep().catch(() => console.warn('清理过期对话失败'));
    clean();
    setInterval(clean, 86400000).unref();
  }
  function identity(req, res) {
    let owner =
      req.headers?.['x-logo-owner'] ||
      req.headers?.cookie?.match(/(?:^|; *)logo_owner=([a-f0-9-]{36})(?:;|$)/)?.[1];
    if (directory && !owner) {
      owner = randomUUID();
      res.cookie('logo_owner', owner, {
        httpOnly: true,
        sameSite: 'strict',
        secure: !!req.secure,
        maxAge,
      });
    }
    return createHash('sha256')
      .update(JSON.stringify([owner, req.body.sessionId]))
      .digest('hex');
  }
  return { read, write, erase, identity, transaction };
}
module.exports = { sessionStore };
