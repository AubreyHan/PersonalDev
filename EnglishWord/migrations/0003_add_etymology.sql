-- 增加词根/词源解释字段
ALTER TABLE user_words ADD COLUMN etymology TEXT NOT NULL DEFAULT '';
