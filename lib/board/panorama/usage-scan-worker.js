/**
 * P321：冷会话用量扫描专用 worker（一次性，只存在于一次扫描请求生命周期内）。
 * 只接收会话 id/路径与预算参数，逐条回传每会话几百字节的汇总行。
 */
import { parentPort, workerData } from 'node:worker_threads';
import { runUsageScanJob } from './usage-scan.js';

const job = workerData && typeof workerData === 'object' ? workerData : { ids: [] };

Promise.resolve()
  .then(() => runUsageScanJob(job, {
    asyncDecompress: false,
    onBatch(results) {
      if (parentPort) parentPort.postMessage({ type: 'batch', results });
    },
  }))
  .then(summary => {
    if (parentPort) {
      parentPort.postMessage({
        type: 'done',
        stats: summary.stats,
        timedOut: summary.timedOut === true,
      });
    }
  })
  .catch(error => {
    if (parentPort) {
      parentPort.postMessage({
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  })
  .finally(() => {
    if (parentPort) {
      try { parentPort.close(); } catch { /* 关闭端口失败不影响主线程收尾 */ }
    }
  });
