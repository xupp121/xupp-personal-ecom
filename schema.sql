-- 电商数据驾驶舱 · D1 建表 SQL（参考用）
-- worker.js 首次收到 API 请求时会自动执行同样的建表语句，通常无需手动运行。
-- 如想提前建表：Dashboard → D1 → 你的数据库 → Console，粘贴本文件内容执行即可。

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT 0,
  parts INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS account_parts (
  account_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  part TEXT NOT NULL,
  PRIMARY KEY (account_id, idx)
);

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

-- AI 带货视频工坊 · 键值存储（与驾驶舱各表互不冲突，共用同一 D1 库）
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
