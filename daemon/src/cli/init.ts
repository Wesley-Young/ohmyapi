import { readDatabaseConfig, readLogLevel } from '../config.ts';
import { createLogger, errorDetails, formatEvent, globalLogger } from '../core/logging.ts';
import { createDatabase } from '../plugins/database/client.ts';
import { initializeDatabase } from './bootstrap.ts';

async function main() {
  const logger = createLogger(readLogLevel());
  const options = {
    username: process.env.BOOTSTRAP_ADMIN_USERNAME,
    password: process.env.BOOTSTRAP_ADMIN_PASSWORD,
  };
  // Credentials are consumed only by this command, never by the running server.
  delete process.env.BOOTSTRAP_ADMIN_PASSWORD;
  const { db, pool } = createDatabase(readDatabaseConfig());
  try {
    const result = await initializeDatabase(db, options);
    logger.info(result.created ? '数据库初始化完成' : '数据库已初始化，保留现有凭据');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  globalLogger.error(formatEvent('数据库初始化失败', errorDetails(error)));
  process.exitCode = 1;
});
