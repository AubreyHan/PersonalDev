-- FilamentManager D1 Migration 0005: Distinguish Organized (Merged / Renamed) Projects vs Raw Projects
-- 合并或重命名后的项目归类为「已完成项目」(is_organized = 1)，其余自动建档的原始盘归类为「原始项目」(is_organized = 0)

ALTER TABLE print_projects ADD COLUMN is_organized INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_print_projects_organized ON print_projects(is_organized, deleted_at);

-- 回填历史上已合并（多盘）或已重命名（项目名与清理后的原始盘名不一致）的项目
UPDATE print_projects
SET is_organized = 1
WHERE id IN (
  SELECT p.id
  FROM print_projects p
  JOIN print_jobs j ON j.project_id = p.id
  GROUP BY p.id
  HAVING COUNT(j.id) > 1
     OR MAX(
          CASE
            WHEN LOWER(TRIM(p.name)) != LOWER(TRIM(
              REPLACE(REPLACE(REPLACE(j.plate_name, '.gcode.3mf', ''), '.3mf', ''), '.gcode', '')
            )) THEN 1
            ELSE 0
          END
        ) = 1
);
