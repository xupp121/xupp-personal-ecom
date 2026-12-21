# AI 带货视频工坊 · 存储与数据模型方案（浏览器 → D1）

> 版本 v1.1 · 2026-12-14 · 产品口径文档（数据模型 + 接口契约 + 验收清单）
> 决策背景：开发阶段数据先存浏览器，开发完整后切换到 Cloudflare D1。本文档是研发实现与切换验收的依据。
> 关联原型：`alien-video-prototype/`（14 页静态评审基线，v1.1 评审修订版）。
> **v1.1 修订（开发启动）**：图片/视频**不落地存储，只存返回的 URL**（浏览器与 D1 均存 URL），专用文件存储由用户后期提供。本条覆盖 v1.0 中「blob / IndexedDB / R2」相关口径；生成能力接入 fdai，AI 脚本接入鑫旺 Neko API，接口契约见第 10 节附录。

## 1. 决策记录与目标

### 1.1 决策记录

| 日期 | 决策 | 来源 |
|---|---|---|
| 2026-12-14 | 两阶段存储：开发期数据存浏览器，开发完整后切 D1 | 用户确认 |
| 2026-12-14 | `index.html`（驾驶舱）暂不加入口链接 | 用户确认（「先不加」） |
| 2026-12-14 | 先落本方案文档，研发照此实现 | 用户确认 |
| 2026-12-14 | **图片/视频不落地存储，只存返回 URL**；D1 同样存 URL；专用存储后期由用户提供 | 用户确认（覆盖 blob/R2 口径） |
| 2026-12-14 | 生成能力接 fdai（图片同步 / 视频 v1+v2 异步轮询 / 文件转存）；AI 脚本接鑫旺 Neko（OpenAI 兼容） | 用户确认 |
| 2026-12-14 | 鑫旺接口无 CORS（实测预检 403）：worker.js 增加 `/api/ai/chat` 纯转发路由，不存任何数据 | 实测结论 |
| 2026-12-14 | 原型目录保持静态评审基线；开发版另起目录 `video/` | 产品建议，待开发启动时确认 |
| 待定 | 文件资产云端方案默认 R2（D1 只存元数据）；R2 开通在切 D1 前确认 | 产品建议，不阻塞开发期 |

### 1.2 目标

- **开发期**：零后端依赖、单机可用；刷新 / 关闭浏览器数据不丢；随开随用。
- **切换期**：切到现有 Workers + D1 时，页面与用户流程**零改动**（只换存储适配器）。
- **迁移**：浏览器期数据通过「项目包导出 → 导入」无损进入 D1，不手工搬数据。

### 1.3 范围边界

- **本期做**：单用户项目数据的本地持久化、存储适配层、项目包导出 / 导入、D1 切换的表结构与 API 契约。
- **本期不做**：多用户 / 团队协作权限（沿用单口令 ACCESS_TOKEN）、跨设备实时同步（浏览器期）、成片合成 / 配音 / 字幕（永远在剪映完成，系统只产出素材包）。
- **不动**：`index.html`、`.assetsignore`、`alien-video-prototype/` 内 14 个原型页。

### 1.4 现有基础设施盘点（已就绪，直接复用）

| 设施 | 现状 | 复用方式 |
|---|---|---|
| Cloudflare Worker `xupppersonale` | `worker.js` 已上线，`/api/data` 服务驾驶舱 | 新增 `/api/alien/*` 路由，同一 Worker |
| D1 数据库 | `wrangler.toml` 已绑定 `DB`（database `xupppersonale`） | 新增 alien 专用表，与驾驶舱表共存 |
| 存储模式 | 分片 JSON（20 万字符/片）+ batch 原子写 + `base_rev` 乐观锁（409 冲突） | alien 项目文档沿用同一模式 |
| 访问控制 | Secret `ACCESS_TOKEN` + 请求头 `X-Access-Token` | 沿用同一口令 |
| R2 对象存储 | **未开通** | 切 D1 前确认开通（免费额度 10GB，存图片/视频文件） |

## 2. 总体架构：存储适配层

### 2.1 分层

```
页面层（video/，复制原型为视觉起点）
  我的项目 / 9 个流程页 / 3 个弹窗态
        │  只调用统一接口，不感知存储位置
        ▼
StorageAdapter（统一接口契约，见第 7 节）
        │
        ├─ BrowserAdapter（开发期）
        │    结构化数据 → localStorage（每项目一份 JSON 文档）
        │    文件资产   → IndexedDB（blob）
        │
        └─ D1Adapter（完整期）
             结构化数据 → /api/alien/data → D1（分片 JSON + 乐观锁）
             文件资产   → /api/alien/files → R2（D1 只存 fileKey）
```

### 2.2 目录建议

```
video/            开发版（原型 14 页复制为起点，逐步接真实数据）
  storage/
    adapter.js              接口定义 + STORAGE_MODE 选择器（唯一开关）
    browser-adapter.js      localStorage + IndexedDB 实现
    d1-adapter.js           /api/alien/* 实现（后期）
    schema.js               项目文档校验 / 状态机 / 版本迁移（两适配器共用）
```

### 2.3 硬性规则

1. **页面禁止直接触碰** `localStorage` / `IndexedDB` / `fetch('/api/...')`，一律经 StorageAdapter；这是「切 D1 零改 UI」的前提。
2. **文件一律 URL 引用（v1.1）**：项目文档只存 fdai 返回的 URL 与元数据；本地图仅以压缩 dataURL 作预览，不进 fdai 参考参数。
3. **切换只有一个开关**：`STORAGE_MODE = 'browser' | 'd1'`（存于 prefs），页面代码不出现 if 分支判断存储位置。
4. **校验逻辑放 schema.js 共用**：状态机推进 / 回退、语速校验、文档结构校验在两个适配器下行为一致。
5. 原型目录的「静态 DOM」规范只约束评审基线；开发版是真实应用，允许动态渲染，但视觉与交互以原型为准。

## 3. 数据模型：项目文档（ProjectDoc）

**每项目一份 JSON 文档**，与驾驶舱「每视频号一份文档」同构。文件只存 fileKey 引用。
示例即原型主项目 PRJ-20261214-001（6 镜头 4/4/6/5/6/5s = 30s，评审 4 合格 / S05 不合格 / S06 待评审）：

```jsonc
{
  "schemaVersion": 1,                      // 文档结构版本，导入/升级时做迁移
  "id": "PRJ-20261214-001",
  "name": "星际甄选 · 便携榨汁杯带货视频",
  "status": "video_ready",                 // 项目状态机，见第 4 节
  "archived": false,
  "createdAt": 1765689600000,
  "updatedAt": 1765713600000,              // 每次保存单调递增，多标签页冲突比对用
  "basics": {
    "ratio": "9:16", "platform": "视频号", "style": "科幻",
    "sellingPoints": "便携 / 长续航 / 易清洗", "durationTarget": 30
  },
  "script": {
    "text": "……", "source": "ai",          // ai | manual
    "compliance": {                        // 页面 2 合规结果
      "result": "pass",                    // pass | released(留痕放行) | blocked(高危拦截)
      "risks": [], "releasedBy": "", "releasedAt": 0, "note": ""
    },
    "speechRate": { "limit": 4.5, "maxActual": 4.2, "passed": true },  // 字/秒
    "snapshots": [                         // SCRIPT-SNAP：恢复不触发下游失效
      { "id": "SCRIPT-SNAP-1", "text": "……", "savedAt": 1765690000000 }
    ]
  },
  "character": {
    "id": "CHR-ZETA-001", "name": "泽塔",
    "profile": { "appearance": "……", "personality": "……" },
    "refImageKeys": { "front": "f_001_01", "half": "f_001_02", "side": "f_001_03" },
    "locked": true, "lockedAt": 1765692000000
  },
  "product": {
    "id": "PRD-JUICER-001", "name": "便携榨汁杯",
    "assets": [
      { "fileKey": "f_001_04", "role": "main",   // main 主图 | detail 细节 | cutout 透明底
        "cutout": { "status": "success", "provider": "fdai-api", "outputKey": "f_001_05" } }
    ],
    "selectedRefKeys": ["f_001_04", "f_001_05"]  // 页面 4 选定的参考图
  },
  "shots": [                               // 镜头级数据，S01…S06
    {
      "id": "S01", "seq": 1, "duration": 4,
      "dialogue": "……", "sceneDesc": "……", "note": "",
      "prompt": {
        "text": "……", "status": "confirmed",   // draft | generated | confirmed
        "snapshots": [ { "id": "PROMPT-SNAP-1", "text": "……", "savedAt": 0 } ]
      },
      "storyboard": { "status": "confirmed", "imageKey": "f_001_10", "attempts": 1 },
      "video": { "status": "success", "fileKey": "f_001_20", "version": 2,
                 "fdaiTaskId": "……", "attempts": 1, "durationActual": 4 },
      "review": {
        "result": "pass",                  // pass | fail | pending；切换视频版本后必须重置 pending
        "checklist": {                     // 五项全过才算合格（与页面 9 一致）
          "characterMatch": true,          // 角色与定妆图一致
          "productMatch": true,            // 产品外观与主参考一致
          "actionMatch": true,             // 动作符合提示词
          "subtitleSafe": true,            // 底部字幕安全区无遮挡
          "noViolation": true              // 画面无违规文字水印
        },
        "failReason": "", "note": ""
      }
    }
    // S05：review.result=fail，failReason="形象漂移，需重生成"；S06：result=pending
  ],
  "pilot": { "shotId": "S01", "status": "passed", "confirmedAt": 1765700000000 },
  "generation": { "concurrency": 2, "maxRetry": 2, "batchStatus": "done" },
  "export": {
    "lastExportAt": 0, "subsetShotIds": ["S01", "S02", "S03", "S04"],
    "missingShotsCsv": true,               // 子集导出自动附 missing_shots.csv
    "naming": "S01_SHOT-001_v2.mp4"        // 按序号命名规则
  }
}
```

### 3.1 关键字段规则

| 字段 | 规则 |
|---|---|
| `status` | 只能由 schema.js 状态机推进 / 回退，页面不得直接赋值 |
| `*.snapshots` | 追加快照不改原文档失效标记；「恢复上一版」= 用快照覆盖当前值，**不触发下游失效** |
| `review.result` | 视频 `version` 变化后强制重置为 `pending`（切换版本需重新评审） |
| `video.fileKey` | 指向本地 blob / R2 对象；fdai 返回的 URL 只在下载瞬间使用，不落库 |
| `pilot.status` | `passed` 才解锁批量生成（v1.1 试拍闸口）；角色档案变更后重置为 `pending` |
| 文档体积 | 纯文本目标 < 100KB / 项目，硬上限 2MB（超出拒绝保存并提示精简快照） |

### 3.2 文件资产模型（UrlRef，v1.1 修订）

- **只存 URL**：fdai 返回的图片 / 视频 URL 直接写入文档字段（`character.refImageUrls`、`shots[].storyboard.url`、`shots[].video.url` 等），不下载、不转 blob。
- **资产条目**：`{ id, url, source: 'upload'|'fdai'|'transfer', mime, createdAt, note }`；`url` 为 http(s) 链接或本地图压缩 dataURL。
- **本地上传图**：压缩为 ≤800px JPEG dataURL 存文档（仅预览用）；fdai 参考图只接受 http(s) URL，本地图可尝试「文件转存」换 URL，失败则提示改用 URL 粘贴。
- **缺失 / 失效语义**：URL 加载失败或 fdai 链接过期 → 标「链接失效」，提供「重新生成 / 文件转存刷新 / 重新粘贴 URL」，不阻塞其他镜头（与 missing_shots.csv 思路一致）。
- **专用存储**：用户后期提供专门的文件存储后，仅替换 URL 来源，文档结构不变。

## 4. 状态机、落点与回退规则（与原型 v1.1 一致）

### 4.1 项目状态 → 落点（「继续编辑」路由）

| 状态 | 推进条件 | 落点页 |
|---|---|---|
| `draft` | 项目创建成功 | 页面 2 脚本生成（高危拦截未放行时停留） |
| `script_ready` | 脚本合规通过 / 留痕放行并确认 | 页面 3 角色档案 |
| `character_ready` | 定妆图锁定 | 页面 4 产品资产 |
| `asset_ready` | ≥1 张产品参考图选定 | 页面 5 分镜编排；按镜头细分：`prompt_generated`→页面 6、`storyboard_success`→页面 7 |
| `storyboard_ready` | 全部分镜图确认 | 页面 8 视频生成（先弹试拍确认，S01 通过才解锁批量） |
| `video_generating` | 批量生成已启动 | 页面 8 进度视图（失败镜头单独重试，不阻塞其他） |
| `video_ready` | 全部镜头视频成功 | 页面 9 评审导出 |
| `reviewed` | 评审完成且素材包已导出 | 页面 9 只读态（查看 / 再导出） |

### 4.2 上游修改 → 状态回退与失效范围

| 修改保存点 | 状态回退至 | 失效范围 | 兜底 |
|---|---|---|---|
| 脚本（页面 2） | `script_ready` | 弹窗提示分镜配置不匹配；确认保存后**全部镜头**提示词 / 分镜图 / 视频失效 | SCRIPT-SNAP 快照恢复不触发失效 |
| 角色档案（页面 3） | `character_ready` | 仅绑定该角色的镜头分镜图 / 视频失效；试拍闸口重置 | 保存前二次确认影响面 |
| 产品资产（页面 4） | `asset_ready` | 引用被替换参考图的镜头失效 | 保存前二次确认影响面 |
| 提示词（页面 6） | 保持 `asset_ready` | 仅该镜头分镜图 / 视频失效 | PROMPT-SNAP 快照恢复不触发失效 |

**失效实现**：不物理删除文件，只把对应镜头的 `storyboard/video.status` 置回 `pending` 并保留旧 fileKey 供对比；重新生成成功后旧文件可清理。

### 4.3 项目级操作规则

| 操作 | 规则 |
|---|---|
| 删除 | 仅 `draft` 可删；二次确认；同时删除其 IndexedDB / R2 文件 |
| 归档 | `reviewed` 后可归档（`archived=true`），列表置灰只读 |
| 取消归档 | `archived=false`，恢复可编辑，状态保持 `reviewed` |
| 复制项目 | 新 id / 新 fileKey，内容与状态保留，`archived=false`，名称加「副本」 |
| 落点后回退 | 页内步骤条可回任意上游页；修改按 4.2 规则执行 |

## 5. 浏览器阶段实现口径（BrowserAdapter）

### 5.1 localStorage（只放结构化文本）

| Key | 内容 | 说明 |
|---|---|---|
| `alien:index` | `[{id, name, status, archived, updatedAt, progress}]` | 列表页只读索引，避免加载全部文档 |
| `alien:project:{id}` | ProjectDoc 完整 JSON | 每项目一条 |
| `alien:prefs` | `{ STORAGE_MODE, lastExportAt, schemaVersion }` | 全局偏好 |

- **写入顺序**：先写 `alien:project:{id}` 成功后再更新 `alien:index`；`updatedAt` 单调递增。
- **多标签页**：监听 `storage` 事件刷新列表；保存时比对 `updatedAt`，发现已被其他标签页更新则提示「数据已更新，请刷新后重试」（MVP 不做自动合并；D1 阶段由 base_rev/409 接管）。
- **容量策略**：localStorage 总预算按 4MB 控制（浏览器上限约 5MB，留余量）；达 80% 在列表页出黄色提示条，引导「导出项目包备份 + 归档/删除旧项目」；单文档 > 1MB 拒绝保存并提示精简快照。

### 5.2 文件资产（v1.1 修订：不落地，只存 URL）

- **不再使用 IndexedDB 存 blob**：fdai 返回的图片 / 视频 URL 直接写入项目文档；展示用 `<img src=url>` / `<video src=url>`。
- 本地上传的产品图压缩为 dataURL（≤800px JPEG）随文档存储，仅作预览；作为 fdai 参考图时必须是 http(s) URL。
- 删除项目即删除其文档与全部 URL 引用，无文件清理动作。

### 5.3 URL 时效风险与兜底（v1.1 修订）

- fdai / 转存链接可能有时效（如 `temp_1_del` 临时目录）：**接受该风险**（用户决策），产品兜底如下：
  - 图片 / 视频加载失败时标「链接失效」，提供「重新生成」与「文件转存刷新 URL」按钮；
  - 关键节点（导出素材包前）提示核对链接可用性；
  - 项目包导出含全部 URL，专用存储就绪后统一替换。
- 视频生成成功后立即把 URL 写入文档并保存，避免任务结果丢失（task_id 同时留存，可重查）。

### 5.4 持久化加固与备份提示

- 启动时调用 `navigator.storage.persist()` 申请持久存储（降低 Safari 等 7 天未访问被清退的风险）；用 `navigator.storage.estimate()` 在列表页展示用量。
- 关键节点（评审完成 / 归档前 / 容量 80%）提示「导出项目包备份」；浏览器清缓存 = 丢数据，这是浏览器阶段的固有边界，产品上以备份提示兜底。

## 6. D1 阶段：表结构与 API 契约（D1Adapter）

### 6.1 设计原则

复用驾驶舱已验证的模式：**分片 JSON 文档 + batch 原子写 + 乐观锁**，不做关系型拆表（项目文档本身就是聚合根，整存整取最简单、与浏览器阶段同构，迁移零转换）。

### 6.2 建表 SQL（追加到 schema.sql，worker 首次请求自动建表）

```sql
-- AI 带货视频工坊 · 项目文档（与驾驶舱 accounts/account_parts 同构，互不影响）
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  parts INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS project_parts (
  project_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  part TEXT NOT NULL,
  PRIMARY KEY (project_id, idx)
);
```

- 分片：`PART_SIZE = 200000` 字符/片（单片 UTF-8 约 600KB，低于 D1 单行 2MB 限制）；绑定参数写入，不占 SQL 语句 100KB 长度限制。
- **版本号键用 `meta.k = 'alien_rev'`**：与驾驶舱共用同一 D1 库和 meta 表，绝不能复用 `'rev'`，否则两个应用互相触发 409。
- 冗余列 `status / archived` 仅为列表查询加速，文档内容以分片 JSON 为准。

### 6.3 API 契约（同一 Worker，新增路由）

| 路由 | 方法 | 请求 | 响应 |
|---|---|---|---|
| `/api/alien/data` | GET | 头 `X-Access-Token` | `{ projects: { [id]: { name, status, archived, createdAt, updatedAt, doc } }, updated_at }` |
| `/api/alien/data` | PUT | `{ projects: {…}, base_rev }` | `{ ok: true, updated_at }`；版本不一致 `409 { code:'conflict', updated_at }` |
| `/api/alien/files` | POST | `?key=f_xxx`，body 为二进制，头带 token 与 `Content-Type` | `{ key, size }`（写 R2） |
| `/api/alien/files/{key}` | GET | 头带 token | 二进制流（读 R2） |

- 沿用驾驶舱约束：`MAX_BODY = 8MB`、项目数 ≤ 50、batch 计 1 次查询、错误详情只进 Workers Logs。
- PUT 为全量替换 + 乐观锁（与驾驶舱一致）；客户端冲突时拉取合并后重推，不静默覆盖。
- 鉴权失败 401 / 未配口令 503 / 未绑 D1 503，语义与 `/api/data` 相同。

### 6.4 文件资产（v1.1 修订：专用存储延后）

- **D1 只存 URL**（用户决策）：图片 / 视频实体不进 D1，也不进 R2；专用文件存储由用户后期提供。
- 届时迁移方式：批量「文件转存 / 上传专用存储 → 回写 URL」，文档结构不变，页面零改动。
- R2 方案保留为备选（若用户后续选择 R2，再按 v1.0 口径追加绑定）。

## 7. StorageAdapter 接口契约（两适配器共同实现）

### 7.1 接口定义

```js
/** 所有方法返回 Promise；页面只依赖本接口 */
StorageAdapter = {
  init(),                              // 打开 IndexedDB / 校验 schema / D1 模式拉取远端
  listProjects(),                      // → ProjectSummary[]（列表页数据源）
  loadProject(id),                     // → ProjectDoc | null（不存在返回 null）
  saveProject(doc),                    // 校验状态机/体积后写入；D1 模式内部带 base_rev
  deleteProject(id),                   // 仅 draft；连带删除文件
  duplicateProject(id, newName),       // → 新 ProjectDoc（新 id/新 fileKey，archived=false）
  setArchived(id, flag),               // 归档 / 取消归档
  saveFile(key, blob, meta),           // → FileRef；浏览器=IndexedDB，D1=R2
  loadFile(key),                       // → Blob | null（null=文件缺失，UI 标缺失可重生成）
  deleteFilesByProject(id),            // 删除项目时清理
  exportProject(id, { includeFiles }), // → Blob（.alienpkg.json，见 7.3）
  importProject(pkgBlob),              // → ProjectDoc（校验+冲突处理，见 7.3）
  status(),                            // → { mode, usage, quota, lastSyncAt, pendingSync }
}
```

### 7.2 错误语义（两适配器必须一致）

| 错误码 | 语义 | UI 行为 |
|---|---|---|
| `NOT_FOUND` | 项目 / 文件不存在 | 文件→标「缺失」可重生成；项目→回列表页 |
| `CONFLICT` | 版本冲突（多标签页 / D1 409） | 提示「数据已被更新，请刷新合并」，不静默覆盖 |
| `QUOTA_EXCEEDED` | 容量超限（localStorage 4MB 预算 / 单文档 2MB / D1 413） | 提示导出备份或精简快照 |
| `INVALID_DOC` | 状态机非法 / 结构校验失败 / 语速 > 4.5 字/秒 | 定位到具体字段，阻止保存 |
| `FILE_MISSING` | fdai 下载失败且重试耗尽 | 该镜头标缺失，不阻塞其他镜头 |

### 7.3 项目包格式（迁移载体，`.alienpkg.json`）

```jsonc
{
  "manifest": { "format": "alien-project-package", "version": 1,
                "app": "alien-video-studio", "exportedAt": 1765713600000 },
  "project": { /* 完整 ProjectDoc */ },
  "files": [                            // includeFiles=true 时携带
    { "key": "f_001_20", "mime": "video/mp4", "size": 5242880,
      "sha256": "…", "dataBase64": "…" }
  ]
}
```

- **两种导出模式**：含文件（完整备份 / 迁移用，体积大）；不含文件（轻量分享，导入后文件标缺失可重生成）。
- **导入规则**：校验 manifest.format / version → schema.js 校验文档 → id 已存在则自动换新 id 并提示；`sha256` 校验文件完整性；缺失文件不阻塞导入。
- **导出入口**：列表页卡片菜单 + 评审完成 / 归档前提示；**导入入口**：列表页「导入项目包」（原型已预留）。

## 8. 迁移方案与验收清单

### 8.1 浏览器 → D1 切换步骤

1. **备份**：列表页「全部导出」（含文件模式），逐项目生成 `.alienpkg.json`，本地留存。
2. **部署**：worker.js 增加 `/api/alien/*` 路由与自动建表；wrangler.toml 追加 R2 绑定；确认 ACCESS_TOKEN 已配置。
3. **导入**：切 `STORAGE_MODE='d1'`，逐个导入项目包；文件写 R2、文档写 D1。
4. **核对**：项目数量 / 状态 / 落点页 / 快照数量 / 评审结果与导出前一致；抽查 1 个项目走完「回退脚本→失效提示→快照恢复」全链路。
5. **启用**：确认无误后日常使用 D1 模式；列表页显示「已同步云端」。
6. **回滚预案**：本地 localStorage / IndexedDB 数据**保留 30 天不删**；D1 异常时切回 `STORAGE_MODE='browser'` 即可继续工作。

### 8.2 验收清单 · A 浏览器阶段

- [ ] 新建项目 → 保存草稿 → 关闭浏览器重开，项目在列表且状态为 `draft`
- [ ] 4 个不同状态项目并存，「继续编辑」落点与 4.1 表一致
- [ ] 脚本保存触发全下游失效提示；SCRIPT-SNAP 恢复**不**触发失效
- [ ] 角色档案变更仅绑定镜头失效，试拍闸口重置为待确认
- [ ] 上传产品图 / fdai 产物刷新后仍可显示（blob 持久化，非 URL）
- [ ] 视频版本切换后评审结果强制重置为待评审
- [ ] 子集导出包含 missing_shots.csv；命名符合 `S01_SHOT-001_v2.mp4` 规则
- [ ] 导出（含文件）→ 删除项目 → 导入，数据与文件无损还原
- [ ] 删除仅对 draft 开放且有二次确认；归档项目只读，取消归档恢复可编辑
- [ ] localStorage 达 80% 预算出提示；单文档 > 1MB 拒绝保存并说明原因

### 8.3 验收清单 · B 切换一致性

- [ ] 同一套页面操作（新建/保存/落点/回退/导出）在 browser 与 d1 两模式下行为一致
- [ ] 项目包导入 D1 后，状态 / 落点 / 快照 / 评审结果与导出前一致
- [ ] 两设备同时编辑：后提交方收到 CONFLICT 提示，先拉取合并再重推，无静默覆盖
- [ ] `alien_rev` 与驾驶舱 `rev` 互不影响（驾驶舱同步不触发 alien 409，反之亦然）
- [ ] 文件在 R2 可读写；D1 中无任何 base64 文件内容
- [ ] 切回 browser 模式后本地数据仍可用（30 天回滚窗口）

### 8.4 验收清单 · C 边界与异常

- [ ] fdai URL 过期 / 下载失败：重试 ≤2 次后标「文件缺失」，不阻塞其他镜头
- [ ] 语速 > 4.5 字/秒：保存被拦截并定位字段
- [ ] 高危合规拦截未放行：状态停留 draft，落点仍为页面 2
- [ ] 试拍未通过：批量生成入口锁定，仅允许 S01 重生成
- [ ] 导入非法 / 旧版本项目包：明确报错，不产生半截项目
- [ ] 清浏览器缓存后：列表为空属预期，引导用项目包恢复（备份提示已前置）

## 9. 风险、延期项与开发接线顺序

### 9.1 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 浏览器期单设备有效，清缓存丢数据 | 高 | 关键节点提示导出项目包；`storage.persist()` 加固 |
| Safari 等 7 天未访问可能清退存储 | 中 | persist() + 定期导出备份提示 |
| localStorage 约 5MB 上限 | 中 | 只存文本；4MB 预算 + 80% 预警；文件一律 IndexedDB |
| fdai 产物 URL 时效 | 高 | 生成后立即下载存 blob，禁止只存 URL |
| D1 单行 2MB / 视频体积大 | 高 | 分片 JSON；文件进 R2 不进 D1（硬规则） |
| 与驾驶舱共用 D1 库 | 中 | 表名隔离 + `alien_rev` 独立版本键 |
| 多标签页并发写 | 低 | MVP 最后写入 wins + updatedAt 提示；D1 期 base_rev/409 |
| fdai 时长档位 / 分辨率 / 参考强度能力未确认 | 中 | 沿用 v1.1「待确认」标注，接入时实测回填 |

### 9.2 延期项（明确不在本期）

- 多用户 / 权限体系、跨设备实时协同（D1 期仅单口令 + 乐观锁）。
- R2 开通与文件上云（切 D1 前确认，不阻塞浏览器期开发）。
- `index.html` 驾驶舱入口链接（用户后续决定）。
- 成片合成 / 配音 / 字幕（永久边界：剪映完成）。

### 9.3 开发接线顺序（里程碑）

| 里程碑 | 内容 | 验收锚点 |
|---|---|---|
| M1 | storage/ 三件套 + 我的项目 + 页面 1：新建 / 草稿 / 列表 / 导入导出 | 8.2 前 2 项 + 导出导入往返 |
| M2 | 页面 2/3/4 接线：脚本合规 + 快照、角色锁定、产品资产 | 8.2 失效与快照项 |
| M3 | 页面 5/6/7 接线：分镜编排、提示词快照、fdai 分镜图 | 8.4 语速 / 缺失项 |
| M4 | 页面 8/9 接线：试拍闸口、批量生成、评审、子集导出 | 8.2 评审 / 导出项 + 8.4 闸口项 |
| M5 | D1Adapter + worker 路由 + R2 + 迁移 | 8.3 全部 |

> M1–M4 全程浏览器存储，M5 才动云端；每个里程碑结束跑对应验收清单，避免「开发完整才发现存储返工」。

## 10. 接口附录（v1.1 实测口径，2026-12-14）

### 10.1 fdai（Base：`https://apinocf.fdai.xyz`，鉴权 `Authorization: Bearer <fdai Key>`）

| 能力 | 方法 / 路径 | 请求要点 | 响应 |
|---|---|---|---|
| 图片生成（同步） | POST `/v1/images/generations` | `{prompt, model, size:"9:16"等比例, image:[参考图URL], output_format?}`；model 如 `nano_banana_pro`；**必须用 apinocf 域名，否则 524 超时** | `{data:[{url, b64_json}], created}`，取 `data[0].url` |
| 视频 v2（异步，默认） | POST `/v1/videos` | `{model, prompt, images:[URL≤9图3视频3音频], duration:4-15, aspect_ratio:"16:9/9:16/1:1/4:3/3:4/21:9"}`；prompt 用 `@图片1/@音频1` 引用素材；model 如 `video1-pro-720p`、`seedance-2-0` | `{task_id, status:"pending"}` |
| 视频 v1（仅 veo/omni） | POST `/v1/videos` | `{prompt, model:"veo_3_1-fast"等, input_reference:"url1|url2", size}` | `{task_id, status:"pending"}` |
| 任务查询 | GET `/v1/videos/{task_id}` | 轮询（建议 5s） | `{id, object, model, status, progress, created_at, size, …}`；完成时从响应中提取视频 URL（字段名以实测为准，客户端做兼容解析） |
| 文件转存 | POST `/v1/chat/completions` | `{model:"file-transfer-temp", messages:[{role:"user",content:<URL>}], channel:1/2/3}` | `choices[0].message.content` = 新 URL（临时目录，可能有时效） |
| 令牌额度 | GET `/api/usage/token/` | Bearer 鉴权 | 额度 JSON（设置页展示） |

- 错误码：`INVALID_MODEL / INVALID_DURATION / MEDIA_LIMIT / INVALID_TOKEN / INSUFFICIENT_BALANCE / RATE_LIMIT(429)`，UI 需转成中文提示。
- CORS：fdai 预检实测全开（`Access-Control-Allow-Origin: *`），浏览器可直连。
- 模型名规则：名称中数字 = 入参限制（如 903 = 9 图 3 音频）；含 fg = 峰谷价；含 zr = 可真人。

### 10.2 AI 脚本（鑫旺 Neko，OpenAI 兼容）

- 直连 Base：`https://api.790053500.com/v1/chat/completions`，`Authorization: Bearer <鑫旺 Key>`，`{model, messages, stream:false}`；Key 在 `790053500.com/keys` 创建，模型 ID 以模型广场为准（设置页可配）。
- **CORS 实测不支持**（OPTIONS 403）：浏览器直连会被预检拦截。方案：现有 `worker.js` 增加 `POST /api/ai/chat` 纯转发路由（转发 Authorization + body 到鑫旺，附 CORS 头，**不存任何数据**），校验现有 `X-Access-Token`。应用部署在同一 Worker 时用相对路径，本地开发填部署后的 Worker 地址。
- 备选：AI 提供方也可切「fdai 直连」（fdai 同为 new-api 网关，CORS 全开）或任意自定义 OpenAI 兼容地址。
- AI 仅辅助：脚本生成 / 分镜拆分 / 提示词润色；全部支持手动录入，AI 不可用不阻塞主流程。

### 10.3 开发版目录

`video/`：11 个页面（项目列表 / 新建 / 脚本 / 角色 / 产品 / 分镜 / 提示词 / 分镜图 / 视频 / 评审导出 / 设置）+ `assets/core.js`（存储与状态机）/ `assets/api.js`（fdai 与 AI 客户端）/ `assets/ui.js`（公共组件）。原型目录不动。

