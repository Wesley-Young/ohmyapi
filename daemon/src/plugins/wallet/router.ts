import { adminProcedure, protectedProcedure } from '../../trpc/procedures.ts';
import { userIdInput } from '../users/schemas.ts';
import { adjustWalletInput, ledgerInput, userLedgerInput } from './schemas.ts';
import type { WalletService } from './service.ts';

export function walletRoutes(wallet: WalletService) {
  return {
    /** 当前用户自己的钱包。 */
    user: {
      get: protectedProcedure.query(({ ctx }) => wallet.get(ctx.principal.user.id)),
      ledger: protectedProcedure
        .input(ledgerInput)
        .query(({ ctx, input }) => wallet.ledger(ctx.principal.user.id, input.page, input.filter)),
    },
    /** 管理员查看和调整任意用户的钱包。 */
    admin: {
      get: adminProcedure.input(userIdInput).query(({ input }) => wallet.get(input.userId)),
      ledger: adminProcedure
        .input(userLedgerInput)
        .query(({ input }) => wallet.ledger(input.userId, input.page, input.filter)),
      adjust: adminProcedure.input(adjustWalletInput).mutation(({ ctx, input }) => wallet.adjust(ctx.principal, input)),
    },
  };
}
