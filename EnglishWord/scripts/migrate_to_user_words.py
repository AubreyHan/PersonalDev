#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
执行 D1 数据库结构升级：
清理旧的师生体系，建立全新的 user_words 与 user_word_progress 表，并重置用户角色为 admin / user。
"""

import json
import urllib.request

CF_ACCOUNT_ID = "bdfbfec8245e011c293f2a76e30af237"
CF_API_TOKEN = "cfut_13nJ8PCIJF6kcyZIgnXkOUtUtxfyY8jRQumlHGfo228887de"
D1_DATABASE_ID = "75fd4e87-82eb-416f-81e1-7dcd4777682a"
CF_API_BASE = "https://api.cloudflare.com/client/v4"

HEADERS = {
    "Authorization": f"Bearer {CF_API_TOKEN}",
    "Content-Type": "application/json",
    "User-Agent": "Mozilla/5.0",
}


def query_d1(sql, params=None):
    payload = {"sql": sql}
    if params:
        payload["params"] = params
    url = f"{CF_API_BASE}/accounts/{CF_ACCOUNT_ID}/d1/database/{D1_DATABASE_ID}/query"
    req = urllib.request.Request(
        url, headers=HEADERS, data=json.dumps(payload).encode("utf-8")
    )
    with urllib.request.urlopen(req) as resp:
        res = json.loads(resp.read().decode("utf-8"))
        if not res.get("success"):
            raise RuntimeError(f"D1 Query failed: {res}")
        return res["result"][0]


def main():
    print("🚀 开始执行 D1 数据库结构升级...")

    statements = [
        "DROP TABLE IF EXISTS teacher_students",
        "DROP TABLE IF EXISTS teacher_words",
        "DROP TABLE IF EXISTS student_word_progress",
        """
        CREATE TABLE IF NOT EXISTS user_words (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            text TEXT NOT NULL,
            normalized_text TEXT NOT NULL,
            syllables TEXT NOT NULL,
            phonetic_us TEXT DEFAULT '',
            phonetic_uk TEXT DEFAULT '',
            audio_us_url TEXT DEFAULT '',
            audio_uk_url TEXT DEFAULT '',
            meanings_json TEXT NOT NULL,
            inflections_json TEXT NOT NULL,
            homophones_json TEXT NOT NULL DEFAULT '[]',
            examples_json TEXT NOT NULL,
            tags_json TEXT NOT NULL DEFAULT '[]',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(user_id, normalized_text),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_uw_user ON user_words(user_id)",
        "CREATE INDEX IF NOT EXISTS idx_uw_norm ON user_words(normalized_text)",
        """
        CREATE TABLE IF NOT EXISTS user_word_progress (
            user_id TEXT NOT NULL,
            normalized_text TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'unlearned' CHECK (status IN ('unlearned', 'learning', 'reviewing', 'mastered')),
            ebbinghaus_stage INTEGER NOT NULL DEFAULT 0,
            next_review_date TEXT DEFAULT NULL,
            last_studied_at INTEGER DEFAULT NULL,
            last_reviewed_date TEXT DEFAULT NULL,
            study_checkpoint_json TEXT DEFAULT NULL,
            total_review_count INTEGER NOT NULL DEFAULT 0,
            error_count INTEGER NOT NULL DEFAULT 0,
            stage_reset_count INTEGER NOT NULL DEFAULT 0,
            last_error_step TEXT DEFAULT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (user_id, normalized_text),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
        """,
        "CREATE INDEX IF NOT EXISTS idx_uwp_review ON user_word_progress(user_id, status, next_review_date)",
        """
        CREATE TABLE IF NOT EXISTS users_new (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        )
        """,
        """
        INSERT INTO users_new (id, username, display_name, password_hash, role, created_at, updated_at)
        SELECT id, username, display_name, password_hash,
               CASE WHEN role = 'admin' THEN 'admin' ELSE 'user' END,
               created_at, updated_at
        FROM users
        """,
        "DROP TABLE users",
        "ALTER TABLE users_new RENAME TO users",
    ]

    for stmt in statements:
        stmt_clean = stmt.strip()
        if not stmt_clean:
            continue
        first_line = stmt_clean.split("\n")[0][:60]
        print(f"执行: {first_line}...")
        query_d1(stmt_clean)

    print("\n🔍 检查当前数据库表结构：")
    res = query_d1("SELECT name FROM sqlite_master WHERE type='table'")
    tables = [r["name"] for r in res.get("results", [])]
    print(f"当前数据表: {tables}")

    res_users = query_d1("SELECT username, role, display_name FROM users")
    print("\n当前系统用户：")
    for u in res_users.get("results", []):
        print(f" - {u['username']} ({u['display_name']}): role={u['role']}")

    print("\n🎉 迁移成功完成！")


if __name__ == "__main__":
    main()
