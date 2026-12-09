import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('test-results');
fs.mkdirSync(outDir, { recursive: true });

export function createEvidenceSink(name) {
  const file = path.join(outDir, `${name}.evidence.jsonl`);
  fs.writeFileSync(file, '', 'utf8');
  const sink = (event, data) => fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), event, data }) + '\n', 'utf8');
  return {
    sink,
    attach(page) {
      page.on('console', (message) => {
        const text = String(message.text() || '').replace(/(token|password|secret|authorization|cookie)=[^&\s]+/gi, '$1=[REDACTED]');
        sink('console', { type: message.type(), text });
      });
      page.on('requestfailed', (request) => {
        const url = request.url().replace(/(token|password|secret|authorization|cookie)=[^&\s]+/gi, '$1=[REDACTED]');
        sink('request_failed', { method: request.method(), url, failure: String(request.failure()?.errorText || '') });
      });
      page.on('response', (response) => {
        const url = response.url().replace(/(token|password|secret|authorization|cookie)=[^&\s]+/gi, '$1=[REDACTED]');
        sink('response', { method: response.request().method(), url, status: response.status() });
      });
    }
  };
}
