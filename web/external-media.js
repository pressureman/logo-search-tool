// Downloaded XML and bitmap parsing must not block the HTTP server.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const media = require('./media');
const MAX_JOBS = 4;
let active = 0;
async function external(op, item, options, onCheck) {
  if (active >= MAX_JOBS) throw Error('解析队列繁忙');
  const worker = new Worker(__filename, {
    workerData: { op, item, options },
    resourceLimits: { maxOldGenerationSizeMb: 128 },
  });
  active++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('图形处理超时')), 4000);
    worker.once('error', reject);
    worker.once('exit', () => reject(Error('图形处理已停止')));
    worker.on('message', ({ error, result, checking }) => {
      if (checking) return onCheck?.();
      if (error) return reject(Error(error));
      for (const key of ['bytes', 'buffer'])
        if (result[key]) result[key] = Buffer.from(result[key]);
      resolve(result);
    });
    worker.once('exit', () => {
      clearTimeout(timer);
      active--;
    });
  }).finally(() => worker.terminate());
}
if (!isMainThread) {
  const { op, item, options } = workerData;
  item.bytes = Buffer.from(item.bytes);
  media[op](item, options, () => parentPort.postMessage({ checking: true })).then(
    (result) => parentPort.postMessage({ result }),
    (e) => parentPort.postMessage({ error: e.message }),
  );
}
module.exports = {
  inspect: (item) => (item.local ? media.inspect(item) : external('inspect', item)),
  output: (item, q, onCheck) =>
    item.local ? media.output(item, q, onCheck) : external('output', item, q, onCheck),
};
