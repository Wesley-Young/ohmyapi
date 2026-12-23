import { eq, sql } from 'drizzle-orm';

import { recordAudit } from '../plugins/auth/audit.ts';
import { hashPassword, validatePassword } from '../plugins/auth/password.ts';
import type { Database } from '../plugins/database/client.ts';
import { assertMigrationsCurrent } from '../plugins/database/migrate.ts';
import { systemSettings, users, wallets } from '../plugins/database/schema/index.ts';

export interface BootstrapOptions {
  username?: string;
  password?: string;
}

/** A single transaction, serialized across simultaneous init processes. */
export async function initializeDatabase(db: Database, options: BootstrapOptions) {
  await assertMigrationsCurrent(db);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(1330138457)`);
    const [existing] = await tx.select().from(systemSettings).where(eq(systemSettings.id, 1));
    if (existing) return { created: false, adminId: existing.bootstrapAdminId };

    if (!options.username || !/^[a-z0-9][a-z0-9_.-]{2,63}$/.test(options.username)) {
      throw new Error('BOOTSTRAP_ADMIN_USERNAME 需为 3–64 位小写字母、数字或 . _ -，且以字母或数字开头');
    }
    if (!options.password) throw new Error('首次初始化需设置 BOOTSTRAP_ADMIN_PASSWORD');
    validatePassword(options.password);
    const [existingAdmin] = await tx.select({ id: users.id }).from(users).where(eq(users.role, 'admin')).limit(1);
    if (existingAdmin) throw new Error('已存在管理员但缺少系统设置，请手动修复数据库');

    const [admin] = await tx
      .insert(users)
      .values({
        username: options.username,
        passwordHash: await hashPassword(options.password),
        role: 'admin',
      })
      .returning({ id: users.id });
    await tx.insert(wallets).values({ userId: admin.id });
    await tx.insert(systemSettings).values({ bootstrapAdminId: admin.id });
    await recordAudit(tx, {
      actorId: admin.id,
      action: 'system.bootstrap',
      targetType: 'user',
      targetId: admin.id,
    });
    return { created: true, adminId: admin.id };
  });
}
