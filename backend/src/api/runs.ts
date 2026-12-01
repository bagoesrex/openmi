import { Elysia } from "elysia";
import type { createAccountRepo, createRunRepo } from "../db/repository";
import { formatRunReportMarkdown } from "../services/runs";

type RunRepo = ReturnType<typeof createRunRepo>;
type AccountRepo = ReturnType<typeof createAccountRepo>;

export function createRunRoutes(options: { runRepo: RunRepo; accountRepo: AccountRepo }) {
  const { runRepo, accountRepo } = options;

  return new Elysia({ prefix: "/api/runs" })
    .get("/", ({ query }) => {
      const limit = Math.min(100, Math.max(1, Number(query.limit) || 30));
      return runRepo.getRecent(limit);
    })
    .delete("/", () => {
      runRepo.clearAll();
      return { cleared: true };
    })
    .get("/:id/report", ({ params, set }) => {
      const run = runRepo.getById(params.id);
      if (!run) {
        set.status = 404;
        return { error: "Run not found" };
      }
      const account = run.accountId ? accountRepo.getById(run.accountId) : null;
      const secrets = account?.serviceToken ? [account.serviceToken] : [];
      const markdown = formatRunReportMarkdown(run, account?.label, secrets);
      return { run, markdown };
    });
}
