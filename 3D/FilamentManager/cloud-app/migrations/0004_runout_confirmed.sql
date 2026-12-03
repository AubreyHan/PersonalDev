-- FilamentManager D1 Migration 0004: Printer Runout Confirmation Gate & Mid-Print Pre-Settlement Dedup
-- 1) spools.runout_confirmed: 仅在收到打印机真实断料/用完信号后置 1，防止手动误操作提前归零纠偏
-- 2) spool_weight_logs.runout_dedup_key: 用于换盘当下实时入账消耗的幂等去重与后续 print-job 关联

ALTER TABLE spools ADD COLUMN runout_confirmed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE spools ADD COLUMN runout_confirmed_at TEXT DEFAULT NULL;

-- 历史已归档为 empty 的线轴视为已确认用完
UPDATE spools SET runout_confirmed = 1, runout_confirmed_at = COALESCE(finished_at, updated_at) WHERE status = 'empty';

ALTER TABLE spool_weight_logs ADD COLUMN runout_dedup_key TEXT DEFAULT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_weight_logs_runout_dedup ON spool_weight_logs(runout_dedup_key);
