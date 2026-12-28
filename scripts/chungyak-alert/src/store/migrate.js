import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { safeError } from '../util.js';
import { dbConfig, openDb } from './db.js';

// 스키마를 만든다(schema.sql). main 워크플로에서만 돌고, 실패해도 지도 빌드는 계속한다(docs/DB.md).

export const readSchema = () => readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export async function migrate({ env = process.env, log = console.log, connect } = {}) {
  const config = dbConfig(env);
  if (!config) {
    log('migrate=skipped db=off');
    return 0;
  }
  if (config.readOnly) {
    log('migrate=skipped db=read_only');
    return 0;
  }
  const db = openDb({ ...config, ...(connect ? { connect } : {}) });
  try {
    await db.exec(readSchema());
    log('migrate=ok');
    return 0;
  } catch (error) {
    log(`migrate=failed kind=${safeError(error)}`);
    return 1;
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await migrate();
}
