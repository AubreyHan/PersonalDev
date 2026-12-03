-- FilamentManager D1 Migration 0003: Print Projects Recycle Bin (7-day auto-purge)
-- 删除打印项目改为软删除进入回收站（记录 deleted_at），7 天后由 Cron + 访问时惰性清理自动永久删除

ALTER TABLE print_projects ADD COLUMN deleted_at TEXT DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_print_projects_deleted_at ON print_projects(deleted_at);
