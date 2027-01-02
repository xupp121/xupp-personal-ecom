/* core.js — AI 视频工坊
 * 存储层：online-only —— 业务数据全部存 Cloudflare D1，浏览器零业务数据持久化（项目保存点击立即返回、后台落库，失败自动重试＋关页 keepalive 兜底；读走页面会话级内存缓存，同键同页只查一次，刷新重拉最新）
 * 口径：图片/视频生成成功后自动转存 R2（经 Worker），D1 只存永久 URL；
 *       未启用云端时退化为只存返回 URL（临时链接），转存失败保留原 URL 可一键补转存
 */
'use strict';

const STATES = ['draft', 'script_ready', 'character_ready', 'asset_ready', 'storyboard_ready', 'video_generating', 'video_ready', 'reviewed'];
const STATE_META = {
  draft: { label: '草稿', cls: 'bg-slate-100 text-slate-600' },
  script_ready: { label: '脚本就绪', cls: 'bg-violet-50 text-violet-700' },
  character_ready: { label: '角色就绪', cls: 'bg-indigo-50 text-indigo-700' },
  asset_ready: { label: '资产就绪', cls: 'bg-emerald-50 text-emerald-700' },
  storyboard_ready: { label: '分镜就绪', cls: 'bg-sky-50 text-sky-700' },
  video_generating: { label: '视频生成中', cls: 'bg-amber-50 text-amber-700' },
  video_ready: { label: '视频就绪', cls: 'bg-emerald-50 text-emerald-700' },
  reviewed: { label: '已评审', cls: 'bg-slate-100 text-slate-600' }
};
const LANDING = {
  draft: 'script.html', script_ready: 'character.html',
  character_ready: 'product.html', asset_ready: 'shots.html',
  storyboard_ready: 'video.html', video_generating: 'video.html',
  video_ready: 'review.html', reviewed: 'review.html'
};
const STEPS = [
  { n: 1, short: '项目基础', href: 'setup.html' },
  { n: 2, short: '脚本合规', href: 'script.html' },
  { n: 3, short: '角色档案', href: 'character.html' },
  { n: 4, short: '产品资产', href: 'product.html' },
  { n: 5, short: '分镜编排', href: 'shots.html' },
  { n: 6, short: '提示词', href: 'prompt.html' },
  { n: 7, short: '分镜图', href: 'storyboard.html' },
  { n: 8, short: '视频生成', href: 'video.html' },
  { n: 9, short: '评审导出', href: 'review.html' }
];
const CHECKLIST = [
  { key: 'characterMatch', label: '角色与定妆图一致' },
  { key: 'productMatch', label: '产品外观与主参考一致' },
  { key: 'actionMatch', label: '动作符合提示词' },
  { key: 'subtitleSafe', label: '底部字幕安全区无遮挡' },
  { key: 'noViolation', label: '画面无违规文字水印' }
];
const RATIOS = ['9:16', '16:9', '1:1', '4:3', '3:4', '21:9'];
const PLATFORMS = ['视频号', '抖音', '快手', '小红书', 'B站'];
/* 视频模式：character 角色出镜（默认，主播/角色对话或口播带货）；
 * process 过程展示（无人出镜、允许手部操作，原材料→制作过程→成品全流程展示 + 旁白带货，只需产品图）；
 * knowledge 科普流量（角色出镜讲科普做流量、不卖货，无需产品图，第 4 步跳过） */
const VIDEO_MODES = [
  { key: 'character', label: '角色出镜', desc: '主播 / 角色出镜口播或对话带货，需要角色档案与定妆图（第 3 步）' },
  { key: 'process', label: '过程展示', desc: '无人出镜（允许手部操作），原材料 → 制作过程 → 成品全流程展示 + 旁白带货，只需产品图，第 3 步可跳过' },
  { key: 'knowledge', label: '科普流量', desc: '角色出镜讲科普 / 知识做流量，不卖货、无需产品图，第 4 步跳过；需要角色档案与定妆图（第 3 步）' }
];
/* 商品过程模式三阶段：产品资产与镜头按阶段打标；原材料 / 制作过程阶段图按镜头下发为阶段参考图 */
const PRODUCT_STAGES = [
  { key: 'material', label: '原材料' },
  { key: 'process', label: '制作过程' },
  { key: 'product', label: '成品展示' }
];
/* 内置风格明细：注入选题/脚本/定妆/三视图/产品图/分镜/视频等提示词，统一整条链路的画面语言 */
const STYLE_DEFAULTS = [
  { name: '科幻', desc: '未来科幻电影质感：冷色调金属与玻璃材质，全息界面与霓虹光效，硬朗轮廓光，空间纵深强，画面干净锐利，避免复古与魔法元素' },
  { name: '简约', desc: '极简现代风格：大面积留白与纯色背景，低饱和配色，柔和均匀光线，构图干净克制，材质细腻，无多余装饰与杂物' },
  { name: '写实', desc: '真人写实电影风格：真实人体比例与皮肤质感，真实服装材质纹理，自然柔和光影，精细面部结构，高清细节，避免卡通化与过度磨皮' },
  { name: '赛博朋克', desc: '赛博朋克都市夜景：霓虹紫青撞色，雨夜湿地反光，全息广告与机械义体元素，高对比暗调，体积光与烟雾氛围，电影级颗粒感' },
  { name: '萌系', desc: '可爱萌系风格：圆润柔和造型，明亮糖果色，大眼睛Q版比例，柔软材质与毛绒质感，光线明快均匀，氛围轻松治愈，避免写实恐怖元素' }
];
const STYLES = STYLE_DEFAULTS.map(d => d.name);
/* 配音 skill 内置音色种子：首次使用迁入音色库（prefs.voices，随 D1 同步），之后以库为准可增删改；
 * 音色身份归角色/旁白，情绪归镜头，环境音归场景；组装提示词时按镜头裁剪拼装（情绪只取 1 个、一镜一说话人） */
const VOICE_DEFAULTS = [
  { name: '沉稳男声', desc: '中年男性，低沉醇厚烟嗓，轻微磁性，语速中等偏慢，冷静克制，叙事感强，平缓讲述故事，轻微换气，情绪内敛，不夸张' },
  { name: '少年男声', desc: '18岁少年男声，清澈明亮，干净有朝气，语速稍快，情绪饱满，自然对话感，轻微少年沙哑，真实说话感，无朗读腔' },
  { name: '温柔女声', desc: '青年女声，柔和温润，音色清甜不尖，语速舒缓，轻声叙述，共情力强，呼吸自然，像耳边低语' },
  { name: '御姐女声', desc: '28岁御姐女声，冷感磁性，低沉干练，语速平稳，语气冷静疏离，台词有力，咬字清晰，情绪克制，气场强' },
  { name: '长辈女声', desc: '50岁中年女性，生活化嗓音，略带沙哑，语速自然，口语化，像普通人聊天，情绪真实，有叹气停顿，不刻意美化' },
  { name: '讲师男声', desc: '青年男性，清爽干练，咬字清晰，语速偏快，自信笃定，有节奏感，重点词句轻微加重，自然口播，无背诵感' },
  { name: '知性女声', desc: '青年女声，温和知性，音色干净，语速适中，条理清晰，亲切对话感，不亢奋，稳定人声' },
  { name: '搞怪男声', desc: '青年男声，活泼搞怪，音调起伏大，节奏灵活多变，夸张但不刺耳，生活化唠嗒，喜剧感' }
];
/* 通用基础模板：所有配音都套用，保证真实口语感、去 AI 电音；不压制场景声（环境音/动作音效由声音设计另行要求） */
const VOICE_BASE = '人声干净，无杂音，无喷麦，立体声，自然呼吸感，轻微停顿，偶尔轻微换气，真实口语，不是朗读，不生硬，无机械AI音，采样率48000Hz，清晰人声';
/* 音频负面词：防止 AI 电音、机械音、朗读腔；只禁与画面无关的突兀音效，不禁正常动作/场景音效 */
const VOICE_NEG = '机械音，AI电子音，生硬朗读，断句错误，喷麦，杂音，电流噪音，回声过大，音调忽高忽低，唱歌，与画面无关的突兀音效，尖锐刺耳，语速忽快忽慢，机器人合成感';
/* 音色「声音基础设计」滑杆刻度：null = 未启用（不参与明细合成）；启用后取值自动写入音色明细提示词 */
const VOICE_DESIGN_SCALES = {
  pitch: { label: '音区位置', options: ['偏低', '中低', '中', '中高', '偏高'], phrase: v => '音区' + v },
  timbre: { label: '音质倾向', options: ['清亮', '柔和', '暗哑', '厚实', '轻薄'], phrase: v => '音质' + v },
  resonance: { label: '共鸣结构', options: ['鼻腔', '口腔', '胸腔', '混合'], phrase: v => v + '共鸣为主' },
  articulation: { label: '咬字方式', options: ['松弛', '自然', '清晰', '颗粒感'], phrase: v => '咬字' + v },
  accent: { label: '口音倾向', options: ['无明显口音', '轻微地域感', '明显口音'], phrase: v => v }
};
/* 动作音效模板：画面可见动作与物体交互的同步真实音效，音量低于人声但清晰可辨 */
const SFX_BASE = '动作音效：画面中每个可见动作与物体交互都配时间点严格同步的真实音效，按实际画面匹配（如脚步与衣物摩擦、拿取/放下/轻放碰撞、开合瓶盖与撕开包装、倾倒液体与搅拌、切割揉捏、擦拭按压、开关门窗），材质声真实可辨（玻璃/陶瓷/金属/木料/液体/织物各不相同），音量低于人声但清晰可辨，不添加画面外音源';
/* 情绪台词库：每镜只选 1 个核心情绪，多了 AI 声音容易崩坏 */
const EMOTION_DEFAULTS = [
  { name: '愤怒', desc: '嗓音紧绷，语速加快，语气激动压抑，短促停顿，真实怒吼，不破音' },
  { name: '哭泣委屈', desc: '带哭腔，声音轻微颤抖，断断续续，低声哽咽，自然抽泣声，不刺耳尖叫' },
  { name: '惊恐慌张', desc: '语速急促，声音发颤，紧张慌乱，呼吸加重' },
  { name: '冷笑不屑', desc: '语速缓慢，语调轻挑，冷淡嘲讽，简短有力' },
  { name: '疲惫绝望', desc: '沙哑无力，语速缓慢，低沉虚弱，气息不稳' },
  { name: '激昂热血', desc: '情绪激昂饱满，语速稍快，语气坚定有力，真实爆发感，不破音' }
];
/* 环境音库：按画面描述关键词自动匹配，镜头可手动覆盖；音量一律低于人声 */
const AMBIENT_DEFAULTS = [
  { key: '悬疑', match: /悬疑|恐怖|惊悚|阴森|地下室|审讯/, desc: '低沉微弱环境底噪，远处轻微风声，安静房间' },
  { key: '室内家庭', match: /室内|客厅|房间|厨房|卧室|家里|家中|办公室|店内|店铺|美妆店/, desc: '室内真实环境底噪，轻微生活气息（器物轻响、远处动静），自然持续' },
  { key: '室外街头', match: /街头|街道|室外|户外|马路|集市|广场|路边/, desc: '远处模糊车流声，轻微风声，人声清晰突出' },
  { key: '古风山林', match: /山林|林间|古风|竹林|溪|山间|庭院|古代/, desc: '林间风声，鸟叫，溪水微弱流动声，音量低' }
];
const AMBIENT_FALLBACK = '贴合画面场景的真实环境底噪，自然持续';
/* fdai 内置视频模型（种子目录）：计费与约束按官方备注；maxImages 0 = 未注明；maxAudios 0 = 不支持音频
 * 实际生效目录存 prefs.videoModels，可在设置页「模型管理」增删改 */
const VIDEO_MODELS_DEFAULT = [
  { id: 'grok_video_1.0-720p-15s', price: 0.75, billing: 'call', minDuration: 4, maxDuration: 10, maxImages: 0, maxAudios: 0, requiresImage: false, note: 'Grok 1.0 · 720p：单图15s、多图10s，实际只出10秒；本系统带参考图，按 10s 上限' },
  { id: 'grok_video_1.5-720p-15s', price: 1.3, billing: 'call', minDuration: 4, maxDuration: 15, maxImages: 5, maxAudios: 0, requiresImage: true, note: 'Grok 1.5 · 720p：仅图生视频，最多 5 张参考图（grok-video2 分组只能参考 1 张）' },
  { id: 'grok_video_1.5-720p-fast-15s', price: 0.9, billing: 'call', minDuration: 4, maxDuration: 15, maxImages: 7, maxAudios: 0, requiresImage: false, note: 'Grok 1.5 fast · 720p：文生视频 / 图生视频，最多 7 张参考图' },
  { id: 'happywan-720p', price: 0.2741, billing: 'second', minDuration: 4, maxDuration: 45, maxImages: 50, maxAudios: 10, requiresImage: false, note: 'happywan · 720p：普通分组 2-45s / 官分组 4-45s，50图10视频10音频；按秒计费' },
  { id: 'kling4.0', price: 1.3, billing: 'call', minDuration: 4, maxDuration: 10, maxImages: 10, maxAudios: 0, requiresImage: false, note: '可灵 4.0 · 720p：4-10s，10 图' },
  { id: 'minimax_h3_flash-fg-903-768p', price: 0.049, billing: 'second', minDuration: 4, maxDuration: 15, maxImages: 9, maxAudios: 3, requiresImage: false, note: 'MiniMax H3 原生快速版 · 768p：峰谷价，9图3音频；时长未注明，暂按 4-15s，以 API 为准' },
  { id: 'minimax_h3-903-768p', price: 0.12, billing: 'second', minDuration: 4, maxDuration: 15, maxImages: 9, maxAudios: 3, requiresImage: false, note: 'MiniMax H3 漫剧电商优化版 · 768p：9图3视频3音频；按秒计费；时长未注明，暂按 4-15s，以 API 为准' }
];
const HIGH_RISK_WORDS = ['治愈', '根治', '包治', '抗癌', '防癌', '降血压', '降血糖', '治疗', '疗效', '消炎', '杀菌', '减肥', '丰胸', '壮阳', '国家级', '最高级', '最佳', '最好', '第一', '顶级', '绝对', '永久', '神效', '立竿见影', '无副作用', '官方指定', '特供', '专供', '100%有效', '稳赚', '暴富'];

const DEFAULT_PREFS = {
  imgProfiles: [], activeImgProfile: '',
  videoProfiles: [],
  aiProfiles: [], activeAiProfile: '',
  shotAiProfiles: [], activeShotAiProfile: '',
  styles: [], videoModels: [], voices: [], characters: []
};
/* 每次返回全新默认对象：避免浅拷贝共享数组被 save* 方法原地 push 污染（否则清空数据后会残留幽灵配置） */
function freshPrefs() {
  const o = {};
  Object.keys(DEFAULT_PREFS).forEach(k => { o[k] = Array.isArray(DEFAULT_PREFS[k]) ? DEFAULT_PREFS[k].slice() : DEFAULT_PREFS[k]; });
  return o;
}

/* ========== 云端存储（Cloudflare D1）：online-only ==========
 * 口径（用户 2026-12-22 指定）：业务数据全部存 D1，浏览器不保留任何业务数据。
 * 提速（用户 2026-12-23 确认）：页面会话级内存读缓存——同一页内同键只查一次 D1，写成功同步更新缓存；
 * D1 仍是唯一数据源，刷新/换页即重拉最新，缓存不落 localStorage。
 * 1) 读走 NB.get（内存命中 0 网络）；项目保存走 SaveQ 乐观写入：点击立即返回、后台异步落库，
 *    瞬时失败自动重试、关页 fetch keepalive 兜底；跨页陈旧写回守卫由 Worker 条件写入执行（expectUpdatedAt/guard，陈旧 409）；
 * 2) localStorage 仅保留非业务数据：alien:cloud 连接配置（服务端拒收该键）、登录口令、诊断日志；
 * 3) 图片/视频仍只存 URL；断网时读失败，写保留内存队列自动重试，无离线持久化兜底。
 */
const CLOUD_KEY = 'alien:cloud';
function cloudCfg() {
  try {
    const c = JSON.parse(localStorage.getItem(CLOUD_KEY) || '{}') || {};
    return { enabled: !!c.enabled, workerUrl: String(c.workerUrl || ''), token: String(c.token || ''), lastSyncAt: Number(c.lastSyncAt) || 0, mediaBase: String(c.mediaBase || ''), mediaTrash: Array.isArray(c.mediaTrash) ? c.mediaTrash : [], mediaUsage: (c.mediaUsage && typeof c.mediaUsage === 'object') ? c.mediaUsage : null, dirty: (c.dirty && typeof c.dirty === 'object') ? c.dirty : {} };
  } catch (e) { return { enabled: false, workerUrl: '', token: '', lastSyncAt: 0, mediaBase: '', mediaTrash: [], mediaUsage: null, dirty: {} }; }
}
function saveCloudCfg(c) {
  /* 连接目标或口令变更（换 Worker / 重新登录 / 停用）：内存缓存立即作废，防止读到旧账号数据 */
  try {
    const prev = JSON.parse(localStorage.getItem(CLOUD_KEY) || '{}') || {};
    if (!!prev.enabled !== !!c.enabled || String(prev.workerUrl || '') !== String(c.workerUrl || '') || String(prev.token || '') !== String(c.token || '')) { NB.clearCache(); SaveQ.reset(); }
  } catch (e) { /* 旧配置损坏按变更处理 */ try { NB.clearCache(); SaveQ.reset(); } catch (e2) {} }
  localStorage.setItem(CLOUD_KEY, JSON.stringify(c));
}
function cloudBase(cfg) { return String((cfg || cloudCfg()).workerUrl || '').replace(/\/+$/, ''); }
function cloudHeaders(cfg, hasBody) { const h = { 'X-Access-Token': (cfg || cloudCfg()).token || '' }; if (hasBody) h['Content-Type'] = 'application/json'; return h; }
function cloudErrText(status, text) { try { const j = JSON.parse(text); if (j && j.error) return j.error; } catch (e) { /* 非 JSON 错误体 */ } return 'HTTP ' + status; }
/* 收集云端全部业务数据（不含连接配置），供一键迁移 / 全量备份 */
function collectLocalItems() {
  try { return NB.all().filter(it => it.key !== CLOUD_KEY && it.key !== 'alien:modelog' && it.key !== 'alien:test-status'); }
  catch (e) { return []; }
}
/* online-only 下云端即事实源，无需用云端覆盖本地缓存（保留空函数兼容调用点） */
function applyCloudItems(items) { /* 业务数据不落浏览器，无需覆盖 */ }
/* 云端故障留痕：online-only 下仅写本机诊断日志（不上传，避免失败→记日志→再写云端的死循环） */
function cloudNoteError(scope, message, extra) {
  try {
    const list = JSON.parse(localStorage.getItem('alien:errlog') || '[]');
    const page = (typeof location !== 'undefined' && location.pathname || '').split('/').pop() || '';
    list.push({ at: Date.now(), page, scope: String(scope || ''), message: String(message || '').slice(0, 500), extra: extra ? String(extra).slice(0, 300) : '' });
    localStorage.setItem('alien:errlog', JSON.stringify(list.slice(-50))); // 错误日志属本机诊断，不上传
  } catch (e) { /* 日志失败不影响主流程 */ }
}
const Cloud = {
  async req(method, path, body, cfg) {
    cfg = cfg || cloudCfg();
    const base = cloudBase(cfg);
    if (!base) throw new Error('请先登录驾驶舱');
    const res = await fetch(base + path, { method, headers: cloudHeaders(cfg, body != null), body: body != null ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (!res.ok) throw new Error(cloudErrText(res.status, text));
    try { return JSON.parse(text); } catch (e) { throw new Error('云端返回格式异常'); }
  },
  health(cfg) { return this.req('GET', '/api/health', null, cfg); },
  mediaUsage(cfg) { return this.req('GET', '/api/media/stats', null, cfg); },
  pullAll(cfg) { return this.req('GET', '/api/kv?prefix=' + encodeURIComponent('alien:'), null, cfg); },
  async bulk(items, cfg) {
    for (let i = 0; i < items.length; i += 100) await this.req('POST', '/api/kv/bulk', { items: items.slice(i, i + 100) }, cfg);
    return { ok: true, count: items.length };
  }
};
/* 在线存储写入层：core / 页面所有业务写入统一走这里（alien:cloud 除外）。
 * 无守卫单键写（设置页 prefs / index 等配置）走乐观写入：先更新页内缓存立即返回，SaveQ 后台落库 +
 * 瞬时失败退避重试 + 关页 fetch keepalive 兜底（与项目保存同一队列）；带陈旧守卫的条件写保持同步立即落库。 */
const Store = {
  set(key, value, expectUpdatedAt) {
    if (key === CLOUD_KEY) { saveCloudCfg(JSON.parse(value)); return; }
    if (expectUpdatedAt != null) { NB.set(key, value, expectUpdatedAt); } // 条件写（陈旧守卫）：同步立即落库
    else { NB._applyCached([{ key, value }]); SaveQ.enqueueKey(key, value); } // 乐观写入：秒回 + 后台落库
    this._touchSyncInfo();
  },
  setMany(items, guard) { NB.setMany(items, guard); this._touchSyncInfo(); },
  del(key) { if (key === CLOUD_KEY) return; NB.del(key); this._touchSyncInfo(); },
  _touchSyncInfo() {
    try { const c = cloudCfg(); c.lastSyncAt = Date.now(); saveCloudCfg(c); } catch (e) {}
    if (typeof UI !== 'undefined' && UI.refreshStorageChip) UI.refreshStorageChip();
  },
  pendingCount() { return SaveQ.pendingCount(); },
  async flush() { await SaveQ.flush(); },      // 异步补传待落库写入（切后台 / 清理前调用）
  flushSync() { SaveQ.flushSync(); },          // 页面存活时的同步落库（删除项目前等，pagehide 阶段自动转 keepalive）
  flushKeepalive() { SaveQ.flushKeepalive(); } // 关页兜底：fetch keepalive，超限报文走预压缩通道（Chrome 已禁止 pagehide 同步 XHR）
};
/* 同步请求：仅用于页面存活期间的业务读写原语（业务写入一律异步，不阻塞交互）；
 * pagehide 阶段严禁调用（Chrome 已废弃卸载阶段同步 XHR，见 chromestatus 4664843055398912） */
function cloudSyncRequest(method, path, body) {
  const cfg = cloudCfg();
  const base = cloudBase(cfg);
  if (!base) throw new Error('请先登录驾驶舱');
  const xhr = new XMLHttpRequest();
  xhr.open(method, base + path, false);
  const h = cloudHeaders(cfg, body != null);
  Object.keys(h).forEach(k => xhr.setRequestHeader(k, h[k]));
  xhr.send(body != null ? JSON.stringify(body) : null);
  if (xhr.status < 200 || xhr.status >= 300) { const e = new Error(cloudErrText(xhr.status, xhr.responseText)); e.httpStatus = xhr.status; throw e; }
  return JSON.parse(xhr.responseText);
}
/* ========== 偏好会话缓存（SC）：仅 alien:prefs（含 135kB 音色库等近静态配置） ==========
 * 诉求（用户 2026-12-25）：音色库基本不改，初始化加载一次进内存，后续换页全拿内存，编辑时刷新最新。
 * 机制：标签页会话级 sessionStorage（换页复用、关标签自动清，非永久本地持久化）。
 * - 首次读到 prefs（warm/getFresh/set/setMany 成功）→ 连同服务端版本号 updated_at 存入会话缓存；
 * - 后续页面启动直接注入页内缓存，首屏零 prefs 网络往返；
 * - 编辑写穿：乐观写入更新值、保留最近服务端版本号；服务端确认写入更新值+版本号；
 * - 每次启动后台异步条件校验（?v=版本号）：304=未变（仅几十字节，不阻塞）；200=云端已更新→采纳最新，
 *   值确有变化时 guarded 刷新一次让下拉/列表重渲染。跨标签/跨设备编辑最迟下次启动即同步。
 * 项目文档不缓存，仍每次实时查 D1（实时语义不变）。sessionStorage 不可用时静默回退原有网络读。 */
const SC = {
  KEY: 'alien:sc:prefs',
  FLAG: 'alien:sc:reloaded',
  PREFS: 'alien:prefs',
  _read() { try { return JSON.parse(sessionStorage.getItem(this.KEY) || 'null'); } catch (e) { return null; } },
  get() { const o = this._read(); return (o && typeof o.v === 'string') ? o : null; },
  /* updatedAt 传值=服务端确认版本；省略(undefined)=保留既有版本（乐观写入用）；null 视为未知 */
  put(key, value, updatedAt) {
    if (key !== this.PREFS) return;
    try {
      if (typeof value !== 'string') { sessionStorage.removeItem(this.KEY); return; }
      const prev = this._read() || {};
      const t = (updatedAt != null) ? updatedAt : (prev.t != null ? prev.t : null);
      sessionStorage.setItem(this.KEY, JSON.stringify({ v: value, t: t, at: Date.now() }));
    } catch (e) { /* 配额/隐私模式：回退网络读 */ }
  },
  remove() { try { sessionStorage.removeItem(this.KEY); } catch (e) {} },
  clearFlag() { try { sessionStorage.removeItem(this.FLAG); } catch (e) {} },
  /* 启动后台校验：不阻塞首屏；304 静默，200 采纳最新并在值变化时刷新一次（FLAG 防循环） */
  revalidate() {
    const sc = this.get(); if (!sc) return;
    const cfg = cloudCfg(); if (!cfg.enabled) return;
    const url = cloudBase(cfg) + '/api/kv?key=' + encodeURIComponent(this.PREFS) + (sc.t != null ? '&v=' + encodeURIComponent(sc.t) : '');
    fetch(url, { headers: cloudHeaders(cfg, false), cache: 'no-store' })
      .then(r => { if (r.status === 304) return null; if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(data => {
        if (!data) return; // 304：未变
        const v = (data.value != null) ? data.value : null;
        const cur = NB._cache.get(this.PREFS);
        if (v == null) { this.remove(); NB._cache.set(this.PREFS, null); return; }
        this.put(this.PREFS, v, data.updated_at);
        NB._cache.set(this.PREFS, v);
        let flagged = false; try { flagged = !!sessionStorage.getItem(this.FLAG); } catch (e) {}
        if (v !== cur && !flagged) {
          try { sessionStorage.setItem(this.FLAG, '1'); } catch (e) {}
          if (typeof location !== 'undefined') location.reload();
        }
      })
      .catch(() => { /* 断网/失败：保留会话缓存，不阻塞、不误报 */ });
  }
};
/* ========== Online-only 存储层：业务数据只存云端 D1，浏览器零持久化 ==========
 * NB 提供同步读写原语（set/setMany 立即提交、get 走页内缓存）；项目保存另经 SaveQ 乐观写入：
 * 点击立即返回、后台异步落库，瞬时失败自动重试、关页 keepalive 兜底（超限报文预压缩后补传；队列仅存内存，不落 localStorage）。
 * 读走页面会话级内存缓存（同键同页只查一次 D1，写成功同步更新缓存，刷新/换页重拉最新）。
 * 跨标签页陈旧写回守卫由 Worker 条件写入执行：写请求带 expectUpdatedAt/guard，服务端在写入流程内比对，陈旧返回 409。
 * 浏览器 localStorage 仅保留非业务数据：alien:cloud（连接配置，含口令，服务端拒收该键）、
 * ai-workbench-v1-token（驾驶舱登录口令）、alien:modelog / alien:test-status（本机诊断，非业务）。
 * 断网时读失败，写保留内存队列自动重试，不再有离线持久化运行。 */
const NB = {
  /* 页面会话级内存读缓存：key→字符串值（null=已确认云端无此键）；仅存内存，刷新即清空重拉。
   * 写成功同步更新缓存；键新增/删除时作废对应前缀缓存；任何写入作废全量缓存。 */
  _cache: new Map(),
  _prefixCache: new Map(),
  _allCache: null,
  clearCache() { this._cache.clear(); this._prefixCache.clear(); this._allCache = null; SC.remove(); },
  _invalidatePrefix(key) {
    this._prefixCache.forEach((v, p) => { if (key.startsWith(p)) this._prefixCache.delete(p); });
    this._allCache = null;
  },
  /* 同步读单键：页内缓存命中直接返回；未命中查一次 D1 并缓存 */
  get(key) {
    if (!cloudCfg().enabled) throw new Error('未连接云端：请先登录驾驶舱');
    if (this._cache.has(key)) return this._cache.get(key);
    return this.getFresh(key);
  },
  /* 只读页内缓存、绝不发起网络：未命中返回 undefined（save 的模式变更审计取旧值用，保证保存零读往返） */
  peek(key) { return this._cache.has(key) ? this._cache.get(key) : undefined; },
  /* 绕过缓存直读云端并回填缓存：缓存未命中时的实时读取入口 */
  getFresh(key) {
    if (!cloudCfg().enabled) throw new Error('未连接云端：请先登录驾驶舱');
    try {
      const r = cloudSyncRequest('GET', '/api/kv?key=' + encodeURIComponent(key));
      const v = (r && r.value != null) ? r.value : null;
      this._cache.set(key, v);
      SC.put(key, v, r ? r.updated_at : null); // 偏好会话缓存：连同服务端版本写入（null 值触发清除）
      if (typeof window !== 'undefined') window.__cloudOffline = false;
      return v;
    } catch (e) {
      if (typeof window !== 'undefined') window.__cloudOffline = true;
      throw e;
    }
  },
  /* 首屏预热：一次往返批量取回本页启动必读的多键并填充页内缓存（后续 get 全部命中，零额外往返）。
   * 只取尚未缓存的键（不覆盖乐观写入的新值）；失败静默回退——后续各键照常单独同步读，功能不受影响。 */
  warm(keys) {
    if (!cloudCfg().enabled) return;
    const need = (keys || []).filter(k => k && !this._cache.has(k));
    if (!need.length) return;
    try {
      const r = cloudSyncRequest('GET', '/api/kv?keys=' + encodeURIComponent(need.join(',')));
      ((r && r.items) || []).forEach(it => {
        if (it && typeof it.key === 'string' && !this._cache.has(it.key)) {
          const v = it.value != null ? it.value : null;
          this._cache.set(it.key, v);
          SC.put(it.key, v, it.updated_at); // 偏好会话缓存：预热取回即存，供后续换页复用
        }
      });
      if (typeof window !== 'undefined') window.__cloudOffline = false;
    } catch (e) { /* 预热失败回退逐键读，不标离线（后续真实读取会如实置位） */ }
  },
  /* 同步写单键：立即提交，返回后即已落库；成功后更新内存缓存 */
  set(key, value, expectUpdatedAt) {
    if (!cloudCfg().enabled) throw new Error('未连接云端：请先登录驾驶舱');
    const isNew = !this._cache.has(key) || this._cache.get(key) === null;
    const body = { key, value };
    if (expectUpdatedAt != null) body.expectUpdatedAt = expectUpdatedAt; // 服务端条件写入守卫
    try {
      const r = cloudSyncRequest('PUT', '/api/kv', body);
      this._cache.set(key, value);
      SC.put(key, value, r ? r.updated_at : null); // 服务端确认写入：值+版本写穿会话缓存
      if (isNew) this._invalidatePrefix(key); else this._allCache = null;
      if (typeof window !== 'undefined') window.__cloudOffline = false;
    } catch (e) {
      if (typeof window !== 'undefined' && e.httpStatus !== 409) window.__cloudOffline = true; // 409 是版本冲突，非离线
      throw e;
    }
  },
  /* 同步批量写（原子事务）：一次往返提交多键，供保存时「项目+索引」合并写入；成功后逐键更新缓存。
   * guard={key,expectUpdatedAt} 为服务端条件写入守卫：该键在云端已被更新到更新版本时，Worker 整批拒绝（409）。 */
  setMany(items, guard) {
    if (!cloudCfg().enabled) throw new Error('未连接云端：请先登录驾驶舱');
    if (!Array.isArray(items) || !items.length) return;
    const body = { items: items.map(it => ({ key: it.key, value: it.value })) };
    if (guard && guard.key) body.guard = guard;
    try {
      const r = cloudSyncRequest('POST', '/api/kv/bulk', body);
      this._applyCached(items);
      const ver = r ? r.updated_at : null;
      items.forEach(it => { if (it && typeof it.key === 'string') SC.put(it.key, it.value, ver); }); // 批量确认写入：写穿会话缓存
      if (typeof window !== 'undefined') window.__cloudOffline = false;
    } catch (e) {
      if (typeof window !== 'undefined' && e.httpStatus !== 409) window.__cloudOffline = true; // 409 是版本冲突，非离线
      throw e;
    }
  },
  /* 只更新页内缓存（不发网络）：乐观写入用，本页后续读取立即看到新值；缓存簿记与真实写成功一致 */
  _applyCached(items) {
    items.forEach(it => {
      const isNew = !this._cache.has(it.key) || this._cache.get(it.key) === null;
      this._cache.set(it.key, it.value);
      SC.put(it.key, it.value); // 乐观写入：值写穿会话缓存、保留最近服务端版本（启动校验据此判断云端是否已更新）
      if (isNew) this._invalidatePrefix(it.key); else this._allCache = null;
    });
  },
  /* 作废指定键的页内缓存（乐观写入被服务端永久拒绝时回退，下次读取重新查云端真值） */
  _dropCached(keys) { keys.forEach(k => { this._cache.delete(k); this._invalidatePrefix(k); SC.put(k, null); }); },
  /* 同步删单键 */
  del(key) {
    if (!cloudCfg().enabled) throw new Error('未连接云端：请先登录驾驶舱');
    cloudSyncRequest('DELETE', '/api/kv?key=' + encodeURIComponent(key));
    this._cache.set(key, null);
    SC.put(key, null); // 删除同步清会话缓存
    this._invalidatePrefix(key);
  },
  /* 同步列出某前缀下的 key（用于 reindex / newId / 导出）；页内缓存，键增删时作废。
   * 前缀响应本就携带 value：顺带填充尚未缓存的键值（列表页卡片渲染零额外往返；不覆盖已有缓存，保护乐观写入的新值） */
  keys(prefix) {
    if (!cloudCfg().enabled) throw new Error('未连接云端：请先登录驾驶舱');
    if (this._prefixCache.has(prefix)) return this._prefixCache.get(prefix).slice();
    const r = cloudSyncRequest('GET', '/api/kv?prefix=' + encodeURIComponent(prefix));
    const items = (r && r.items) || [];
    items.forEach(it => {
      if (it && typeof it.key === 'string' && !this._cache.has(it.key)) this._cache.set(it.key, it.value != null ? it.value : null);
    });
    const list = items.map(it => it.key);
    this._prefixCache.set(prefix, list);
    return list.slice();
  },
  /* 同步全量拉取（导出备份用）；页内缓存，任何写入后作废重拉 */
  all() {
    if (!cloudCfg().enabled) throw new Error('未连接云端：请先登录驾驶舱');
    if (this._allCache) return this._allCache.map(it => ({ key: it.key, value: it.value }));
    const r = cloudSyncRequest('GET', '/api/kv?prefix=' + encodeURIComponent('alien:'));
    if (r && r.truncated) throw new Error('云端记录已达单次拉取上限（5000 条），全量操作已中止，请先清理无用记录');
    this._allCache = (r && r.items) || [];
    return this._allCache.map(it => ({ key: it.key, value: it.value }));
  },
  /* 清空云端全部业务键：异步分批 fetch，不阻塞页面；任一批失败抛错并说明已删条数（已删部分不可回滚）。 */
  async clear() {
    /* 必须先清空并取消本页待落库队列：否则云端删空后，SaveQ 的退避重试 / 关页 keepalive / 正在飞的请求
     * 会把队列里的旧数据重新写回，出现「清空完又冒出数据」。清空是破坏性操作，本页未落库修改一并放弃。 */
    if (typeof SaveQ !== 'undefined') SaveQ.reset();
    this.clearCache(); // 破坏性操作强制实时全量，不用任何缓存
    const keys = this.all().map(it => it.key).filter(k => k !== CLOUD_KEY);
    const cfg = cloudCfg(), base = cloudBase(cfg);
    if (!base) throw new Error('请先登录驾驶舱');
    let done = 0;
    for (let i = 0; i < keys.length; i += 100) {
      const batch = keys.slice(i, i + 100);
      const res = await fetch(base + '/api/kv/bulk', {
        method: 'POST', headers: cloudHeaders(cfg, true),
        body: JSON.stringify({ items: batch.map(k => ({ key: k, value: null })) })
      });
      if (!res.ok) throw new Error('已删除 ' + done + ' 条后中断：' + cloudErrText(res.status, await res.text()));
      done += batch.length;
    }
    this.clearCache();
    return keys.length;
  }
};

/* ========== 项目保存后台落库队列（乐观写入） ==========
 * 口径（用户 2026-12-23 指定）：Core.save 点击立即返回，写入异步提交 D1，不再阻塞 UI。
 * 失败处理：
 * - 瞬时故障（断网 / 超时 / 5xx / 429）：修改保留在内存队列，指数退避自动重试，状态徽章提示「待落库」，恢复后自动补传；
 * - 版本冲突 409（其他标签页已更新）：丢弃该写入并回退页内缓存，本页标记冲突，刷新前拒绝再写（与旧同步守卫体验一致），绝不覆盖别人的新数据；
 * - 其他 4xx（口令错误 / 数据非法等）：丢弃该写入并明确报错，修改仍在页面内存，修复后重新保存即可；
 * - 关页 / 跳转：pagehide 用 fetch keepalive 兜底把仍待落库的队列补传（浏览器禁止卸载阶段同步 XHR）。keepalive 请求体约 64KB 配额，
 *   超配额的项目文档在入队时预先 gzip（85KB → 约 22KB）后照常补传；压完仍超限的超大配置依赖点击后立即发起的异步提交；
 *   崩溃 / 断电等极端情况未落库的最后一次编辑会丢失（窗口通常 <1 秒）。
 * 队列仅存内存，不落 localStorage（业务数据不进浏览器存储的口径不变）。同项目多次保存自动合并只留最新。 */
const SAVE_STALE_MSG = '项目已在其他页面更新，请刷新本页后再操作，避免覆盖新数据';
/* 关页兜底体积通道：浏览器对 fetch keepalive 的请求体有约 64KB 配额（按 UTF-8 字节计、全页共享），超限的请求会被浏览器直接拒发，
 * 故留余量取 60000。项目文档（项目+索引一次写入）实测常在 80KB+，纯 JSON 必然超限，因此超限的待写入提前 gzip
 * （实测 85KB → 22KB）后再作 keepalive 请求体；解压由 Worker 按 X-Body-Encoding: gzip 处理，
 * 是否启用取决于 /api/health 返回的 gzip 能力位（旧 Worker 未更新时不启用，行为与今日一致）。
 * 仅对 ≤400KB 的报文尝试压缩：CJK JSON 的 gzip 实测约 3.8~4.7 倍，400KB 以上压完仍进不了配额，
 * 而近 1MB 的音色库配置每次编辑都压一遍纯属白耗 CPU，故按上限跳过（压完仍超限者同样留痕说明）。 */
const KA_LIMIT = 60000;
const KA_GZIP_TRY_MAX = 400000;
function kaBytes(s) { return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s || '').length : String(s || '').length; }
function kaGzipReady() { return typeof window !== 'undefined' && !!window.__kaGzip; }
function gzipBlob(str) {
  if (typeof CompressionStream === 'undefined' || typeof Blob === 'undefined' || typeof Response === 'undefined') return null;
  try { return new Response(new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'))).blob(); } catch (e) { return null; }
}
const SaveQ = {
  _jobs: new Map(),     // projectId -> { id, items, updatedAt, attempts }（同项目合并只留最新）
  _inflight: null,      // 正在异步提交的 job
  _timer: 0,            // 退避重试定时器
  _drainPromise: null,
  _conflict: {},        // projectId -> true：409 后本页拒绝再写，刷新解除
  _failStreak: 0,
  _recovered: false,
  pendingCount() { return this._jobs.size; },
  hasConflict() { return Object.keys(this._conflict).length > 0; },
  _chip() { if (typeof UI !== 'undefined' && UI.refreshStorageChip) UI.refreshStorageChip(); },
  _notify(msg, type) { if (typeof UI !== 'undefined' && UI.toast) UI.toast(msg, type); else cloudNoteError('保存', msg); },
  /* 入队：立即返回；冲突项目同步抛错（与旧守卫一致）。乐观缓存已由调用方更新。 */
  enqueue(id, items, updatedAt) {
    if (this._conflict[id]) throw new Error(SAVE_STALE_MSG);
    this._jobs.set(id, { id, items, updatedAt, attempts: 0 });
    this._chip();
    this._kick();
    this._prepKA(this._jobs.get(id));
  },
  /* 单键乐观写入（设置页 prefs / index 等配置）：与项目保存共用队列、重试与离页兜底；
   * 同键多次写入合并只留最新。无陈旧守卫（配置类最后写入胜出），single 标记区分项目 job。 */
  enqueueKey(key, value) {
    if (this._conflict[key]) throw new Error(SAVE_STALE_MSG);
    this._jobs.set(key, { id: key, items: [{ key, value }], single: true, attempts: 0 });
    this._chip();
    this._kick();
    this._prepKA(this._jobs.get(key));
  },
  _kick() { if (this._timer) { clearTimeout(this._timer); this._timer = 0; } this._run(); },
  _run() { if (!this._drainPromise) this._drainPromise = this._drain().catch(() => {}).finally(() => { this._drainPromise = null; }); return this._drainPromise; },
  _scheduleRetry(delay) { if (this._timer) clearTimeout(this._timer); this._timer = setTimeout(() => { this._timer = 0; this._run(); }, delay); },
  /* 关页兜底报文与异步提交报文同构（含陈旧守卫），抽出来供两处复用，避免两条通道写回内容不一致 */
  _kaBody(job) {
    const single = !!job.single;
    const body = { items: job.items };
    const seen = single ? null : Core._seen[job.id];
    if (seen != null) body.guard = { key: 'alien:project:' + job.id, expectUpdatedAt: seen };
    return { body, seen };
  },
  /* 批量补预备：启动探测到服务端支持 gzip、或网络恢复时调用，为入队时尚不具备条件的存量 job 补上兜底报文 */
  _prepAll() { try { for (const job of this._jobs.values()) if (!job._kaBlob) this._prepKA(job); } catch (e) { /* 忽略 */ } },
  /* 入队时就把超配额的报文压好（异步、不阻塞交互）：关页阶段不保证还能跑完压缩，必须提前备好现成请求体 */
  _prepKA(job) {
    try {
      const g = this._kaBody(job);
      const payload = JSON.stringify(g.body);
      const bytes = kaBytes(payload);
      if (bytes <= KA_LIMIT || bytes > KA_GZIP_TRY_MAX) return; // 未超限走纯 JSON；过大配置压完仍超配额，不白压
      if (!kaGzipReady()) return;                               // Worker 未声明 gzip 能力：不启用压缩通道
      const p = gzipBlob(payload);
      if (!p) return;
      p.then(blob => {
        if (this._jobs.get(job.id) !== job) return;      // 已被更新的一次保存替换：旧报文作废
        if (this._kaBody(job).seen !== g.seen) return;   // 守卫版本已推进：不用过期报文关页写回
        if (blob && blob.size <= KA_LIMIT) job._kaBlob = blob;
      }).catch(() => { /* 压缩失败回退纯 JSON 路径 */ });
    } catch (e) { /* 预备失败不影响正常异步落库 */ }
  },
  /* 异步提交：fetch + 外部 signal（超时 / 取消）；错误附 httpStatus 供分级处理 */
  async _post(body, signal) {
    const cfg = cloudCfg();
    const base = cloudBase(cfg);
    if (!base) { const e = new Error('请先填写 Worker 地址'); e.httpStatus = 0; throw e; }
    let res;
    try { res = await fetch(base + '/api/kv/bulk', { method: 'POST', headers: cloudHeaders(cfg, true), body: JSON.stringify(body), signal }); }
    catch (e) { const err = new Error(e && e.name === 'AbortError' ? '请求已取消' : '网络异常或超时'); err.httpStatus = 0; throw err; }
    const text = await res.text();
    if (!res.ok) { const e = new Error(cloudErrText(res.status, text)); e.httpStatus = res.status; throw e; }
    try { return JSON.parse(text); } catch (e) { const err = new Error('云端返回格式异常'); err.httpStatus = 0; throw err; }
  },
  async _drain() {
    if (this._inflight) return;
    while (this._jobs.size) {
      const job = this._jobs.values().next().value;
      this._inflight = job;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      job._ctrl = ctrl;
      const to = ctrl ? setTimeout(() => ctrl.abort(), 20000) : 0; // 20s 超时按瞬时故障重试
      const single = !!job.single;
      const projKey = 'alien:project:' + job.id;
      const seen = single ? null : Core._seen[job.id];
      const body = { items: job.items };
      if (seen != null) body.guard = { key: projKey, expectUpdatedAt: seen };
      try {
        await this._post(body, ctrl ? ctrl.signal : undefined);
      } catch (e) {
        if (to) clearTimeout(to);
        this._inflight = null;
        if (job._cancelled) { this._jobs.delete(job.id); continue; } // 被 discard 主动取消：静默丢弃，不重试不报错
        const st = e.httpStatus || 0;
        const keys = single ? [job.items[0].key] : [projKey, 'alien:index'];
        if (st === 409) { // 版本冲突：永久拒绝，回退缓存，本页标记冲突
          this._jobs.delete(job.id);
          this._conflict[job.id] = true;
          NB._dropCached(keys);
          this._failStreak = 0;
          this._notify(SAVE_STALE_MSG, 'error');
          cloudNoteError('保存', SAVE_STALE_MSG, job.id);
          this._chip();
          continue;
        }
        if (st >= 400 && st < 500 && st !== 408 && st !== 429) { // 其他确定性错误：重试无益
          this._jobs.delete(job.id);
          NB._dropCached(keys);
          this._failStreak = 0;
          this._notify('保存失败：' + e.message + '（修改仍在页面内存，请处理后重新保存）', 'error');
          cloudNoteError('保存', e.message, job.id);
          this._chip();
          continue;
        }
        // 瞬时故障：保留队列，退避重试
        job.attempts++;
        this._failStreak++;
        this._recovered = true;
        if (this._failStreak === 1) this._notify('云端暂时不可用，修改已保留，正在自动重试…', 'error');
        if (typeof window !== 'undefined') window.__cloudOffline = true;
        this._chip();
        this._scheduleRetry(Math.min(30000, 1000 * Math.pow(2, job.attempts - 1)));
        return;
      }
      // 成功：推进已见版本（仅项目 job）；若期间又有更新的保存入队则保留新 job
      if (to) clearTimeout(to);
      this._inflight = null;
      if (!single) Core._seen[job.id] = job.updatedAt;
      if (this._jobs.get(job.id) === job) this._jobs.delete(job.id);
      this._failStreak = 0;
      if (typeof window !== 'undefined') window.__cloudOffline = false;
      Store._touchSyncInfo();
      if (this._recovered) { this._recovered = false; this._notify('连接已恢复，未保存修改已补传云端', 'success'); }
    }
  },
  /* 异步补传（切后台 / 清理前调用）：触发并等待本轮提交；瞬时失败会保留队列交由退避重试 */
  async flush() { if (this._timer) { clearTimeout(this._timer); this._timer = 0; } await this._run(); },
  /* 页面存活时的同步落库（删除项目前等）：pagehide 阶段严禁同步 XHR，自动转 fetch keepalive */
  flushSync() {
    if (typeof window !== 'undefined' && window.__pageHiding) { this.flushKeepalive(); return; }
    if (this._timer) { clearTimeout(this._timer); this._timer = 0; }
    for (const job of [...this._jobs.values()]) {
      const single = !!job.single;
      const projKey = 'alien:project:' + job.id;
      const ownKey = single ? job.items[0].key : projKey;
      const seen = single ? null : Core._seen[job.id];
      const body = { items: job.items };
      if (seen != null) body.guard = { key: projKey, expectUpdatedAt: seen };
      try {
        cloudSyncRequest('POST', '/api/kv/bulk', body);
        if (!single) Core._seen[job.id] = job.updatedAt;
        this._jobs.delete(job.id);
      } catch (e) {
        if (e.httpStatus === 409) {
          // 可能是本页异步写入已先落库（守卫把自身新值判为更新）：核对云端值是否就是本次写入，是则视为成功
          let same = false;
          try { const r = cloudSyncRequest('GET', '/api/kv?key=' + encodeURIComponent(ownKey)); same = r && r.value === job.items[0].value; } catch (e2) { /* 核对失败按冲突处理 */ }
          if (same) { if (!single) Core._seen[job.id] = job.updatedAt; this._jobs.delete(job.id); continue; }
          this._conflict[job.id] = true;
          this._jobs.delete(job.id);
          cloudNoteError('保存', '关页兜底：' + SAVE_STALE_MSG, job.id);
        } else {
          cloudNoteError('保存', '关页兜底写入失败（修改未落库）：' + e.message, job.id);
        }
      }
    }
  },
  /* 关页兜底：Chrome 已禁止 pagehide / unload 阶段的同步 XHR（chromestatus 4664843055398912），
   * 改用 fetch(..., { keepalive: true })，页面卸载后请求仍可继续完成；
   * keepalive 请求体约 64KB 配额，超配额的项目文档改用入队时预先 gzip 好的报文塞进配额；
   * 压完仍超限（近 1MB 级配置）才放弃补传，依赖点击保存后立即发起的异步提交，不强行发送以免浏览器报错。
   * 配额为页面级共享（非单请求独立），故项目文档优先占用配额，剩余预算才给配置类写入，避免关键修改被前面的小写入挤掉。
   * 带 guard 时若与正在飞的异步提交先后落库，409 视为已成功。 */
  flushKeepalive() {
    if (this._timer) { clearTimeout(this._timer); this._timer = 0; }
    const cfg = cloudCfg(), base = cloudBase(cfg);
    if (!base) return;
    let budget = KA_LIMIT; // 页面级共享配额余量
    /* 项目文档（含索引，一次批量写）优先：它承载用户编辑内容；单键配置类写入用剩余预算兜底 */
    const ordered = [...this._jobs.values()].sort((a, b) => (a.single ? 1 : 0) - (b.single ? 1 : 0));
    for (const job of ordered) {
      const single = !!job.single;
      const g = this._kaBody(job);
      let payload;
      try { payload = JSON.stringify(g.body); } catch (e) { continue; }
      const bytes = kaBytes(payload);
      const kaBlob = job._kaBlob && job._kaBlob.size <= KA_LIMIT ? job._kaBlob : null;
      const wire = kaBlob ? kaBlob.size : bytes; // 实际占用的请求体字节数
      if (!kaBlob && bytes > KA_LIMIT) {
        cloudNoteError('保存', '关页未补传：修改体积 ' + bytes + ' 字节超出浏览器 keepalive 配额（压缩后仍超或过大未压缩，已依赖点击后的异步提交）', job.id);
        continue;
      }
      if (wire > budget) {
        cloudNoteError('保存', '关页未补传：keepalive 页面级配额余量 ' + budget + ' 字节不足（本次需 ' + wire + ' 字节，已依赖点击后的异步提交）', job.id);
        continue;
      }
      budget -= wire;
      try {
        const headers = cloudHeaders(cfg, true);
        if (kaBlob) headers['X-Body-Encoding'] = 'gzip';
        fetch(base + '/api/kv/bulk', {
          method: 'POST', headers, body: kaBlob || payload, keepalive: true
        }).then(res => {
          if (this._jobs.get(job.id) !== job) return;
          if (res.ok) {
            if (!single) Core._seen[job.id] = job.updatedAt;
            this._jobs.delete(job.id);
            this._chip();
          } else if (res.status !== 409) {
            cloudNoteError('保存', '关页 keepalive 补传失败：HTTP ' + res.status, job.id);
          }
        }).catch(() => { /* 页面卸载中回调可能不执行；不误报同步 XHR 失败 */ });
      } catch (e) {
        cloudNoteError('保存', '关页 keepalive 未发出：' + e.message, job.id);
      }
    }
  },
  /* 删除项目前：取消该项目正在飞的异步请求（避免删除后又被它写回），同步落库其余待写，再丢弃队列与冲突标记 */
  discard(id) {
    if (this._inflight && this._inflight.id === id) { this._inflight._cancelled = true; if (this._inflight._ctrl) { try { this._inflight._ctrl.abort(); } catch (e) { /* 忽略 */ } } }
    this.flushSync();
    this._jobs.delete(id);
    delete this._conflict[id];
  },
  /* 连接目标 / 口令变更、清空云端或主动放弃未同步修改：清空队列（内存数据随页面刷新丢弃）。
   * 正在飞的请求也要 abort：否则它会在清空/换账号之后落库成功（_drain 的 _cancelled 分支负责静默丢弃，不重试）。 */
  reset() {
    if (this._inflight) {
      this._inflight._cancelled = true;
      if (this._inflight._ctrl) { try { this._inflight._ctrl.abort(); } catch (e) { /* 忽略 */ } }
    }
    this._jobs.clear(); this._conflict = {}; this._failStreak = 0; this._recovered = false;
    if (this._timer) { clearTimeout(this._timer); this._timer = 0; }
  }
};

/* 项目记录时间戳：online-only 下保留（导出诊断用），启动合并已移除 */
function projUpdatedAt(raw) { try { return Number(JSON.parse(raw).updatedAt) || 0; } catch (e) { return 0; } }
/* 视频模式变更审计（诊断「选了角色出镜却变回过程展示」）：记录每次模式被改写的来源 / 时间 / 前后值，存本机环形日志 */
function rawMode(raw) { try { const b = JSON.parse(raw).basics; return b ? b.videoMode : undefined; } catch (e) { return undefined; } }
function modeLog(entry) {
  try {
    const list = JSON.parse(localStorage.getItem('alien:modelog') || '[]');
    const page = (typeof location !== 'undefined' && location.pathname || '').split('/').pop() || '';
    list.push(Object.assign({ at: Date.now(), page }, entry));
    localStorage.setItem('alien:modelog', JSON.stringify(list.slice(-30)));
  } catch (e) { /* 诊断日志失败不影响主流程 */ }
}
/* 启动引导（online-only）：不再拉取/合并本地缓存（业务数据本就不落浏览器）。
 * 连通性探测改异步 fetch：不阻塞首屏渲染（原先同步 XHR 实测占 600ms+；首个业务读取也会如实置 __cloudOffline，徽章不会失真）。
 * 探测成功后补清上次未删成的 R2 旧文件。 */
function cloudBoot() {
  const cfg = cloudCfg();
  if (!cfg.enabled) return;
  fetch(cloudBase(cfg) + '/api/health', { headers: cloudHeaders(cfg, false) })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(data => {
      if (typeof window !== 'undefined') {
        window.__cloudOffline = false;
        window.__kaGzip = !!(data && data.gzip); // 服务端支持 gzip 请求体：放行关页兜底的压缩通道（旧 Worker 无此位则维持原行为）
        if (window.__kaGzip) { try { SaveQ._prepAll(); } catch (e) { /* 忽略 */ } } // 探测晚于首次保存时，为存量待写 job 补预备
      }
      const c = cloudCfg(); c.lastSyncAt = Date.now(); saveCloudCfg(c);
      if ((c.mediaTrash || []).length) { try { Core.flushMediaTrash(); } catch (e) { /* 留队列下次重试 */ } }
      if (typeof UI !== 'undefined' && UI.refreshStorageChip) UI.refreshStorageChip();
    })
    .catch(e => {
      if (typeof window !== 'undefined') window.__cloudOffline = true;
      cloudNoteError('云端同步', '云端连接失败，请检查网络与登录后重试', e.message);
      if (typeof UI !== 'undefined' && UI.refreshStorageChip) UI.refreshStorageChip();
    });
}

/* 自动继承驾驶舱登录态：驾驶舱与视频工坊同源，驾驶舱登录口令存于 ai-workbench-v1-token。
 * 检测到口令即视为已登录：自动启用云端连接（Worker 地址取当前同源 origin，口令复用驾驶舱口令），
 * 随后 cloudBoot() 全量拉取 D1，实现「登录一次，打开视频工坊即默认从云端拉取最新数据」。
 * - 已启用且口令一致、连接目标就是当前站点：零改动。
 * - 口令变更（驾驶舱改过密码）：用最新口令重配，避免 401。
 * - 连接目标不是当前站点：强制纠正为同源地址。设置页早已删除手动 Worker 地址入口，
 *   但旧版本在 alien:cloud 里留下的自定义地址（旧域名 / 本地调试代理）会一直生效，
 *   表现为「D1 有数据、工坊却读不到」。同源部署下必须以当前站点为准。
 * - 无口令（未登录驾驶舱）：不动本机配置，保持本机存储模式。
 * - file:// 本地打开：无合法 origin，保留历史地址供本地调试，不自动配置新地址。 */
function autoLoginFromCockpit() {
  let token = '';
  try { token = String(localStorage.getItem('ai-workbench-v1-token') || ''); } catch (e) {}
  if (!token) return false;
  const c = cloudCfg();
  const origin = (typeof location !== 'undefined' && location.protocol && /^https?:$/.test(location.protocol) && location.origin)
    ? String(location.origin).replace(/\/+$/, '') : '';
  const workerUrl = origin || c.workerUrl;
  if (!workerUrl) return false;
  if (c.enabled && c.workerUrl === workerUrl && c.token === token) return true; // 已同步，零改动
  saveCloudCfg({
    enabled: true,
    workerUrl: workerUrl,
    token: token,
    lastSyncAt: c.lastSyncAt || 0,
    mediaBase: c.mediaBase || '',
    mediaTrash: c.mediaTrash || [],
    mediaUsage: c.mediaUsage || null,
    dirty: c.dirty || {}
  });
  return true;
}

const Core = {
  /* ---------- 偏好 ---------- */
  prefs() {
    try {
      const raw = JSON.parse(NB.get('alien:prefs') || '{}');
      // 兼容旧版：迁移旧 AI 字段到 profiles。
      // 旧数据没写请求地址时，不再回退到第三方供应商域名（口径：无内置默认上游），
      // 改用当前站点的同源 /api/ai/chat 中转；上游地址由用户在「中转上游地址」或 Worker 的 AI_UPSTREAM 指定。
      if (!raw.aiProfiles && (raw.aiKey || raw.aiBase)) {
        const sameOrigin = (typeof location !== 'undefined' && location.protocol && /^https?:$/.test(location.protocol) && location.origin)
          ? String(location.origin).replace(/\/+$/, '') : '';
        let migratedUrl = raw.aiBase || (sameOrigin ? sameOrigin + '/api/ai/chat' : '');
        if (migratedUrl && !/\/chat\/completions|\/api\/ai\/chat/.test(migratedUrl)) migratedUrl = migratedUrl.replace(/\/$/, '') + '/chat/completions';
        raw.aiProfiles = [{ id: 'migrated', name: raw.aiBase ? '默认配置' : '默认配置（同源中转，需填上游）', baseUrl: migratedUrl, apiKey: raw.aiKey || '', model: raw.aiModel || '' }];
        raw.activeAiProfile = 'migrated';
        delete raw.aiProvider; delete raw.aiBase; delete raw.aiKey; delete raw.aiModel; delete raw.proxyBase; delete raw.accessToken;
        Store.set('alien:prefs', JSON.stringify(raw));
      }
      // 兼容旧版：迁移旧图片/视频字段到 profiles。旧地址只取自用户自己的历史配置；
      // 没写地址时留空 baseUrl（由配置校验提示补全），不再内置第三方供应商域名。
      if (!raw.imgProfiles && (raw.fdaiKey || raw.fdaiBase)) {
        const base = String(raw.fdaiBase || '').replace(/\/+$/, '');
        raw.imgProfiles = [{ id: 'img-migrated', name: base ? '旧版图片配置' : '待配置（旧版图片）', baseUrl: base ? base + '/v1/images/generations' : '', apiKey: raw.fdaiKey || '', model: raw.imgModel || 'nano_banana_pro' }];
        raw.activeImgProfile = 'img-migrated';
        raw.videoProfiles = [{ id: 'vid-migrated', name: base ? '旧版视频配置' : '待配置（旧版视频）', baseUrl: base ? base + '/v1/videos' : '', apiKey: raw.fdaiKey || '' }];
        delete raw.fdaiKey; delete raw.fdaiBase; delete raw.imgModel; delete raw.videoMode; delete raw.videoModel; delete raw.v1Model;
        Store.set('alien:prefs', JSON.stringify(raw));
      }
      // 接口级 v1 与配置级默认模型已移除：模型一律在「模型管理」选择（项目默认或镜头单独选，生成前必选）。
      // 旧配置一次性清掉 videoMode/v1Model/videoModel 字段；原依赖配置默认模型的项目生成前会提示重新选择
      if (Array.isArray(raw.videoProfiles) && raw.videoProfiles.some(p => p && (p.videoMode !== undefined || p.v1Model !== undefined || p.videoModel !== undefined))) {
        raw.videoProfiles = raw.videoProfiles.map(p => {
          if (!p) return p;
          const q = Object.assign({}, p);
          delete q.videoMode; delete q.v1Model; delete q.videoModel;
          return q;
        });
        Store.set('alien:prefs', JSON.stringify(raw));
      }
      // 视频模型管理：首次使用种入内置 7 模型；空数组视为用户主动清空，不再重种
      if (!Array.isArray(raw.videoModels)) {
        raw.videoModels = VIDEO_MODELS_DEFAULT.map(m => Object.assign({}, m));
        Store.set('alien:prefs', JSON.stringify(raw));
      }
      // 音色库：首次使用把原内置 8 音色迁为初始条目（仅名称+明细，结构化字段留空）；空数组视为主动清空，不再重种
      if (!Array.isArray(raw.voices)) {
        raw.voices = VOICE_DEFAULTS.map((v, i) => ({ id: 'voice-' + (i + 1), name: v.name, desc: v.desc }));
        Store.set('alien:prefs', JSON.stringify(raw));
      }
      return Object.assign(freshPrefs(), raw);
    } catch (e) { return freshPrefs(); }
  },
  savePrefs(p) { Store.set('alien:prefs', JSON.stringify(p)); },

  /* ---------- 视觉风格配置（名称 + 明细提示词） ---------- */
  /* 兼容旧字符串数组：内置风格自动补默认明细，自定义风格明细为空；空列表回退内置 */
  styleList() {
    const raw = this.prefs().styles;
    const list = (Array.isArray(raw) ? raw : []).map(s => {
      if (typeof s === 'string') {
        const n = s.trim();
        const d = STYLE_DEFAULTS.find(x => x.name === n);
        return { name: n, desc: d ? d.desc : '' };
      }
      return { name: String((s && s.name) || '').trim(), desc: String((s && s.desc) || '').trim(), preview: String((s && s.preview) || '').trim() };
    }).filter(s => s.name);
    return list.length ? list : STYLE_DEFAULTS.map(d => Object.assign({}, d));
  },
  styles() { return this.styleList().map(s => s.name); },
  styleDesc(name) { const s = this.styleList().find(x => x.name === String(name || '').trim()); return s ? s.desc : ''; },
  /* 提示词注入格式：名称（风格明细：…）；无明细时退化为纯名称，保持旧行为 */
  stylePrompt(name) {
    const n = String(name || '').trim() || this.styles()[0] || '写实';
    const d = this.styleDesc(n);
    return d ? n + '（风格明细：' + d + '）' : n;
  },
  addStyle(name, desc) {
    const v = String(name || '').trim();
    if (!v) throw new Error('请输入风格名称');
    if (v.length > 12) throw new Error('风格名称不超过 12 个字');
    const list = this.styleList();
    if (list.some(s => s.name === v)) throw new Error('风格「' + v + '」已存在');
    const p = this.prefs(); p.styles = list.concat({ name: v, desc: String(desc || '').trim().slice(0, 300) }); this.savePrefs(p);
    return p.styles;
  },
  updateStyleDesc(name, desc) {
    const list = this.styleList();
    const s = list.find(x => x.name === name);
    if (!s) throw new Error('风格「' + name + '」不存在');
    s.desc = String(desc || '').trim().slice(0, 300);
    const p = this.prefs(); p.styles = list; this.savePrefs(p);
    return s;
  },
  /* AI 风格参考画面：按明细生成的示意图 URL，仅设置页展示，不参与任何提示词注入 */
  setStylePreview(name, url) {
    const list = this.styleList();
    const s = list.find(x => x.name === name);
    if (!s) throw new Error('风格「' + name + '」不存在');
    s.preview = String(url || '').trim();
    const p = this.prefs(); p.styles = list; this.savePrefs(p);
    return s;
  },
  /* 改名 + 明细一并保存；项目按名称引用风格，改名时同步迁移所有引用项目（含归档），避免明细失配 */
  renameStyle(oldName, newName, desc) {
    const v = String(newName || '').trim();
    if (!v) throw new Error('请输入风格名称');
    if (v.length > 12) throw new Error('风格名称不超过 12 个字');
    const list = this.styleList();
    const s = list.find(x => x.name === oldName);
    if (!s) throw new Error('风格「' + oldName + '」不存在');
    if (v !== oldName && list.some(x => x.name === v)) throw new Error('风格「' + v + '」已存在');
    s.name = v; s.desc = String(desc || '').trim().slice(0, 300);
    const p = this.prefs(); p.styles = list; this.savePrefs(p);
    let migrated = 0;
    if (v !== oldName) {
      NB.keys('alien:project:').forEach(k => {
        const d = this.load(k.slice(14));
        if (d && d.basics && d.basics.style === oldName) { d.basics.style = v; this.save(d); migrated++; }
      });
    }
    return { style: s, migrated };
  },
  removeStyle(name) {
    const list = this.styleList().filter(x => x.name !== name);
    if (!list.length) throw new Error('至少保留 1 个视觉风格');
    const p = this.prefs(); p.styles = list; this.savePrefs(p);
    return list;
  },
  resetStyles() { const p = this.prefs(); p.styles = STYLE_DEFAULTS.map(d => Object.assign({}, d)); this.savePrefs(p); return this.styles(); },

  /* ---------- AI 配置管理 ---------- */
  aiProfiles() { return this.prefs().aiProfiles || []; },
  activeProfile() {
    const p = this.prefs();
    return (p.aiProfiles || []).find(x => x.id === p.activeAiProfile) || null;
  },
  saveProfile(profile) {
    const p = this.prefs();
    if (!p.aiProfiles) p.aiProfiles = [];
    const idx = p.aiProfiles.findIndex(x => x.id === profile.id);
    if (idx >= 0) p.aiProfiles[idx] = profile; else p.aiProfiles.push(profile);
    if (!p.activeAiProfile) p.activeAiProfile = profile.id;
    this.savePrefs(p);
  },
  deleteProfile(id) {
    const p = this.prefs();
    p.aiProfiles = (p.aiProfiles || []).filter(x => x.id !== id);
    if (p.activeAiProfile === id) p.activeAiProfile = p.aiProfiles.length ? p.aiProfiles[0].id : '';
    this.savePrefs(p);
  },
  activateProfile(id) {
    const p = this.prefs();
    p.activeAiProfile = id;
    this.savePrefs(p);
  },

  /* ---------- 分镜 AI 配置管理（第五步分镜排版专用；未启用任何配置时跟随脚本生成的生效配置） ---------- */
  shotAiProfiles() { return this.prefs().shotAiProfiles || []; },
  activeShotProfile() {
    const p = this.prefs();
    return (p.shotAiProfiles || []).find(x => x.id === p.activeShotAiProfile) || null;
  },
  /* 分镜实际使用的配置：分镜专用优先，未配置/未启用时回退脚本生成配置 */
  shotProfile() { return this.activeShotProfile() || this.activeProfile(); },
  saveShotProfile(profile) {
    const p = this.prefs();
    if (!p.shotAiProfiles) p.shotAiProfiles = [];
    const idx = p.shotAiProfiles.findIndex(x => x.id === profile.id);
    if (idx >= 0) p.shotAiProfiles[idx] = profile; else p.shotAiProfiles.push(profile);
    if (!p.activeShotAiProfile) p.activeShotAiProfile = profile.id;
    this.savePrefs(p);
  },
  deleteShotProfile(id) {
    const p = this.prefs();
    p.shotAiProfiles = (p.shotAiProfiles || []).filter(x => x.id !== id);
    if (p.activeShotAiProfile === id) p.activeShotAiProfile = p.shotAiProfiles.length ? p.shotAiProfiles[0].id : '';
    this.savePrefs(p);
  },
  activateShotProfile(id) {
    const p = this.prefs();
    p.activeShotAiProfile = id;
    this.savePrefs(p);
  },

  /* ---------- 图片配置管理 ---------- */
  /* 图片接口参考图数量上限（可选）：默认 0 = 不限制，绝不隐式裁剪。
   * 仅当在图片配置里显式填了正整数时才按上限裁剪，用于适配对 /images/edits 张数有硬限制的上游。
   * 视频阶段的参考图数量按所选视频模型 maxImages 自动裁剪（Core.videoRefLimit），与此处互不影响。 */
  imgRefMax(p) {
    const n = Number(p && p.maxImages);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  },
  imgProfiles() { return this.prefs().imgProfiles || []; },
  activeImgProfile() {
    const p = this.prefs();
    return (p.imgProfiles || []).find(x => x.id === p.activeImgProfile) || null;
  },
  saveImgProfile(profile) {
    const p = this.prefs();
    if (!p.imgProfiles) p.imgProfiles = [];
    const idx = p.imgProfiles.findIndex(x => x.id === profile.id);
    if (idx >= 0) p.imgProfiles[idx] = profile; else p.imgProfiles.push(profile);
    if (!p.activeImgProfile) p.activeImgProfile = profile.id;
    this.savePrefs(p);
  },
  deleteImgProfile(id) {
    const p = this.prefs();
    p.imgProfiles = (p.imgProfiles || []).filter(x => x.id !== id);
    if (p.activeImgProfile === id) p.activeImgProfile = p.imgProfiles.length ? p.imgProfiles[0].id : '';
    this.savePrefs(p);
  },
  activateImgProfile(id) { const p = this.prefs(); p.activeImgProfile = id; this.savePrefs(p); },

  /* ---------- 视频配置管理（多厂商：全部同时可用，无单生效概念，路由按模型绑定的所属厂商） ---------- */
  videoProfiles() { return this.prefs().videoProfiles || []; },
  saveVideoProfile(profile) {
    const p = this.prefs();
    if (!p.videoProfiles) p.videoProfiles = [];
    const idx = p.videoProfiles.findIndex(x => x.id === profile.id);
    if (idx >= 0) p.videoProfiles[idx] = profile; else p.videoProfiles.push(profile);
    this.savePrefs(p);
  },
  deleteVideoProfile(id) {
    const p = this.prefs();
    p.videoProfiles = (p.videoProfiles || []).filter(x => x.id !== id);
    this.savePrefs(p);
  },

  /* ---------- 视频模型管理（设置页可管理） ---------- */
  /* 旧数据缺 maxAudios/maxVideos 时补 0（不支持）、缺 profileId/resolution 时补空串（未绑定厂商 / 不下发分辨率）、缺 ratios 时补 []（不限制比例），不改写已存值；
   * 返回按模型 ID 字母序（忽略大小写、数字自然序），目录列表与生成页下拉共用此顺序；存储顺序不变 */
  videoModels() {
    const l = this.prefs().videoModels;
    return (Array.isArray(l) ? l : []).map(m => {
      if (!m) return m;
      const patch = {};
      if (m.maxAudios === undefined) patch.maxAudios = 0;
      if (m.maxVideos === undefined) patch.maxVideos = 0;
      if (m.profileId === undefined) patch.profileId = '';
      if (m.resolution === undefined) patch.resolution = '';
      if (!Array.isArray(m.ratios)) patch.ratios = [];
      return Object.keys(patch).length ? Object.assign({}, m, patch) : m;
    }).sort((a, b) => String((a && a.id) || '').localeCompare(String((b && b.id) || ''), 'en', { numeric: true, sensitivity: 'base' }));
  },
  saveVideoModel(m) {
    const p = this.prefs();
    if (!Array.isArray(p.videoModels)) p.videoModels = [];
    const idx = p.videoModels.findIndex(x => x.id === m.id);
    if (idx >= 0) p.videoModels[idx] = m; else p.videoModels.push(m);
    this.savePrefs(p);
  },
  deleteVideoModel(id) {
    const p = this.prefs();
    p.videoModels = (p.videoModels || []).filter(x => x.id !== id);
    this.savePrefs(p);
  },
  /* 恢复内置：覆盖同名内置模型的编辑，保留自定义模型 */
  resetVideoModels() {
    const p = this.prefs();
    const custom = (Array.isArray(p.videoModels) ? p.videoModels : []).filter(m => !VIDEO_MODELS_DEFAULT.some(d => d.id === m.id));
    p.videoModels = VIDEO_MODELS_DEFAULT.map(m => Object.assign({}, m)).concat(custom);
    this.savePrefs(p);
    return p.videoModels;
  },
  videoModelMeta(id) { return this.videoModels().find(m => m.id === id) || null; },
  /* 多厂商路由：模型必须绑定所属厂商（profileId），提交 / 查询 / Key 都走该视频配置；
   * 未绑定 / 绑定配置已删除时返回 null，由调用方明确报错引导去模型管理绑定，不再回退当前生效配置 */
  videoProfileForModel(id) {
    const m = id ? this.videoModelMeta(id) : null;
    if (m && m.profileId) {
      const bound = (this.prefs().videoProfiles || []).find(x => x.id === m.profileId);
      if (bound) return bound;
    }
    return null;
  },
  videoProfileName(profileId) {
    const p = (this.prefs().videoProfiles || []).find(x => x.id === profileId);
    return p ? p.name : '';
  },
  /* 项目当前生效视频模型的单镜时长上限：仅用于模型能力展示与生成前校验，不参与镜头规划时长钳制 */
  videoMaxDur(doc) {
    const id = (doc && doc.generation && doc.generation.videoModel) || '';
    const meta = this.videoModelMeta(id);
    return meta ? meta.maxDuration : 15;
  },

  /* ---------- 音色库（设置页「音色库」标签页管理，随 prefs 存 D1） ----------
   * 条目 = 身份档案（性别/年龄/定位/简介）+ 声音特征 + 基础设计滑杆 + 情绪声线表 + 关键词 + MP3 样本 URL + 明细提示词。
   * desc（明细提示词）是注入视频提示词【声音设计】段的正文：由结构化字段自动合成，也可手动改写；
   * 情绪声线表按镜头情绪命中时逐镜叠加；MP3 样本供试听挑选，生成视频时若所选模型支持音频参考
   * （模型管理「音频数量上限」>0），样本作为 @音频N 音色参考随提示词下发（口径 Core.videoAudioPlan）。 */
  voiceScales() { return VOICE_DESIGN_SCALES; },
  /* 条目规范化：补齐缺失字段，不改写已存值；design 各滑杆 null = 未启用 */
  normVoice(v) {
    const o = v || {};
    const f = o.features || {};
    const d = o.design || {};
    const s = o.sample || {};
    const design = {};
    Object.keys(VOICE_DESIGN_SCALES).forEach(k => {
      const n = d[k];
      design[k] = (n === null || n === undefined || n === '') ? null : this.clamp(Math.round(Number(n) || 0), 0, VOICE_DESIGN_SCALES[k].options.length - 1);
    });
    return {
      id: String(o.id || this.uid('voice')),
      name: String(o.name || '').trim(),
      gender: String(o.gender || ''),
      age: String(o.age || '').trim(),
      role: String(o.role || '').trim(),
      intro: String(o.intro || '').trim(),
      features: { line: String(f.line || '').trim(), rhythm: String(f.rhythm || '').trim(), emotion: String(f.emotion || '').trim(), mark: String(f.mark || '').trim(), avoid: String(f.avoid || '').trim() },
      design,
      emotions: (Array.isArray(o.emotions) ? o.emotions : []).map(e => ({ name: String((e && e.name) || '').trim(), desc: String((e && e.desc) || '').trim() })).filter(e => e.name && e.desc).slice(0, 12),
      keywords: (Array.isArray(o.keywords) ? o.keywords : []).map(k => String(k || '').trim()).filter(Boolean).slice(0, 12),
      sample: { url: String(s.url || '').trim(), origin: String(s.origin || ''), name: String(s.name || '').trim() },
      pinned: !!o.pinned,
      pinnedAt: Number(o.pinnedAt) || 0,
      desc: String(o.desc || '').trim()
    };
  },
  /* 置顶排序：置顶音色排最前（可多个，最近置顶的在最上），未置顶保持库内原序；
   * 音色管理列表与角色「声音设定」/ 脚本「旁白音色」下拉共用此顺序 */
  voiceList() {
    return (this.prefs().voices || []).map(v => this.normVoice(v)).filter(v => v.name)
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.pinnedAt - a.pinnedAt);
  },
  /* 按名称找音色：忽略空格差异（AI 推荐常把「邻居阿姨 3.0」写成「邻居阿姨3.0」），命中后返回库内规范条目 */
  voiceByName(name) { const n = String(name || '').replace(/\s+/g, ''); return this.voiceList().find(v => String(v.name || '').replace(/\s+/g, '') === n) || null; },
  /* 角色/AI 推荐 → 音色库的容错匹配：先精确（忽略空格/大小写），再「库内名称包含输入」的唯一匹配；
   * 禁用反向 includes（短音色名如「女声」会劫持「中年女声」这类长推荐名，造成年龄错配）。
   * 多个候选时返回 null，宁可不绑也不猜错年龄/声线。注意音色库导入去重仍用 voiceByName 精确语义。 */
  resolveVoice(name) {
    const n = String(name || '').replace(/\s+/g, '').toLowerCase();
    if (!n) return null;
    const list = this.voiceList();
    const norm = v => String(v.name || '').replace(/\s+/g, '').toLowerCase();
    const exact = list.find(v => norm(v) === n);
    if (exact) return exact;
    const hits = list.filter(v => { const x = norm(v); return x && x.includes(n); });
    return hits.length === 1 ? hits[0] : null;
  },
  /* 从年龄描述提取数值区间（45-55岁 / 50岁左右 / 中年 / 青年…），用于角色与音色年龄一致性校验 */
  ageRange(text) {
    const s = String(text || '');
    const range = s.match(/(\d{1,3})\s*[-~～至]\s*(\d{1,3})\s*岁?/);
    if (range) return [Math.min(+range[1], +range[2]), Math.max(+range[1], +range[2])];
    const single = s.match(/(\d{1,3})\s*岁/);
    if (single) { const n = +single[1]; return [n, n]; }
    if (/老年|老人|银发|奶奶|爷爷/.test(s)) return [60, 90];
    if (/中年|大叔|阿姨|大妈|伯伯|叔叔/.test(s)) return [40, 59];
    if (/青年|年轻|小伙|姑娘|少女/.test(s)) return [18, 35];
    if (/少年|学生/.test(s)) return [12, 22];
    return null;
  },
  /* 角色年龄与音色年龄是否明显冲突（区间不重叠且差 >3 岁）；任一未知则放行，不误拦 */
  voiceAgeConflict(voice, ageText) {
    const va = this.ageRange(voice && (voice.age || voice.name || voice.intro || voice.desc));
    const ca = this.ageRange(ageText);
    if (!va || !ca) return false;
    return va[1] < ca[0] - 3 || va[0] > ca[1] + 3;
  },
  /* 角色推荐 → 音色匹配：硬筛（性别+年龄相容）+ 软排（年龄贴近度+气质关键词重合+置顶加权）+ 全局去重。
   * 返回与 recos 同序的数组：{ reco, gender, ageText, candidates:[{voice,score}]（top8）, best:全局去重后的暂定最优 }。
   * best 供 AI 精排失败时兜底；candidates 供小清单 AI 精排。库空或无相容音色时 candidates 为空、best=null。 */
  matchVoicesForRecos(recos) {
    const list = this.voiceList();
    const arr = Array.isArray(recos) ? recos : [];
    /* 气质关键词词典：中文无分词，用固定音色气质词做重合度打分（豆包音色 desc 多为空，靠 role/intro/name 命中） */
    const lex = ['温柔', '知性', '沉稳', '磁性', '沙哑', '浑厚', '低沉', '清亮', '甜美', '活泼', '俏皮', '亲和', '严肃', '幽默', '苍老', '稚嫩', '阳光', '干练', '儒雅', '醇厚', '温润', '播音', '解说', '叙述', '治愈', '元气', '可爱', '成熟', '稳重', '清脆', '旁白', '讲述', '激情', '慷慨', '平和', '慵懒', '御姐', '正太', '萝莉', '教师', '医生', '律师', '主播', '老板', '客服', '讲解', '故事', '悬疑', '新闻'];
    const kws = s => { const t = String(s || ''); return new Set(lex.filter(w => t.includes(w))); };
    const genderOf = r => {
      const g = String(r.gender || '').trim();
      if (g === '男' || g === '女') return g;
      const t = [r.name, r.role, r.appearance, r.personality, r.details].join(' ');
      if (/女|奶奶|阿姨|大妈|姑娘|少女|姐|妹|母|婆/.test(t)) return '女';
      if (/男|爷爷|大叔|伯伯|叔叔|小伙|哥|弟|父|公/.test(t)) return '男';
      return '';
    };
    const ageTextOf = r => {
      const a = String(r.age || '').trim();
      if (a) return a;
      const m = String(r.details || '').match(/年龄\s*[:：]\s*([^；;。]+)/);
      return m ? m[1] : [r.role, r.appearance].join(' ');
    };
    const scored = arr.map(r => {
      const g = genderOf(r);
      const at = ageTextOf(r);
      const ca = this.ageRange(at);
      const rk = kws([r.role, r.personality, r.voice].join(' '));
      const cands = [];
      list.forEach(v => {
        if (g && v.gender && v.gender !== g) return;            // 硬筛：性别
        if (this.voiceAgeConflict(v, at)) return;               // 硬筛：年龄相容
        let score = 0;
        const va = this.ageRange(v.age || v.name || v.intro || v.desc);
        if (ca && va) {
          const overlap = Math.min(ca[1], va[1]) - Math.max(ca[0], va[0]);
          if (overlap >= 0) score += 30;                        // 年龄区间重叠
          const cm = (ca[0] + ca[1]) / 2, vm = (va[0] + va[1]) / 2;
          score += Math.max(0, 20 - Math.abs(cm - vm));         // 年龄中值越近越高
        }
        const vk = kws([v.role, v.intro, v.desc, (v.keywords || []).join(' ')].join(' '));
        let shared = 0; rk.forEach(w => { if (vk.has(w)) shared++; });
        score += shared * 8;                                    // 气质/身份关键词重合
        if (v.pinned) score += 6;                               // 置顶加权
        cands.push({ voice: v, score });
      });
      cands.sort((a, b) => b.score - a.score);
      return { reco: r, gender: g, ageText: at, candidates: cands };
    });
    /* 全局去重：候选稀缺的角色优先选，避免多角色抢同一音色导致同框串音 */
    const used = new Set();
    const best = new Array(arr.length).fill(null);
    const order = scored.map((s, i) => i).sort((a, b) => scored[a].candidates.length - scored[b].candidates.length);
    order.forEach(i => {
      const pick = scored[i].candidates.find(c => !used.has(c.voice.name));
      if (pick) { best[i] = pick.voice; used.add(pick.voice.name); }
    });
    return scored.map((s, i) => ({ reco: s.reco, gender: s.gender, ageText: s.ageText, candidates: s.candidates.slice(0, 8), best: best[i] }));
  },
  /* 由结构化字段合成明细提示词；全部留空时返回空串（调用方回退手动明细） */
  composeVoiceDesc(v) {
    const o = this.normVoice(v);
    const f = o.features;
    const genderWord = o.gender === '男' ? '男声' : o.gender === '女' ? '女声' : '';
    const designParts = [];
    Object.keys(VOICE_DESIGN_SCALES).forEach(k => {
      const idx = o.design[k];
      if (idx !== null) designParts.push(VOICE_DESIGN_SCALES[k].phrase(VOICE_DESIGN_SCALES[k].options[idx]));
    });
    const segs = [
      [genderWord, o.age].filter(Boolean).join('，'),
      f.line, f.rhythm, f.mark,
      designParts.join('，'),
      f.emotion,
      o.keywords.join('，'),
      f.avoid ? '避免' + f.avoid.replace(/^避免[:：]?/, '') : ''
    ].filter(Boolean);
    return segs.length ? segs.join('；') + '。' : '';
  },
  /* 保存（新建/编辑）：改名或改明细时同步迁移项目引用——角色/旁白按名称引用音色，
   * 未手动改过的明细副本跟随库更新，手动改过的保留（与视觉风格改名迁移同一口径） */
  saveVoice(v) {
    const entry = this.normVoice(v);
    if (!entry.name) throw new Error('请输入音色名称');
    if (entry.name.length > 12) throw new Error('音色名称不超过 12 个字');
    if (!entry.desc) throw new Error('音色明细提示词为空：请填写声音特征等字段自动合成，或直接填写明细');
    const p = this.prefs();
    if (!Array.isArray(p.voices)) p.voices = [];
    const idx = p.voices.findIndex(x => x && x.id === entry.id);
    if (p.voices.some(x => x && x.name === entry.name && x.id !== entry.id)) throw new Error('音色「' + entry.name + '」已存在');
    const old = idx >= 0 ? this.normVoice(p.voices[idx]) : null;
    // 编辑表单不含置顶状态：未显式传入时保留原置顶，避免编辑名称/明细把置顶冲掉
    if (old && v && v.pinned === undefined) { entry.pinned = old.pinned; entry.pinnedAt = old.pinnedAt; }
    if (idx >= 0) p.voices[idx] = entry; else p.voices.push(entry);
    // 全局角色库的音色引用同步迁移：改名跟随，未手动改过的明细副本跟随更新（与项目引用同一口径）
    if (old && (old.name !== entry.name || old.desc !== entry.desc)) {
      (p.characters || []).forEach(c => {
        const vc = c && c.voice;
        if (!vc || vc.type !== old.name) return;
        vc.type = entry.name;
        if (!vc.desc || vc.desc === old.desc) vc.desc = entry.desc;
      });
    }
    this.savePrefs(p);
    let migrated = 0;
    if (old && (old.name !== entry.name || old.desc !== entry.desc)) {
      NB.keys('alien:project:').forEach(k => {
        const d = this.load(k.slice(14));
        if (!d) return;
        let touched = false;
        const fix = vc => {
          if (!vc || vc.type !== old.name) return;
          vc.type = entry.name;
          if (!vc.desc || vc.desc === old.desc) vc.desc = entry.desc;
          touched = true;
        };
        (d.characters || []).forEach(c => fix(c.voice));
        if (d.character) fix(d.character.voice);
        if (d.script) fix(d.script.narratorVoice);
        if (touched) { this.save(d); migrated++; }
      });
    }
    // 样本被替换/清除：旧 R2 文件入清理队列（fire-and-forget，内部引用检查防误删）
    if (old && old.sample.url && old.sample.url !== entry.sample.url) this.cleanupMedia([old.sample.url]);
    return { voice: entry, migrated };
  },
  deleteVoice(id) {
    const p = this.prefs();
    const old = (p.voices || []).find(x => x && x.id === id);
    p.voices = (p.voices || []).filter(x => x && x.id !== id);
    this.savePrefs(p);
    if (old && old.sample && old.sample.url) this.cleanupMedia([old.sample.url]);
    return p.voices;
  },
  /* 置顶 / 取消置顶：只改排序标记，不动名称与明细，无需迁移项目引用 */
  setVoicePinned(id, on) {
    const p = this.prefs();
    const raw = (p.voices || []).find(x => x && x.id === id);
    if (!raw) throw new Error('音色不存在');
    raw.pinned = !!on;
    raw.pinnedAt = on ? Date.now() : 0;
    this.savePrefs(p);
    return this.normVoice(raw);
  },
  /* 镜头情绪命中音色情绪声线表时，返回该音色的专属声线变化（叠加进该镜配音提示词） */
  voiceEmotionDesc(typeName, emotionName) {
    const e = String(emotionName || '').trim();
    if (!e) return '';
    const v = this.voiceByName(typeName);
    const row = v && v.emotions.find(x => x.name === e);
    return row ? row.desc : '';
  },

  /* ---------- 全局角色库（设置页「角色管理」；存 prefs.characters → D1） ----------
   * 跨项目复用的角色模板：身份档案（性别/年龄/定位/简介）+ 外形/性格/造型细节 + 音色设定 + 参考图 URL。
   * 与项目内角色档案（doc.characters）相互独立：库是模板源，项目保留自己的副本，删库条目不影响项目；
   * 参考图转存 R2 只存 URL（projectId:'charlib'）；置顶角色排最前（可多个，最近置顶在最上）。 */
  normCharLib(c) {
    const o = c || {};
    const pf = o.profile || {};
    const vc = o.voice || {};
    return {
      id: String(o.id || this.uid('char')),
      name: String(o.name || '').trim(),
      gender: String(o.gender || ''),
      age: String(o.age || '').trim(),
      role: String(o.role || '').trim(),
      intro: String(o.intro || '').trim(),
      profile: { appearance: String(pf.appearance || '').trim(), personality: String(pf.personality || '').trim(), details: String(pf.details || '').trim() },
      voice: { type: String(vc.type || '').trim(), desc: String(vc.desc || '').trim() },
      refImages: (Array.isArray(o.refImages) ? o.refImages : []).map(i => ({
        id: String((i && i.id) || this.uid('img')),
        url: String((i && i.url) || '').trim(),
        name: String((i && i.name) || '').trim(),
        transferred: !!(i && i.transferred),
        srcUrl: String((i && i.srcUrl) || ''),
        createdAt: Number(i && i.createdAt) || 0
      })).filter(i => i.url).slice(0, 12),
      pinned: !!o.pinned,
      pinnedAt: Number(o.pinnedAt) || 0,
      createdAt: Number(o.createdAt) || 0,
      updatedAt: Number(o.updatedAt) || 0
    };
  },
  charLibList() {
    return (this.prefs().characters || []).map(c => this.normCharLib(c)).filter(c => c.name)
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.pinnedAt - a.pinnedAt);
  },
  /* 保存（新建/编辑）：名称唯一；被移除 / 替换的参考图旧 R2 文件入清理队列（内部引用检查防误删） */
  saveCharLib(c) {
    const entry = this.normCharLib(c);
    if (!entry.name) throw new Error('请输入角色名称');
    if (entry.name.length > 12) throw new Error('角色名称不超过 12 个字');
    const p = this.prefs();
    if (!Array.isArray(p.characters)) p.characters = [];
    const idx = p.characters.findIndex(x => x && x.id === entry.id);
    if (p.characters.some(x => x && x.name === entry.name && x.id !== entry.id)) throw new Error('角色「' + entry.name + '」已存在');
    const old = idx >= 0 ? this.normCharLib(p.characters[idx]) : null;
    // 编辑表单不含置顶状态：未显式传入时保留原置顶，避免编辑档案把置顶冲掉
    if (old && c && c.pinned === undefined) { entry.pinned = old.pinned; entry.pinnedAt = old.pinnedAt; }
    entry.createdAt = (old && old.createdAt) || Date.now();
    entry.updatedAt = Date.now();
    if (idx >= 0) p.characters[idx] = entry; else p.characters.push(entry);
    this.savePrefs(p);
    if (old) {
      const keep = new Set(entry.refImages.map(i => i.url));
      const gone = old.refImages.filter(i => i.url && !keep.has(i.url)).map(i => i.url);
      if (gone.length) this.cleanupMedia(gone);
    }
    return entry;
  },
  deleteCharLib(id) {
    const p = this.prefs();
    const old = (p.characters || []).find(x => x && x.id === id);
    p.characters = (p.characters || []).filter(x => x && x.id !== id);
    this.savePrefs(p);
    if (old) this.cleanupMedia((old.refImages || []).map(i => i && i.url).filter(Boolean)); // 仍被项目引用的自动跳过
    return p.characters;
  },
  /* 置顶 / 取消置顶：只改排序标记，不动档案内容 */
  setCharLibPinned(id, on) {
    const p = this.prefs();
    const raw = (p.characters || []).find(x => x && x.id === id);
    if (!raw) throw new Error('角色不存在');
    raw.pinned = !!on;
    raw.pinnedAt = on ? Date.now() : 0;
    this.savePrefs(p);
    return this.normCharLib(raw);
  },

  /* ---------- 工具 ---------- */
  /* 单镜时长统一硬范围（秒）：规划 / 编辑 / AI 拆分均按此范围，不受生成模型上限钳制；
   * 生成时由用户自选支持该时长的模型（生成前页面按所选模型校验提示） */
  SHOT_DUR_MIN: 4,
  SHOT_DUR_MAX: 120,
  /* 镜头内分镜编排段数：项目级可配置（doc.basics.segMax，范围 1-20，默认 4），AI 拆分与手动加段都不得超过；
   * 具体段数由内容节拍决定，下限固定 SEG_MIN=1。SEG_MIN/SEG_MAX 保留为旧引用兼容常量（SEG_MAX 仅作默认回退）。 */
  SEG_MIN: 1,
  SEG_MAX: 4,
  segMaxRange() { return { min: 1, max: 20, def: 4 }; },
  /* 取项目配置的每镜最多分镜段数：无配置/非法值回退默认 4，钳制到 1-20 */
  segMax(doc) {
    const r = this.segMaxRange();
    const n = Math.round(Number(doc && doc.basics && doc.basics.segMax) || r.def);
    return this.clamp(n, r.min, r.max);
  },
  /* 段数钳制：超过项目上限截断到 segMax(doc)，少于下限补到 SEG_MIN；返回新数组并重排 Gxx 编号 */
  clampSegments(segs, doc) {
    const max = this.segMax(doc);
    const list = Array.isArray(segs) ? segs.slice(0, max) : [];
    while (list.length < this.SEG_MIN) list.push(this.newSegment(list.length + 1, { start: 0, end: 5 }));
    return list.map((g, i) => Object.assign({}, g, { id: 'G' + String(i + 1).padStart(2, '0') }));
  },
  /* 单镜时长上限（项目级可配置，doc.basics.shotDurMax，范围 4–120 秒，默认 30）：
   * AI 拆分、手动加镜头、时长编辑与保存统一不得超过；调小后超限镜头保存时自动压缩并重铺段时间轴 */
  shotDurMaxRange() { return { min: this.SHOT_DUR_MIN, max: this.SHOT_DUR_MAX, def: 30 }; },
  shotDurMax(doc) {
    const r = this.shotDurMaxRange();
    const n = Math.round(Number(doc && doc.basics && doc.basics.shotDurMax) || r.def);
    return this.clamp(n, r.min, r.max);
  },
  /* AI 分镜并发数（项目级可配置，doc.basics.aiConcurrency，范围 1–10，默认 3）：
   * 第 5 步 AI 拆分的逐镜细化与逐拍细化共用此并发上限；调大提速但可能触发上游限流 */
  aiConcRange() { return { min: 1, max: 10, def: 3 }; },
  aiConc(doc) {
    const r = this.aiConcRange();
    const n = Math.round(Number(doc && doc.basics && doc.basics.aiConcurrency) || r.def);
    return this.clamp(n, r.min, r.max);
  },
  esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },
  fmt(ts) { if (!ts) return '—'; const d = new Date(ts); const p = n => String(n).padStart(2, '0'); return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; },
  uid(prefix) { return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); },
  clamp(n, a, b) { return Math.min(b, Math.max(a, n)); },
  newId() { const d = new Date(); const p = n => String(n).padStart(2, '0'); const day = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`; let id; do { id = `PRJ-${day}-${String(Math.floor(Math.random() * 900) + 100)}`; } while (NB.get('alien:project:' + id)); return id; },
  download(filename, text, mime) { const blob = new Blob([text], { type: mime || 'application/octet-stream' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); },
  downloadBlob(filename, blob) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); },
  /* 同源代理下载 R2 媒体：R2 公共开发 URL 默认无 CORS 头，浏览器 fetch 直连会报 Failed to fetch。
   * 走 Worker /api/media/download（同源、带登录口令）取回 blob；非云端或代理失败返回 null，由调用方降级直连 / 新标签页。 */
  async downloadMediaBlob(url, quiet) {
    const src = String(url || '');
    if (!/^https?:\/\//i.test(src)) return null;
    const cfg = cloudCfg();
    if (!cfg.enabled || !cfg.workerUrl) return null;
    try {
      const res = await fetch(cloudBase(cfg) + '/api/media/download?url=' + encodeURIComponent(src), {
        headers: cloudHeaders(cfg, false), cache: 'no-store'
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return await res.blob();
    } catch (e) {
      if (!quiet) this.logError('media-download', '同源代理下载失败：' + (e && e.message ? e.message : e), { url: src });
      return null;
    }
  },
  /* 口播字数是语速红线（≤6 字/秒）的依据：只算实际说出口的台词——先剔除（）/() 舞台提示/旁白描述，
   * 再剔除「角色名：」说话人标注与引号记号，最后剔标点。传 doc 时只剔除真实角色名（角色档案 + 剧本附录 characters），
   * 避免误删台词里的「注意：」等普通冒号短语；未传 doc 时退化为仅剔除行首标注（不碰句中标点后的短语）。 */
  speechChars(s, doc) {
    let t = String(s || '').replace(/（[^）]*）|\([^)]*\)/g, '').replace(/[「」『』]/g, '');
    const cast = (doc && Array.isArray(doc.characters) ? doc.characters : [])
      .concat(doc && doc.script && doc.script.brief && Array.isArray(doc.script.brief.characters) ? doc.script.brief.characters : []);
    const names = Array.from(new Set(cast.filter(c => c && String(c.name || '').trim()).map(c => String(c.name).trim())))
      .sort((a, b) => b.length - a.length);
    const edge = '[\\s，。！？、；：,.!?;:\\n]';
    if (names.length) {
      const esc = names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      t = t.replace(new RegExp('(?:^|' + edge + ')(' + esc.join('|') + ')\\s*[:：]', 'g'), '');
    } else {
      t = t.replace(/(^|\n)\s*[\u4e00-\u9fa5A-Za-z·]{1,8}\s*[:：]/g, '$1');
    }
    return t.replace(/[\s，。！？、；：""''（）,.!?;:'"()\-—…·｜|]/g, '').length;
  },
  /* 从剧本正文提取真正口播的台词：先去掉（）/() 舞台提示与语气标注；
   * 新格式带「姓名：」说话人标注 → 逐行去标注取台词正文（行内「」只是强调记号，内容照算，不能当引号台词提取）；
   * 仅无任何说话人标注的旧格式才取「」内台词。供口播字数与语速估算，排除画面/动作/说话人描述 */
  spokenText(s) {
    const t = String(s || '').replace(/（[^）]*）|\([^)]*\)/g, '');
    const label = /^\s*(角色[A-Za-z一二三四五六七八九十\d]+|旁白|主播|[\u4e00-\u9fa5A-Za-z·]{1,8})\s*[：:]\s*/;
    const lines = t.split(/\r?\n/);
    if (lines.some(l => label.test(l))) return lines.map(l => l.replace(label, '')).join('\n');
    const quoted = t.match(/「[^」]*」/g);
    if (quoted && quoted.length) return quoted.map(x => x.slice(1, -1)).join(' ');
    return t;
  },
  /* 剧本主角人数（口播形式选择已移除，人数自动识别）：优先数正文行首说话人标注（真实姓名 / 旧 角色A/B/C，旁白不计），
   * 其次取剧本附录 characters 数；无剧本时回退旧 format 字段（老项目兼容），默认 1。不封顶，按剧本实际说话人数。供选角推荐 / 导演审查使用 */
  scriptPeople(doc) {
    const labels = new Set();
    String((doc.script && doc.script.text) || '').split(/\r?\n/).forEach(line => {
      const m = line.match(/^\s*([一-龥A-Za-z·]{1,8})\s*[：:]/);
      if (m && !/^(旁白|主播|解说|画外音)$/.test(m[1])) labels.add(m[1]);
    });
    if (labels.size) return labels.size;
    const brief = doc.script && doc.script.brief;
    if (brief && Array.isArray(brief.characters) && brief.characters.length) return brief.characters.length;
    const f = doc.script && doc.script.format;
    return f === 'duo' ? 2 : f === 'trio' ? 3 : 1;
  },
  /* 剧本正文说话人姓名清单（按出场顺序去重，台词归属的唯一事实来源）：只认行首「姓名：」标注，
   * 旁白/主播/解说/画外音不计；纯旁白 / 无标注旧格式返回空数组。供人物一致性体检 / 分镜角色清单 / 导演附录同步共用。 */
  scriptSpeakerNames(doc) {
    const text = String((doc && doc.script && doc.script.text) || '');
    const seen = new Set(), out = [];
    text.split(/\r?\n/).forEach(l => {
      const m = l.match(/^\s*([一-龥A-Za-z·]{1,8})\s*[：:]/);
      if (m && !/^(旁白|主播|解说|画外音)$/.test(m[1]) && !seen.has(m[1])) { seen.add(m[1]); out.push(m[1]); }
    });
    return out;
  },
  /* 剧本正文行号视图（逐行 trim、去空行）：行号是台词的全局唯一坐标。
   * 第五步「全局规划→逐镜细化」两阶段拆分只让 AI 输出行号区间，台词由系统按行号从原文取，
   * 构造上保证全文覆盖不重不漏、节奏全局一致。 */
  scriptLines(doc) {
    return String((doc && doc.script && doc.script.text) || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  },
  /* 剧本人物一致性体检（生成/保存后即时提醒，不拦截）：
   * ① 相邻台词行同一说话人 / 连续独白段；② 台词说话人与附录 characters 互相缺漏；
   * ③ 剧本人物与第 3 步角色档案（doc.characters）不一致——档案还是旧剧本角色时，分镜/视频会沿用旧外形与音色，必须提醒重新 AI 推荐。
   * 纯旁白 / 无说话人标注的旧格式不做①②检查。 */
  scriptCastCheck(doc) {
    const text = String((doc.script && doc.script.text) || '');
    const out = { issues: [], mismatch: false, stale: [], scriptNames: [], castNames: [] };
    if (!text.trim()) return out;
    /* 台词/旁白夹英文体检：模型偶尔吐出 pantry、mini 这类英文词，口播与字幕都不成立（品牌名/型号除外） */
    const allow = new Set();
    [doc.product && doc.product.name, doc.basics && doc.basics.productName, doc.basics && doc.basics.sellingPoints, doc.basics && doc.basics.topic].forEach(v => {
      String(v || '').toLowerCase().split(/[^a-z0-9]+/).forEach(w => { if (w.length > 1) allow.add(w); });
    });
    const UNITS = new Set(['ml', 'kg', 'cm', 'mm', 'km', 'mb', 'gb', 'tb', 'mah', 'tv', 'pc', 'led', 'lcd', 'usb', 'hdmi', 'wifi', 'app', 'ok', 'pro', 'max', 'plus', 'ultra']);
    const latin = [];
    /* 只抓全小写的普通英文单词（pantry / snack / mini）；iPhone、Type-C、USB、Pro 这类品牌名与型号写法放行，避免误报 */
    text.split(/\r?\n/).forEach(l => {
      (l.match(/[A-Za-z][A-Za-z'&.-]*/g) || []).forEach(w => {
        if (!/^[a-z][a-z'-]{2,}$/.test(w)) return;
        if (!allow.has(w) && !UNITS.has(w) && latin.indexOf(w) < 0) latin.push(w);
      });
    });
    if (latin.length) out.issues.push('台词含英文 ' + latin.length + ' 处（' + latin.slice(0, 5).join('、') + '）：口播必须是纯中文口语，请改成中文说法（品牌名、型号除外）');
    const speakers = [];
    text.split(/\r?\n/).forEach(l => {
      const m = l.match(/^\s*([一-龥A-Za-z·]{1,8})\s*[：:]/);
      if (m && !/^(旁白|主播|解说|画外音)$/.test(m[1])) speakers.push(m[1]);
    });
    if (!speakers.length) return out;
    let dup = 0, run = 1, maxRun = 1;
    for (let i = 1; i < speakers.length; i++) {
      if (speakers[i] === speakers[i - 1]) { dup++; run++; maxRun = Math.max(maxRun, run); } else run = 1;
    }
    if (dup) out.issues.push('相邻台词同一说话人 ' + dup + ' 处' + (maxRun >= 3 ? '（最长连续 ' + maxRun + ' 行独白）' : '') + '：对话应有来有回，同一人长段须拆短句由他人插话隔开，建议重新生成或手动调整');
    /* 立场矛盾体检：卖方/推荐人设的角色说出质疑、贬低自家产品的台词——AI 常把开场钩子错标给主角，
     * 造成「卖家自己质疑自己卖的货」。仅在有 brief.desc 时判定，只提醒不拦截。 */
    const descOf = {};
    ((doc.script && doc.script.brief && Array.isArray(doc.script.brief.characters) ? doc.script.brief.characters : [])).forEach(ch => {
      const k = String((ch && ch.name) || '').trim();
      if (k) descOf[k] = String((ch && ch.desc) || '') + String((ch && ch.role) || '');
    });
    if (Object.keys(descOf).length) {
      const sellerRe = /卖方|卖家|店主|店长|老板|经销商|代理商|经销|厂家|主播|带货|推荐人|主理人|创始人|讲解人|主讲|品牌方/;
      const doubtRe = /也敢卖|这也敢|那也敢|敢卖|别买|不买|谁买|不要买|别上当|骗人|假货|假的吧|劣质|坑人|智商税|贵得离谱|这么贵|这价格|也敢吃|也敢用/;
      const offend = new Set();
      text.split(/\r?\n/).forEach(l => {
        const m = l.match(/^\s*([一-龥A-Za-z·]{1,8})\s*[：:]\s*(.*)$/);
        if (!m || /^(旁白|主播|解说|画外音)$/.test(m[1])) return;
        if (sellerRe.test(descOf[m[1]] || '') && doubtRe.test(m[2])) offend.add(m[1]);
      });
      if (offend.size) out.issues.push('台词立场矛盾：' + Array.from(offend).join('、') + ' 是卖方/推荐人设，却说出质疑或贬低自家产品的台词——质疑型开场钩子应由买方/质疑方（配角）说出，卖方只负责回应，建议重新生成或手动改判说话人');
    }
    const uniq = this.scriptSpeakerNames(doc);
    out.scriptNames = uniq;
    const brief = (doc.script && doc.script.brief && Array.isArray(doc.script.brief.characters)) ? doc.script.brief.characters.map(c => String((c && c.name) || '').trim()).filter(Boolean) : [];
    if (brief.length) {
      const missing = uniq.filter(n => brief.indexOf(n) < 0);
      if (missing.length) out.issues.push('台词说话人未列入人物设定附录：' + missing.join('、'));
      const silent = brief.filter(n => uniq.indexOf(n) < 0);
      if (silent.length) out.issues.push('人物设定附录中这些角色没有台词：' + silent.join('、'));
    }
    const cast = Array.isArray(doc.characters) ? doc.characters.map(c => String((c && c.name) || '').trim()).filter(Boolean) : [];
    out.castNames = cast;
    /* 只判危险方向：剧本说话人缺档（无音色/参考图）；档案里多出的不说话角色属正常，不误报 */
    if (cast.length) out.mismatch = uniq.some(n => cast.indexOf(n) < 0);
    /* 残留角色：剧本已有说话人且全部建档（mismatch=false）后，档案里仍无台词的旧角色——
     * 多为重新生成剧本后追加采纳留下的旧剧本人物，提示可清理（非危险，不拦截） */
    out.stale = (uniq.length && cast.length && !out.mismatch) ? cast.filter(n => uniq.indexOf(n) < 0) : [];
    return out;
  },
  /* 当前业务动作上下文：页面在发起 AI / 生成等操作前 setAction('AI 分镜设计 第2/2批')，
   * 操作结束（finally）清空；logError 自动带上，便于定位「哪一步、哪个调用」出错 */
  action: '',
  setAction(s) { this.action = String(s || ''); },
  /* 本机日志：alien:errlog（异常）/ alien:diaglog（诊断提示），各上限 50 条，均不上传云端
   * （避免云端故障→写日志→再写云端 的死循环）。两者分开存：诊断只记录不广播，
   * 因此不会弹异常横幅、也不会计入页头「异常 N」，但设置页与异常详情仍可回看。 */
  _logSeq: 0, // 同毫秒内的写入次序，供两份日志合并时还原真实先后（_logLine 不输出）
  _pushLog(key, scope, message, extra) {
    const list = JSON.parse(localStorage.getItem(key) || '[]');
    const page = (typeof location !== 'undefined' && location.pathname || '').split('/').pop() || '';
    const st = STEPS.find(s => s.href === page);
    const step = st ? '第' + st.n + '步 ' + st.short : (page === 'settings.html' ? '系统设置' : page === 'list.html' ? '项目列表' : '');
    const entry = { at: Date.now(), seq: ++this._logSeq, page, step, action: this.action || '', scope: String(scope || ''), message: String(message || '').slice(0, 500), extra: extra ? String(extra).slice(0, 300) : '' };
    list.push(entry);
    localStorage.setItem(key, JSON.stringify(list.slice(-50)));
    return entry;
  },
  /* 异常：即时广播给 UI 层弹持久横幅 + 页头异常计数，不让异常只躺在日志里等用户翻 */
  logError(scope, message, extra) {
    try {
      const entry = this._pushLog('alien:errlog', scope, message, extra);
      if (typeof window !== 'undefined' && window.dispatchEvent && typeof CustomEvent !== 'undefined') window.dispatchEvent(new CustomEvent('alien-error', { detail: entry }));
    } catch (e) { /* 日志失败不影响主流程 */ }
  },
  /* 诊断提示：系统已自动处理且不影响结果（如 AI 输出 JSON 自动修复），只入日志供回看，不打断操作 */
  logNotice(scope, message, extra) {
    try { this._pushLog('alien:diaglog', scope, message, extra); } catch (e) { /* 日志失败不影响主流程 */ }
  },
  getErrLogs() { try { return JSON.parse(localStorage.getItem('alien:errlog') || '[]'); } catch (e) { return []; } },
  getDiagLogs() { try { return JSON.parse(localStorage.getItem('alien:diaglog') || '[]'); } catch (e) { return []; } },
  clearErrLogs() { localStorage.removeItem('alien:errlog'); },
  clearDiagLogs() { localStorage.removeItem('alien:diaglog'); },
  /* 异常 + 诊断按时间混排，供设置页日志卡片与全局异常详情弹框共用（level: error / notice） */
  allLogs() {
    return this.getErrLogs().map(l => Object.assign({ level: 'error' }, l))
      .concat(this.getDiagLogs().map(l => Object.assign({ level: 'notice' }, l)))
      .sort((a, b) => (a.at - b.at) || ((a.seq || 0) - (b.seq || 0)));
  },
  /* 日志文本统一口径（设置页「复制日志」与全局日志详情弹框「复制日志」共用 allLogsText）：
   * [时间] [步骤/页面] [动作] [类型] [异常/提示] 消息 | 详情，逐条一行，可直接粘贴反馈；
   * errLogsText 保留旧口径（仅异常、不带级别标签）供兼容调用 */
  _logLine(l, tag) {
    return '[' + new Date(l.at).toLocaleString() + '] [' + (l.step || l.page || '') + ']' + (l.action ? ' [' + l.action + ']' : '') + ' [' + (l.scope || '') + ']' + (tag ? ' [' + tag + ']' : '') + ' ' + l.message + (l.extra ? ' | ' + l.extra : '');
  },
  errLogsText() { return this.getErrLogs().map(l => this._logLine(l, '')).join('\n'); },
  allLogsText() { return this.allLogs().map(l => this._logLine(l, l.level === 'notice' ? '提示' : '异常')).join('\n'); },

  /* ---------- 云端存储（D1）管理 ---------- */
  cloudState() {
    const cfg = cloudCfg();
    return { enabled: cfg.enabled, workerUrl: cfg.workerUrl, token: cfg.token, lastSyncAt: cfg.lastSyncAt, pending: Store.pendingCount(), trash: (cfg.mediaTrash || []).length, offline: !!(typeof window !== 'undefined' && window.__cloudOffline) };
  },
  saveCloudConn(cfg) { const c = cloudCfg(); c.workerUrl = cloudBase(cfg); c.token = String(cfg.token || ''); saveCloudCfg(c); },
  async testCloud(cfg) {
    const r = await Cloud.health(cfg);
    if (!r || r.ok !== true) throw new Error('云端健康检查未通过');
    if (r.mediaBase) { const c = cloudCfg(); c.mediaBase = String(r.mediaBase); saveCloudCfg(c); } // 缓存 R2 公共地址，供「已转存」判定
    return r;
  },
  /* online-only：数据本就全在云端，无需"启用/连接/迁移"。以下方法保留空壳兼容旧调用点。 */
  async migrateToCloud(cfg) { await this.testCloud(cfg); saveCloudCfg({ enabled: true, workerUrl: cloudBase(cfg), token: String(cfg.token || ''), lastSyncAt: Date.now(), mediaBase: cloudCfg().mediaBase, mediaTrash: cloudCfg().mediaTrash, mediaUsage: cloudCfg().mediaUsage, dirty: {} }); return 0; },
  async connectCloud(cfg) { await this.testCloud(cfg); saveCloudCfg({ enabled: true, workerUrl: cloudBase(cfg), token: String(cfg.token || ''), lastSyncAt: Date.now(), mediaBase: cloudCfg().mediaBase, mediaTrash: cloudCfg().mediaTrash, mediaUsage: cloudCfg().mediaUsage, dirty: {} }); return NB.all().length; },
  /* 立即重新拉取：online-only 下每次读已实时查云端，这里返回当前云端项目数并刷新时间戳，页面随后 reload 即可 */
  async pullCloud() {
    SaveQ.reset();      // 主动以云端为准：丢弃本页未落库修改（确认弹窗已提示）
    NB.clearCache();
    const count = NB.keys('alien:project:').length;
    const c = cloudCfg(); c.lastSyncAt = Date.now(); saveCloudCfg(c);
    if (typeof window !== 'undefined') window.__cloudOffline = false;
    return count;
  },
  disableCloud() { const c = cloudCfg(); c.enabled = false; saveCloudCfg(c); if (typeof window !== 'undefined') window.__cloudOffline = false; },
  /* 全量 KV 备份（含设置，注意保密）：可经 tools/d1-import.mjs 直接灌库 */
  cloudDump() { return { manifest: { format: 'video-kv-dump', version: 1, app: 'video-studio', exportedAt: Date.now() }, items: collectLocalItems() }; },
  /* 导入全量备份（设置页「导入备份」）：支持 video-kv-dump 与旧版 video-all-projects。
   * 同 key 覆盖（last-write-wins），备份中没有的云端数据保留；连接配置 / 本机诊断 / 项目索引一律不收，
   * 索引导入后按云端实际项目键重建。写入前丢弃本页未落库修改（与「立即重新拉取」同口径，确认弹窗已提示）。 */
  importDump(obj) {
    if (!cloudCfg().enabled) throw new Error('未连接云端：请先登录驾驶舱');
    const fmt = obj && obj.manifest && obj.manifest.format;
    let items;
    if (fmt === 'video-kv-dump' && Array.isArray(obj.items)) items = obj.items;
    else if (fmt === 'video-all-projects' && Array.isArray(obj.projects)) items = obj.projects.filter(d => d && d.id).map(d => ({ key: 'alien:project:' + d.id, value: JSON.stringify(d) }));
    else throw new Error('备份格式不正确：请使用「导出全量备份」生成的文件');
    const seen = new Set();
    items = items.filter(it => {
      if (!it || typeof it.key !== 'string' || typeof it.value !== 'string') return false;
      if (!it.key.startsWith('alien:') || it.key === CLOUD_KEY || it.key === 'alien:modelog' || it.key === 'alien:test-status' || it.key === 'alien:index') return false;
      if (seen.has(it.key)) return false;
      seen.add(it.key); return true;
    });
    if (!items.length) throw new Error('备份内没有可导入的数据');
    SaveQ.reset();
    NB.clearCache();
    for (let i = 0; i < items.length; i += 100) Store.setMany(items.slice(i, i + 100));
    this.reindex();
    return { total: items.length, projects: items.filter(it => it.key.startsWith('alien:project:')).length };
  },

  /* ---------- 媒体转存（R2） ----------
   * 生成接口返回的临时 URL → Worker /api/media/transfer 拉取写入 R2 → 永久 URL。
   * 未启用云端 / 非媒体链接 / m3u8 原样返回（skipped）；已是 R2 地址直接视为成功；
   * 失败保留原 URL 并记错误日志，可在设置页「一键补转存」重试。dataUrl（本机上传图）同样支持。 */
  async transferMedia(url, meta) {
    const u = String(url || '');
    const cfg = cloudCfg();
    const mt = meta || {};
    if (!cfg.enabled || !cfg.workerUrl) return { url: u, ok: false, skipped: true };
    if (cfg.mediaBase && u.startsWith(cfg.mediaBase + '/')) return { url: u, ok: true, already: true };
    const isData = u.startsWith('data:');
    if (!isData && !/^https?:\/\//i.test(u)) return { url: u, ok: false, skipped: true };
    if (!isData && /\.m3u8(\?|$)/i.test(u)) return { url: u, ok: false, skipped: true };
    if (isData && u.length > 6 * 1024 * 1024) return { url: u, ok: false, error: '本机文件过大（>6MB），无法上传，请压缩后重试' };
    try {
      const payload = isData ? { dataUrl: u } : { url: u };
      payload.projectId = mt.projectId || '';
      payload.kind = mt.kind || 'image';
      /* 鉴权源地址：部分厂商成片下载端点（如 …/v1/videos/{id}/content）需带 Bearer Key 才能拉取。
       * URL 落在某视频配置的提交地址之下时自动附带该厂商 Key（meta.authKey 优先，覆盖模型级独立 Key）；
       * 「一键补转存」无 meta 时按 URL 前缀回退配置 Key，无需在项目里存任何密钥 */
      if (!isData) {
        const vp = (this.prefs().videoProfiles || []).find(p => p && p.baseUrl && u.startsWith(String(p.baseUrl).replace(/\/+$/, '') + '/'));
        if (vp) {
          const key = String(mt.authKey || vp.apiKey || '').trim();
          if (key) payload.fetchHeaders = { authorization: 'Bearer ' + key };
        }
      }
      const r = await Cloud.req('POST', '/api/media/transfer', payload);
      if (!r || !r.ok || !r.url) throw new Error('转存接口返回异常');
      if (r.base) { const c = cloudCfg(); c.mediaBase = String(r.base); saveCloudCfg(c); }
      return { url: String(r.url), ok: true, srcUrl: isData ? '' : u };
    } catch (e) {
      this.logError('媒体转存', '转存 R2 失败，保留原 URL（可在设置→数据管理一键补转存）：' + e.message, u.slice(0, 200));
      return { url: u, ok: false, error: e.message, srcUrl: isData ? '' : u };
    }
  },
  /* 项目内全部媒体记录：定妆图 / 上传参考图 / 产品图 / 分镜图 / 视频（prevUrl 历史版本不参与） */
  mediaRecords(doc) {
    const recs = [];
    (doc.characters || []).forEach(c => {
      (c.refImages || []).forEach(img => { if (img && img.url) recs.push({ rec: img, kind: 'character', label: '角色「' + (c.name || '角色') + '」定妆图' }); });
      (c.refUploads || []).forEach(img => { if (img && img.url) recs.push({ rec: img, kind: 'character-ref', label: '角色「' + (c.name || '角色') + '」上传参考图' }); });
    });
    ((doc.product && doc.product.assets) || []).forEach(a => { if (a && a.url) recs.push({ rec: a, kind: 'product', label: '产品图' }); });
    (doc.shots || []).forEach(s => {
      const segs = (Array.isArray(s.storyboards) && s.storyboards.length) ? s.storyboards : [];
      if (segs.length) segs.forEach((sb, i) => { if (sb && sb.url) recs.push({ rec: sb, kind: 'storyboard', label: s.id + ' 第' + (i + 1) + '段分镜图' }); });
      else if (s.storyboard && s.storyboard.url) recs.push({ rec: s.storyboard, kind: 'storyboard', label: s.id + ' 分镜图' });
      if (s.video && s.video.url) recs.push({ rec: s.video, kind: 'video', label: s.id + ' 视频' });
    });
    return recs;
  },
  /* 待转存判定：有 URL 且未标记转存成功、不在 R2 上；m3u8 不支持转存不算待转存 */
  mediaPending(rec) {
    const u = String((rec && rec.url) || '');
    if (!u || rec.transferred === true) return false;
    const base = cloudCfg().mediaBase;
    if (base && u.startsWith(base + '/')) return false;
    if (u.startsWith('data:')) return true;
    return /^https?:\/\//i.test(u) && !/\.m3u8(\?|$)/i.test(u);
  },
  mediaStats() {
    let done = 0, pending = 0;
    const base = cloudCfg().mediaBase;
    this.list().forEach(x => {
      const d = this.load(x.id); if (!d) return;
      this.mediaRecords(d).forEach(({ rec }) => {
        if (this.mediaPending(rec)) pending++;
        else if (rec.transferred === true || (base && String(rec.url).startsWith(base + '/'))) done++;
        // m3u8 等不支持转存的记录两边都不计
      });
    });
    return { done, pending };
  },
  /* R2 存储用量：Worker /api/media/stats 服务端实时汇总（绑定 list()，无需 API 密钥）；
   * 结果缓存本机 alien:cloud（永不上云），设置页展示已用 / 剩余 / 文件数与查询时间 */
  mediaUsage() { return cloudCfg().mediaUsage || null; },
  async queryMediaUsage() {
    const r = await Cloud.mediaUsage();
    const c = cloudCfg();
    c.mediaUsage = { bytes: Number(r.bytes) || 0, objects: Number(r.objects) || 0, quota: Number(r.quotaBytes) || 10737418240, truncated: !!r.truncated, at: Date.now() };
    saveCloudCfg(c);
    return c.mediaUsage;
  },
  fmtBytes(n) {
    const b = Number(n) || 0;
    if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
    if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
    if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
    return b + ' B';
  },
  /* 一键补转存：扫描全部项目未转存媒体逐个转存（含历史旧链接，已过期会失败留痕）；
   * 成功的记录原位替换为永久 URL 并标记 transferred，按项目落盘一次 */
  async retryMediaTransfer(onProgress) {
    if (!cloudCfg().enabled) throw new Error('请先启用云端存储（媒体转存依赖你的 Worker）');
    const jobs = [];
    this.list().forEach(x => {
      const d = this.load(x.id); if (!d) return;
      this.mediaRecords(d).forEach(({ rec, kind, label }) => { if (this.mediaPending(rec)) jobs.push({ doc: d, rec, kind, label }); });
    });
    let ok = 0, fail = 0;
    const touched = new Set();
    for (let i = 0; i < jobs.length; i++) {
      const j = jobs[i];
      if (onProgress) onProgress({ done: i, total: jobs.length, label: j.doc.id + ' ' + j.label });
      const m = await this.transferMedia(j.rec.url, { projectId: j.doc.id, kind: j.kind });
      if (m.ok) {
        j.rec.url = m.url; j.rec.transferred = true;
        if (m.srcUrl) j.rec.srcUrl = m.srcUrl;
        ok++; touched.add(j.doc);
      } else {
        fail++;
        this.logError('媒体转存', j.doc.id + ' ' + j.label + ' 补转存失败：' + (m.error || '已跳过'), String(j.rec.url).slice(0, 160));
      }
    }
    touched.forEach(d => this.save(d));
    return { ok, fail, total: jobs.length };
  },

  /* ---------- R2 旧文件物理清理 ----------
   * 重新生成替换旧版本 / 删除图片记录 / 删除项目时，把旧 R2 文件物理删除，节省 10GB 免费额度。
   * 安全口径：① 只删本桶 media/ 前缀文件；② 删前跨项目引用检查——复制 / 导入的项目共享同一
   * 文件时不删（仍被引用的移出队列，将来对方删除时会重新入队）；③ 待清理队列存本机 alien:cloud，
   * 关页 / 断网不丢，下次启动自动重试；④ 清理失败不阻塞业务，仅记错误日志。 */
  mediaUrlsInUse() {
    const urls = new Set();
    this.list().forEach(x => {
      const d = this.load(x.id); if (!d) return;
      this.mediaRecords(d).forEach(({ rec }) => { if (rec.url) urls.add(rec.url); });
      (d.shots || []).forEach(s => {
        (Array.isArray(s.storyboards) ? s.storyboards : []).forEach(sb => { if (sb && sb.prevUrl) urls.add(sb.prevUrl); });
        if (s.storyboard && s.storyboard.prevUrl) urls.add(s.storyboard.prevUrl);
        if (s.video && s.video.prevUrl) urls.add(s.video.prevUrl);
      });
    });
    this.voiceList().forEach(v => { if (v.sample.url) urls.add(v.sample.url); }); // 音色试音样本（存 prefs，不在项目文档里）
    this.charLibList().forEach(c => c.refImages.forEach(i => { if (i.url) urls.add(i.url); })); // 全局角色库参考图（存 prefs）
    return urls;
  },
  /* 入队并尽力立即清理（fire-and-forget 调用，内部吞错留痕） */
  async cleanupMedia(urls) {
    try {
      const cfg = cloudCfg();
      const cand = [...new Set((urls || []).filter(u => typeof u === 'string' && cfg.mediaBase && u.startsWith(cfg.mediaBase + '/media/')))];
      if (!cand.length) return { deleted: 0 };
      const c = cloudCfg();
      const trash = Array.isArray(c.mediaTrash) ? c.mediaTrash : [];
      cand.forEach(u => { if (!trash.includes(u)) trash.push(u); });
      c.mediaTrash = trash.slice(-500);
      saveCloudCfg(c);
      if (!c.enabled) return { deleted: 0, queued: cand.length }; // 停用云端：只入队，重新启用后启动时清理
      return await this.flushMediaTrash();
    } catch (e) {
      this.logError('媒体清理', 'R2 旧文件清理异常（不影响数据）：' + e.message);
      return { deleted: 0 };
    }
  },
  /* 清空待清理队列：引用检查后批量物理删除；被其他项目引用的移出队列不删 */
  async flushMediaTrash() {
    const cfg = cloudCfg();
    if (!cfg.enabled) return { deleted: 0 };
    let trash = (cfg.mediaTrash || []).slice();
    if (!trash.length) return { deleted: 0 };
    if (!cfg.mediaBase) {
      try { const h = await Cloud.health(); if (h && h.mediaBase) { const c = cloudCfg(); c.mediaBase = String(h.mediaBase); saveCloudCfg(c); } } catch (e) { /* 健康检查失败走下方留痕 */ }
    }
    const base = cloudCfg().mediaBase;
    trash = base ? trash.filter(u => typeof u === 'string' && u.startsWith(base + '/media/')) : [];
    if (!trash.length) { const c = cloudCfg(); c.mediaTrash = []; saveCloudCfg(c); return { deleted: 0 }; }
    const inUse = this.mediaUrlsInUse();
    const toDelete = trash.filter(u => !inUse.has(u));
    // 仍被其他项目引用的移出队列不删：对方删除该引用时会重新入队，届时再物理删除
    if (!toDelete.length) { const c = cloudCfg(); c.mediaTrash = (c.mediaTrash || []).filter(u => !trash.includes(u)); saveCloudCfg(c); return { deleted: 0 }; }
    try {
      for (let i = 0; i < toDelete.length; i += 200) await Cloud.req('POST', '/api/media/delete', { urls: toDelete.slice(i, i + 200) });
      const c = cloudCfg(); c.mediaTrash = (c.mediaTrash || []).filter(u => !trash.includes(u)); saveCloudCfg(c);
      return { deleted: toDelete.length };
    } catch (e) {
      const c = cloudCfg(); c.mediaTrash = [...new Set((c.mediaTrash || []).filter(u => !trash.includes(u)).concat(toDelete))]; saveCloudCfg(c); // 失败项留队列重试，被引用项移出
      this.logError('媒体清理', 'R2 旧文件删除失败，已留待清理队列（下次打开自动重试）：' + e.message, toDelete.join(',').slice(0, 200));
      return { deleted: 0, error: e.message };
    }
  },

  /* ---------- R2 孤儿文件清理 ----------
   * R2 中存在但云端任何记录都不再引用的文件（删除失败 / 转存成功后项目保存失败的残留）。
   * 对比在服务端完成（R2 列举 × D1 全部记录）；扫描 / 清理前先把本机未同步修改补传云端，
   * 避免仅本机记录引用的文件被误判为孤儿；上传未满 24 小时的新文件由服务端自动跳过。 */
  async scanMediaOrphans() {
    if (!cloudCfg().enabled) throw new Error('请先启用云端存储（异常文件清理依赖你的 Worker）');
    if (Store.pendingCount()) await Store.flush();
    if (Store.pendingCount()) throw new Error('本机仍有未同步修改（可能网络异常），请等同步成功后再清理，避免误判');
    return await Cloud.req('POST', '/api/media/orphans', { dryRun: true });
  },
  async cleanMediaOrphans() {
    if (!cloudCfg().enabled) throw new Error('请先启用云端存储（异常文件清理依赖你的 Worker）');
    if (Store.pendingCount()) await Store.flush();
    if (Store.pendingCount()) throw new Error('本机仍有未同步修改（可能网络异常），请等同步成功后再清理，避免误判');
    return await Cloud.req('POST', '/api/media/orphans', { dryRun: false });
  },

  /* ---------- 项目文档 ---------- */
  /* 目标镜头数量：完全由用户决定（1-20），默认 1；单镜时长 = 总时长 ÷ 镜头数，不受模型上限约束 */
  shotCountRange() {
    return { min: 1, max: 20, def: 1 };
  },
  newDoc(basics) {
    const now = Date.now();
    const scr = this.shotCountRange(); // 镜头数由用户决定，默认 1
    const scn = Math.round(Number(basics.shotCount));
    return {
      schemaVersion: 1, id: this.newId(), name: basics.name || '未命名项目',
      status: 'draft', archived: false, createdAt: now, updatedAt: now,
      basics: { ratio: basics.ratio || '9:16', platform: basics.platform || '视频号', style: basics.style || this.styles()[0] || '写实', videoMode: ['process', 'knowledge'].includes(basics.videoMode) ? basics.videoMode : 'character', sellingPoints: basics.sellingPoints || '', durationTarget: Number(basics.durationTarget) || 30, productName: basics.productName || '', topic: basics.topic || '', audience: basics.audience || '', positioning: basics.positioning || '', ideaCount: Math.min(20, Math.max(1, Math.round(Number(basics.ideaCount) || 5))), targetChars: (n => n > 0 ? n : Math.floor((Number(basics.durationTarget) || 30) * 6))(Math.max(0, Math.round(Number(basics.targetChars !== undefined ? basics.targetChars : basics.minChars) || 0))), shotCount: scn >= scr.min && scn <= scr.max ? scn : scr.def, segMax: this.segMax({ basics: { segMax: basics.segMax } }), shotDurMax: this.shotDurMax({ basics: { shotDurMax: basics.shotDurMax } }), aiConcurrency: this.aiConc({ basics: { aiConcurrency: basics.aiConcurrency } }) },
      idea: null, ideas: [],
      charRecos: [],
      operation: null, audit: null,
      script: { text: '', source: 'manual', format: 'solo', brief: null, directorNote: null, compliance: { result: 'pending', risks: [], releasedBy: '', releasedAt: 0, note: '' }, speechRate: { limit: 6, maxActual: 0, passed: true }, snapshots: [], confirmedAt: 0, narratorVoice: { type: '', desc: '' } },
      character: { name: '', profile: { appearance: '', personality: '', details: '' }, voice: { type: '', desc: '' }, refImages: [], locked: false, lockedAt: 0 },
      characters: [{ id: 'c1', name: '', profile: { appearance: '', personality: '', details: '' }, voice: { type: '', desc: '' }, refImages: [], locked: false, lockedAt: 0 }],
      product: { name: basics.productName || '', assets: [], selectedRefIds: [] },
      shots: [],
      pilot: { shotId: '', status: 'pending', confirmedAt: 0 },
      generation: { concurrency: 2, maxRetry: 2, batchStatus: 'idle', videoModel: '' },
      export: { lastExportAt: 0, subsetShotIds: [] }
    };
  },
  newShot(seq, fields) {
    return Object.assign({
      id: 'S' + String(seq).padStart(2, '0'), seq, duration: 5, dialogue: '', scene: '', note: '',
      shotSize: '', camera: '', lighting: '', transition: '',
      characterIds: [], emotion: '', ambient: '', stage: '',
      segments: [],
      prompt: { text: '', status: 'draft', snapshots: [], segs: [] },  // segs: 按分镜编排段逐条存提示词；每项 { segId, text, status, snapshots }；text 为聚合视图兼容旧链路
      storyboards: [],  // 按分镜编排段逐张存图；每项 { segId, status, url, attempts, confirmed, transferred, srcUrl, prevUrl }
      storyboard: { status: 'pending', url: '', attempts: 0, confirmed: false },  // 兼容位：聚合视图，url=首段图，confirmed=全部段确认
      video: { status: 'pending', url: '', version: 0, taskId: '', attempts: 0, model: '' },
      review: { result: 'pending', checklist: { characterMatch: false, productMatch: false, actionMatch: false, subtitleSafe: false, noViolation: false }, failReason: '', note: '' }
    }, fields || {});
  },
  /* ---------- 段内 1–2 秒画面节拍（beats） ----------
   * 三层结构：镜头（1 次视频生成）→ 分镜编排段（叙事节拍，最多 segMax 段）→ 画面节拍（每段按 1–2 秒细分）。
   * 每个节拍带相对本镜头的时间轴 start/end、画面描述、景别、机位/运镜、光影、关键帧标记与该拍台词；
   * 台词按 1–2 秒节拍归属，段级 dialogue 为各拍汇总（供下游配音/语速口径）；
   * 旧项目无 beats 时由 normalizeBeats 基于段级字段生成 1–2 秒骨架并把段级台词按拍分配，提示词与 UI 统一按微节拍展开。 */
  BEAT_DUR_MIN: 1,
  BEAT_DUR_MAX: 2,
  BEAT_FAST_MIN: 0.5, // 换人密集快拍的最短时长：轮次多于段秒数时允许每拍不足 1 秒，但不短于 0.5 秒
  /* 拍数上限：常规=段秒数（每拍≥1 秒）；换人密集放宽到说话人轮次数（一人一拍），封顶段秒数÷0.5 */
  beatCap(span, turns) {
    return Math.min(Math.max(1, Math.floor(span / this.BEAT_FAST_MIN)), Math.max(span, Number(turns) || 0));
  },
  /* 把 [start,end) 均分为若干 1–2 秒节拍边界，尽量每拍 2 秒、末拍 1–2 秒（例：7 秒 → 0-2/2-4/4-6/6-7） */
  beatTimes(start, end) {
    const a = Math.max(0, Math.round(Number(start) || 0));
    const b = Math.max(a + 1, Math.round(Number(end) || (a + 5)));
    const span = b - a;
    const n = Math.max(1, Math.ceil(span / this.BEAT_DUR_MAX));
    const times = [a];
    for (let i = 1; i < n; i++) times.push(a + i * this.BEAT_DUR_MAX);
    times.push(b);
    return times;
  },
  newBeat(seq, fields) {
    return Object.assign({
      id: 'B' + String(seq).padStart(2, '0'), start: 0, end: 2,
      scene: '', shotSize: '', camera: '', lighting: '', dialogue: '', key: false
    }, fields || {});
  },
  splitBeats(start, end, tpl) {
    const t = tpl || {};
    const times = this.beatTimes(start, end);
    return times.slice(0, -1).map((s, i) => this.newBeat(i + 1, {
      start: s, end: times[i + 1],
      scene: String(t.scene || '').trim(), shotSize: String(t.shotSize || '').trim(),
      camera: String(t.camera || '').trim(), lighting: String(t.lighting || '').trim(),
      dialogue: '', key: i === 0
    }));
  },
  /* 把段级台词按「角色名：」标注切成说话人轮次（同一人连续多句合并为一轮）。
   * 通用标注口径（不依赖项目角色表）：行首/句首/逗号后的「姓名：」；无标注整段视为一轮（旁白）。 */
  beatTurns(dialogue) {
    const raw = String(dialogue || '').trim();
    if (!raw) return [];
    const re = /(^|[。！？!?；;，,\n\s])([一-龥A-Za-z·]{1,8})\s*[：:]/g;
    const marks = [];
    let m;
    while ((m = re.exec(raw))) marks.push({ who: m[2], at: m.index + m[1].length, end: m.index + m[0].length });
    if (!marks.length) return [{ who: '', text: raw }];
    const parts = [];
    let last = 0, cur = '';
    for (const mk of marks) {
      const seg = raw.slice(last, mk.at).trim();
      if (seg) parts.push({ who: cur, text: seg });
      cur = mk.who; last = mk.end;
    }
    const tail = raw.slice(last).trim();
    if (tail) parts.push({ who: cur, text: tail });
    const turns = [];
    parts.forEach(p => {
      const t = turns[turns.length - 1];
      if (t && t.who === p.who) t.text += p.text;
      else turns.push({ who: p.who, text: p.text });
    });
    return turns;
  },
  /* 把 n 个节拍铺满 [start,end]（严禁外扩段边界）：n≤秒数时整秒铺设（base=floor(span/n)，余数前置 +1 秒）；
   * n>秒数（换人密集快拍，n 已被 beatCap 限到 ≤秒数÷0.5）时按 0.1 秒精度等分，每拍可不足 1 秒 */
  retimeBeats(beats, start, end) {
    if (!Array.isArray(beats) || !beats.length) return beats;
    const a = Math.max(0, Math.round(Number(start) || 0));
    const b = Math.max(a + 1, Math.round(Number(end) || (a + beats.length)));
    const span = b - a, n = beats.length;
    if (n > span) {
      let t = a;
      beats.forEach((bt, i) => {
        const e = i === n - 1 ? b : Math.round((a + span * (i + 1) / n) * 10) / 10;
        bt.start = t; bt.end = e; t = e;
        bt.id = 'B' + String(i + 1).padStart(2, '0');
      });
      return beats;
    }
    const base = Math.max(1, Math.floor(span / n));
    let rem = span - base * n, t = a;
    beats.forEach((bt, i) => {
      const d = base + (rem > 0 ? 1 : 0); if (rem > 0) rem--;
      bt.start = t; bt.end = t + d; t = bt.end;
      bt.id = 'B' + String(i + 1).padStart(2, '0');
    });
    return beats;
  },
  /* 把段级台词分配到 beats（骨架兜底 / 重拆用，AI 逐拍会再精细归属）：
   * 硬规则「一拍仅一位说话人」——先按说话人切轮次，每轮独占连续若干拍（按字数占比分拍，轮内整句按中点归属）；
   * 轮次多于段秒数时补拍到轮次数（快拍：每拍可不足 1 秒、最短 0.5 秒，总时长不变）；单说话人仍按整句中点落拍。 */
  spreadDialogue(beats, dialogue) {
    const dlg = String(dialogue || '').trim();
    if (!dlg || !Array.isArray(beats) || !beats.length) return beats;
    const weight = s => s.replace(/\s/g, '').length;
    const sentencesOf = t => (t.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) || [t]).map(s => s.trim()).filter(Boolean);
    /* 整句不拆散：句子中点落在哪拍的时长区间就归属哪拍 */
    const assign = (group, sentences) => {
      const total = sentences.reduce((a, s) => a + weight(s), 0) || 1;
      const span = (group[group.length - 1].end - group[0].start) || 1;
      const buckets = group.map(() => []);
      let cum = 0;
      sentences.forEach(s => {
        const w = weight(s), mid = cum + w / 2;
        let target = group.length - 1, run = 0;
        for (let i = 0; i < group.length; i++) {
          const bw = total * ((group[i].end - group[i].start) / span);
          if (mid <= run + bw) { target = i; break; }
          run += bw;
        }
        buckets[target].push(s);
        cum += w;
      });
      return buckets;
    };
    const turns = this.beatTurns(dlg);
    const speakers = new Set(turns.map(t => t.who)).size;
    const start = beats[0].start, end = beats[beats.length - 1].end;
    const span = Math.max(1, end - start);
    if (speakers <= 1 || turns.length > Math.floor(span / this.BEAT_FAST_MIN)) {
      /* 单说话人，或轮次连 0.5 秒快拍都装不下的极端段：整段按中点落拍（暂允许多人同拍） */
      const buckets = assign(beats, sentencesOf(dlg));
      beats.forEach((b, i) => { b.dialogue = buckets[i].join(''); });
      return beats;
    }
    /* 多说话人：每轮至少 1 拍，拍数不足时补到轮次数（上限 beatCap：换人密集允许 <1 秒快拍，最短 0.5 秒） */
    const target = Math.min(this.beatCap(span, turns.length), Math.max(beats.length, turns.length, Math.ceil(span / this.BEAT_DUR_MAX)));
    while (beats.length < target) {
      const lb = beats[beats.length - 1];
      beats.push(this.newBeat(beats.length + 1, { scene: lb.scene, shotSize: lb.shotSize, camera: lb.camera, lighting: lb.lighting, dialogue: '', key: false }));
    }
    this.retimeBeats(beats, start, end);
    /* 每轮分拍：先各 1 拍，剩余按字数占比（最大余数法） */
    const totalW = turns.reduce((a, t) => a + weight(t.text), 0) || 1;
    const extra = beats.length - turns.length;
    const shares = turns.map(t => extra * weight(t.text) / totalW);
    const alloc = shares.map(s => 1 + Math.floor(s));
    let used = alloc.reduce((a, b) => a + b, 0);
    const order = shares.map((s, i) => ({ i, r: s - Math.floor(s) })).sort((a, b) => b.r - a.r);
    for (let k = 0; used < beats.length && order.length; k = (k + 1) % order.length) { alloc[order[k].i]++; used++; }
    let bi = 0;
    turns.forEach((t, ti) => {
      const group = beats.slice(bi, bi + alloc[ti]);
      const buckets = assign(group, sentencesOf(t.text));
      group.forEach((b, i) => { b.dialogue = buckets[i].length ? (t.who ? t.who + '：' : '') + buckets[i].join('') : ''; });
      bi += alloc[ti];
    });
    return beats;
  },
  /* 一拍仅一位说话人（含旁白）：发现某拍混入两位说话人时，把整段台词按说话人轮次重新分拍，
   * 保证换人必换拍；AI 逐拍 / 手动编辑 / 旧数据统一在 normalizeBeats 收口校验。 */
  sanitizeBeatSpeakers(seg) {
    const beats = this.beatsOf(seg);
    if (!beats.length) return seg;
    const mixed = beats.some(b => new Set(this.beatTurns(b.dialogue).map(t => t.who)).size > 1);
    if (!mixed) return seg;
    const full = beats.map(b => String(b.dialogue || '').trim()).filter(Boolean).join(' ');
    beats.forEach(b => { b.dialogue = ''; });
    this.spreadDialogue(beats, full);
    /* 不回写 seg.dialogue：段级台词是按剧本行号构造的权威原文（一行一句，覆盖校验按行计数）；
     * 拍级清洗只调整拍内归属，若用空格拼接回写会合并换行、导致覆盖校验误报（如 52 行被数成 49 行） */
    if (!beats.some(b => b.key)) beats[0].key = true;
    return seg;
  },
  /* 段级口播＝各拍台词按行汇总（一行一拍，保留「一行一句台词」的行结构，覆盖校验按行计数；空格拼接会把多行并成一行）；
   * 台词按拍维护，段级只做总览与下游配音/语速口径 */
  syncSegDialogue(seg) {
    if (!seg) return seg;
    seg.dialogue = this.beatsOf(seg).map(b => String(b.dialogue || '').trim()).filter(Boolean).join('\n');
    return seg;
  },
  /* 段级时间轴或字段变化后对齐节拍：拍数合法（常规每拍 1–2 秒；换人密集允许 <1 秒快拍，上限=轮次数且每拍≥0.5 秒）时
   * 保留逐拍内容与关键帧、仅重铺时间轴；拍数越界才重建骨架，新增拍继承段级/前拍导演字段 */
  normalizeBeats(seg) {
    if (!seg) return seg;
    const start = Math.max(0, Math.round(Number(seg.start) || 0));
    const end = Math.max(start + 1, Math.round(Number(seg.end) || (start + 5)));
    seg.start = start; seg.end = end;
    const times = this.beatTimes(start, end);
    const minN = times.length - 1, span = end - start;
    const maxN = this.beatCap(span, this.beatTurns(seg.dialogue).length);
    const prev = Array.isArray(seg.beats) ? seg.beats.filter(b => b && typeof b === 'object') : [];
    const tpl = { scene: seg.scene, shotSize: seg.shotSize, camera: seg.camera, lighting: seg.lighting };
    if (!prev.length) { seg.beats = this.splitBeats(start, end, tpl); this.spreadDialogue(seg.beats, seg.dialogue); this.sanitizeBeatSpeakers(seg); return seg; }
    if (prev.length >= minN && prev.length <= maxN) {
      seg.beats = prev.map((old, i) => this.newBeat(i + 1, {
        scene: String(old.scene || '').trim(), shotSize: String(old.shotSize || '').trim(),
        camera: String(old.camera || '').trim(),
        lighting: String(old.lighting || '').trim() || String(tpl.lighting || '').trim(),
        dialogue: String(old.dialogue != null ? old.dialogue : '').trim(), key: !!old.key
      }));
      this.retimeBeats(seg.beats, start, end);
    } else {
      seg.beats = times.slice(0, -1).map((s, i) => {
        const old = prev[i] || {};
        const fallback = prev[prev.length - 1] || {};
        const pick = (k) => String(old[k] != null ? old[k] : (i === 0 ? (tpl[k] || fallback[k] || '') : (fallback[k] || tpl[k] || ''))).trim();
        return this.newBeat(i + 1, {
          start: s, end: times[i + 1],
          scene: pick('scene'), shotSize: pick('shotSize'), camera: pick('camera'),
          lighting: pick('lighting'), dialogue: String(old.dialogue != null ? old.dialogue : '').trim(),
          key: !!old.key
        });
      });
    }
    if (String(seg.dialogue || '').trim() && !seg.beats.some(b => String(b.dialogue || '').trim())) this.spreadDialogue(seg.beats, seg.dialogue);
    if (!seg.beats.some(b => b.key)) seg.beats[0].key = true;
    this.sanitizeBeatSpeakers(seg);
    return seg;
  },
  /* 用户手动「按 1–2 秒重拆」：用该段当前字段重建节拍骨架，台词按拍重新分配 */
  rebuildBeats(seg) {
    if (!seg) return seg;
    seg.beats = this.splitBeats(seg.start, seg.end, seg);
    this.spreadDialogue(seg.beats, seg.dialogue);
    return seg;
  },
  beatsOf(seg) {
    return (seg && Array.isArray(seg.beats) && seg.beats.length) ? seg.beats : [];
  },
  keyBeat(seg) {
    const list = this.beatsOf(seg);
    return list.find(b => b.key) || list[0] || null;
  },
  /* 分镜编排（镜头内分段）：带时间轴 start/end（相对本镜头 0 起），画面/导演字段落在分段上，台词按段内 1–2 秒节拍归属、段级 dialogue 为汇总；
   * 段内 beats[] 再按 1–2 秒拆成逐拍画面描述 / 景别 / 机位运镜 / 台词；
   * 出场角色 / 说话人 / 阶段沿用镜头层，保证同一视频片段内人物与产品一致 */
  newSegment(seq, fields) {
    const seg = Object.assign({
      id: 'G' + String(seq).padStart(2, '0'), start: 0, end: 5,
      dialogue: '', scene: '', shotSize: '', camera: '', lighting: '', transition: '', emotion: '', ambient: '',
      beats: []
    }, fields || {});
    return this.normalizeBeats(seg);
  },
  newStoryboardItem(segId, fields) {
    return Object.assign({ segId, status: 'pending', url: '', attempts: 0, confirmed: false, transferred: false, srcUrl: '', prevUrl: '' }, fields || {});
  },
  /* 按当前 segments 对齐分镜图数组：保留同 segId 已有图，删除已不存在的段，新增段补空。
   * 兼容旧数据：无 storyboards 但 storyboard.url 有值时，把该图迁移到第一段作为起点。 */
  alignStoryboards(shot) {
    if (!shot) return;
    if (!Array.isArray(shot.storyboards)) shot.storyboards = [];
    const segs = Array.isArray(shot.segments) && shot.segments.length
      ? shot.segments
      : [{ id: 'G01', start: 0, end: Number(shot.duration) || 5 }]; // 无编排段的旧镜头：退化为单段
    // 按位置对齐（段 ID 会被重新编号，按 segId 匹配会错配）：第 i 张图对应第 i 段
    const prev = shot.storyboards.slice();
    shot.storyboards = segs.map((g, i) => {
      const it = this.newStoryboardItem(g.id, prev[i] || {});
      it.segId = g.id; // segId 始终跟随当前段的实际编号
      return it;
    });
    // 旧数据迁移：单张 storyboard.url → 第一段
    if (shot.storyboard && shot.storyboard.url && !shot.storyboards[0].url) {
      Object.assign(shot.storyboards[0], {
        status: shot.storyboard.status || 'success', url: shot.storyboard.url,
        attempts: shot.storyboard.attempts || 0, confirmed: !!shot.storyboard.confirmed,
        transferred: !!shot.storyboard.transferred, srcUrl: shot.storyboard.srcUrl || '', prevUrl: shot.storyboard.prevUrl || ''
      });
    }
    this.syncStoryboardMaster(shot);
  },
  /* 段图是否「当前可用」（唯一口径）：invalidateShot 会保留 url 供重生成时替换与物理清理，
   * 但把 status 置 pending、confirmed 置 false，所以「有 url」不等于「可用」。
   * 旧数据没有 status 字段，只要有合法公网 url 就沿用（兼容历史项目）。 */
  sbReady(x) { return !!(x && /^https?:\/\//.test(x.url || '') && (x.status == null || x.status === 'success')); },
  /* 聚合视图：storyboard.url = 首张可用段图；confirmed = 全部段均已生成且确认。
   * 保留 storyboard 字段是为了让所有既有引用（缺图校验/失效/stepper/媒体统计）零改动继续工作。 */
  syncStoryboardMaster(shot) {
    const list = Array.isArray(shot.storyboards) ? shot.storyboards : [];
    const first = list.find(x => this.sbReady(x)) || null;
    shot.storyboard = shot.storyboard || this.newStoryboardItem('G01');
    shot.storyboard.url = first ? first.url : '';
    shot.storyboard.status = first ? 'success' : 'pending';
    shot.storyboard.transferred = first ? !!first.transferred : false;
    shot.storyboard.srcUrl = first ? (first.srcUrl || '') : '';
    shot.storyboard.prevUrl = first ? (first.prevUrl || '') : '';
    shot.storyboard.attempts = list.reduce((a, x) => a + (Number(x && x.attempts) || 0), 0);
    shot.storyboard.confirmed = list.length > 0 && list.every(x => x && x.confirmed && this.sbReady(x));
  },
  /* 本镜头所有「当前可用」段图及其真实段序（唯一口径）。失效段图（status=pending，url 仍在）不算可用：
   * 否则第 5 步改镜头后，第 8 步仍把过期旧图当参考图下发，且步骤条第 7 步 / 缺图提醒都会误判「已出齐」。
   * 必须带 segIndex：过滤后数组的下标不等于段号（第 1 段失效时，剩余 3 张是第 2/3/4 段），
   * 用下标当段号写进 @图片N 说明会让模型把画面对到错误时间段与错误角色。 */
  storyboardRefs(shot) {
    const list = Array.isArray(shot && shot.storyboards) ? shot.storyboards : [];
    const segs = Array.isArray(shot && shot.segments) ? shot.segments : [];
    /* segIndex 必须按分镜段在剧情里的真实顺序（shot.segments）算，不能用生成先后的数组位置：
     * 否则先点 G03 再点 G01 时，图与「第N段」标签 / @图片N 时间轴错位，视频会把错图配到错剧情段。
     * 按 segIndex 排序后 @图片N 顺序与【分镜序列】时间轴一致（前缀与下发同源于 videoRefPlan，编号不会漂移）。 */
    const out = list.map((x, i) => {
      const segId = (x && x.segId) || 'G' + String(i + 1).padStart(2, '0');
      const si = segs.findIndex(g => g && g.id === segId);
      return { url: this.sbReady(x) ? x.url : '', segIndex: si >= 0 ? si + 1 : i + 1, segId };
    }).filter(x => x.url);
    out.sort((a, b) => a.segIndex - b.segIndex);
    if (!out.length && shot && shot.storyboard && this.sbReady(shot.storyboard)) return [{ url: shot.storyboard.url, segIndex: 1, segId: 'G01' }];
    return out;
  },
  /* 兼容既有调用：只要 URL 列表（顺序与 storyboardRefs 一致） */
  storyboardUrls(shot) { return this.storyboardRefs(shot).map(x => x.url); },
  /* 段图说明标签：真实段号 + 该段出镜角色，供 @图片N 前缀与页面参考清单共用。
   * 视频阶段只以分镜图为视觉参考，明确每张图里有谁，模型才不会在单人段补出第二个人或把两人合并。 */
  storyboardLabel(doc, shot, ref, single) {
    const segs = Array.isArray(shot && shot.segments) ? shot.segments : [];
    const seg = segs[ref.segIndex - 1] || null;
    /* 段级显式出镜角色（含空选=空镜）时以勾选为准，与 videoRefPlan 的角色优先裁剪口径一致 */
    const cast = seg && Array.isArray(seg.characterIds)
      ? (doc.characters || []).filter(c => seg.characterIds.includes(c.id)).map(c => c.name || '角色').filter(Boolean)
      : (seg ? this.segCast(doc, shot, seg).map(c => c.name || '角色').filter(Boolean) : []);
    const who = cast.length ? '（出镜：' + cast.join('、') + '）' : this.isProcess(doc) ? '（无人出镜）' : '';
    /* 多段镜头只出了 1 张也要写真实段号：否则模型不知道这张画面对应时间轴哪一段 */
    return (single && segs.length <= 1 ? '分镜构图参考' : '第' + ref.segIndex + '段分镜构图参考') + who;
  },
  /* 第 7 步出图进度（唯一口径）：按第 5 步分镜编排段数逐镜统计，杜绝「首张段图代表全部」。
   * s.storyboard.url 只是聚合视图的首张有图段图，不能用来判断整步是否完成。
   * 供 UI.stepper 步骤完成判定与第 8 步批量生成缺图提醒共用，避免两处口径漂移。 */
  storyboardProgress(doc) {
    const shots = (doc && Array.isArray(doc.shots)) ? doc.shots : [];
    let need = 0, has = 0;
    const shorts = [];
    shots.forEach(s => {
      const n = (Array.isArray(s.segments) && s.segments.length) ? s.segments.length : 1;
      const h = Math.min(n, this.storyboardUrls(s).length);
      need += n; has += h;
      if (h < n) shorts.push({ id: s.id, need: n, has: h });
    });
    return { need, has, done: need > 0 && has === need, shorts };
  },
  /* ---------- 按段提示词（第六步，与第七步分镜图一一对应） ---------- */
  newPromptItem(segId, fields) {
    return Object.assign({ segId, text: '', status: 'draft', snapshots: [] }, fields || {});
  },
  /* 按当前 segments 对齐提示词数组：按位置对齐（段 ID 会重编号），保留已有段文本，新段补空。
   * 兼容旧数据：无 prompt.segs 但 prompt.text 有值时，把该文本迁移到第一段作为起点。 */
  alignPrompts(shot) {
    if (!shot) return;
    shot.prompt = shot.prompt || { text: '', status: 'draft', snapshots: [], segs: [] };
    if (!Array.isArray(shot.prompt.segs)) shot.prompt.segs = [];
    if (!Array.isArray(shot.prompt.snapshots)) shot.prompt.snapshots = [];
    const segs = Array.isArray(shot.segments) && shot.segments.length
      ? shot.segments
      : [{ id: 'G01', start: 0, end: Number(shot.duration) || 5 }];
    const prev = shot.prompt.segs.slice();
    shot.prompt.segs = segs.map((g, i) => {
      const it = this.newPromptItem(g.id, prev[i] || {});
      it.segId = g.id; // segId 始终跟随当前段的实际编号
      if (!Array.isArray(it.snapshots)) it.snapshots = [];
      return it;
    });
    // 旧数据迁移：镜头级 prompt.text → 第一段
    if (shot.prompt.text && !shot.prompt.segs[0].text) {
      shot.prompt.segs[0].text = shot.prompt.text;
      shot.prompt.segs[0].status = shot.prompt.status === 'confirmed' ? 'confirmed' : 'draft';
    }
    this.syncPromptMaster(shot);
  },
  /* 聚合视图：text = 各段提示词按段顺序拼接；status = 全部段确认。
   * 保留 prompt.text/status 是为了让视频生成 / stepper / 审核 / 列表徽章零改动继续工作。 */
  syncPromptMaster(shot) {
    const list = Array.isArray(shot && shot.prompt && shot.prompt.segs) ? shot.prompt.segs : [];
    if (!list.length) return;
    const texts = list.map(x => x && String(x.text || '').trim()).filter(Boolean);
    if (texts.length) shot.prompt.text = texts.join('\n\n');
    shot.prompt.status = list.every(x => x && x.status === 'confirmed' && String(x.text || '').trim()) ? 'confirmed' : 'draft';
  },
  /* 某镜头提示词是否全部段确认（段级完成判定；无段时退化为聚合 text+status） */
  promptDone(s) {
    const list = (Array.isArray(s && s.prompt && s.prompt.segs) && s.prompt.segs.length) ? s.prompt.segs : [];
    if (!list.length) return !!(s && s.prompt && s.prompt.status === 'confirmed' && String(s.prompt.text || '').trim());
    return list.every(x => x && x.status === 'confirmed' && String(x.text || '').trim());
  },
  promptSegById(s, segId) {
    const list = Array.isArray(s && s.prompt && s.prompt.segs) ? s.prompt.segs : [];
    return list.find(x => x && x.segId === segId) || null;
  },
  setPromptSegText(doc, sid, segId, text) {
    const s = this.shotById(doc, sid); if (!s) return doc;
    const it = this.promptSegById(s, segId); if (!it) return doc;
    const t = String(text || '').trim();
    if (it.text !== t && (s.storyboard.url || s.video.url)) this.invalidateShot(s); // 改提示词→下游失效
    it.text = t; it.status = 'draft';
    this.syncPromptMaster(s);
    return this.save(doc);
  },
  confirmPromptSeg(doc, sid, segId) {
    const s = this.shotById(doc, sid); if (!s) return doc;
    const it = this.promptSegById(s, segId); if (!it) return doc;
    if (!String(it.text || '').trim()) throw new Error('该段提示词不能为空');
    it.status = 'confirmed';
    this.syncPromptMaster(s);
    return this.save(doc);
  },
  snapshotPromptSeg(doc, sid, segId) {
    const s = this.shotById(doc, sid); const it = s && this.promptSegById(s, segId);
    if (it) { it.snapshots.push({ id: 'SEG-SNAP-' + (it.snapshots.length + 1), text: it.text, savedAt: Date.now() }); this.save(doc); }
    return doc;
  },
  restorePromptSegSnapshot(doc, sid, segId, snapId) {
    const s = this.shotById(doc, sid); const it = s && this.promptSegById(s, segId);
    const sn = it && it.snapshots.find(x => x.id === snapId);
    if (sn && it) { if (it.text !== sn.text && (s.storyboard.url || s.video.url)) this.invalidateShot(s); it.text = sn.text; it.status = 'draft'; this.syncPromptMaster(s); this.save(doc); }
    return doc;
  },
  deletePromptSegSnapshot(doc, sid, segId, snapId) {
    const s = this.shotById(doc, sid); const it = s && this.promptSegById(s, segId);
    if (it) { it.snapshots = it.snapshots.filter(x => x.id !== snapId); this.save(doc); }
    return doc;
  },
  /* 由分镜编排派生镜头层台词 / 画面 / 情绪 / 环境音（供语速检查、摘要、提示词信息面板、配音清单与导出复用） */
  syncShotFromSegments(shot) {
    if (!shot || !Array.isArray(shot.segments) || !shot.segments.length) return shot;
    shot.segments.forEach((g, i) => { g.id = 'G' + String(i + 1).padStart(2, '0'); });
    shot.dialogue = shot.segments.map(g => String(g.dialogue || '').trim()).filter(Boolean).join(' ');
    shot.scene = shot.segments.map(g => String(g.scene || '').trim()).filter(Boolean).join('；');
    shot.emotion = (shot.segments.find(g => String(g.emotion || '').trim()) || {}).emotion || '';
    shot.ambient = Array.from(new Set(shot.segments.map(g => String(g.ambient || '').trim()).filter(Boolean))).join('；');
    return shot;
  },
  /* 镜头时长调整后按比例缩放分镜时间轴，保持各段相对占比；末段对齐到镜头时长 */
  rescaleSegments(shot, newDur) {
    if (!shot || !Array.isArray(shot.segments) || !shot.segments.length) return shot;
    const old = Number(shot.duration) || 0;
    const dur = Math.max(1, Number(newDur) || old || 1);
    const ratio = old > 0 ? dur / old : 1;
    let acc = 0;
    shot.segments.forEach((g, i) => {
      const s = Math.round(acc);
      acc += (Number(g.end) - Number(g.start)) * ratio;
      g.start = s;
      g.end = i === shot.segments.length - 1 ? dur : Math.round(acc);
      if (g.end <= g.start) g.end = g.start + 1;
      this.normalizeBeats(g);
    });
    shot.duration = dur;
    return shot;
  },
  /* 把分镜时间轴归一化到镜头时长：末段对齐且段间仅 ≤1 秒标注缝（AI 常用 0-10/11-20 含端点写法）时直接闭缝保留原边界；
   * 否则（增删分段 / 改时长）保留各段相对占比，从 0 起连续覆盖、末段对齐到镜头时长 */
  normalizeSegmentTimes(shot) {
    if (!shot || !Array.isArray(shot.segments) || !shot.segments.length) return shot;
    const segs = shot.segments;
    const totalSpan = segs.reduce((a, g) => a + Math.max(1, Number(g.end) - Number(g.start)), 0);
    const dur = Math.max(1, Number(shot.duration) || totalSpan);
    const snapOk = Number(segs[0].start) === 0 && Number(segs[segs.length - 1].end) === dur
      && segs.every(g => Number(g.end) > Number(g.start))
      && segs.every((g, i) => { if (!i) return true; const gap = Number(g.start) - Number(segs[i - 1].end); return gap >= 0 && gap <= 1; });
    if (snapOk) {
      segs.forEach((g, i) => {
        g.start = i === 0 ? 0 : Number(segs[i - 1].end);
        g.end = i === segs.length - 1 ? dur : Number(g.end);
        this.normalizeBeats(g);
      });
      return shot;
    }
    let acc = 0;
    segs.forEach((g, i) => {
      const span = Math.max(1, Number(g.end) - Number(g.start));
      const s = Math.round(acc);
      acc += span / totalSpan * dur;
      g.start = s;
      g.end = i === segs.length - 1 ? dur : Math.round(acc);
      if (g.end <= g.start) g.end = g.start + 1;
      this.normalizeBeats(g);
    });
    return shot;
  },
  load(id) {
    try {
      const d = JSON.parse(NB.get('alien:project:' + id) || 'null');
      if (d && this.migrateDoc) this.migrateDoc(d);
      return d;
    } catch (e) { return null; }
  },
  /* 兼容旧单角色数据结构 -> 多角色 */
  migrateDoc(d) {
    if (!d) return d;
    if (!Array.isArray(d.characters) || !d.characters.length) {
      const old = d.character;
      d.characters = [{
        id: 'c1',
        name: (old && old.name) || '', 
        profile: (old && old.profile) || { appearance: '', personality: '', details: '' },
        voice: (old && old.voice) || { type: '', desc: '' },
        refImages: (old && old.refImages) || [],
        locked: !!(old && old.locked),
        lockedAt: (old && old.lockedAt) || 0
      }];
      if (old) {
        d.character.name = old.name || '';
        d.character.profile = old.profile || { appearance: '', personality: '', details: '' };
        d.character.voice = old.voice || { type: '', desc: '' };
        d.character.refImages = old.refImages || [];
        d.character.locked = !!old.locked;
        d.character.lockedAt = old.lockedAt || 0;
      }
    }
    // 声音设定兼容旧项目：角色音色 / 旁白音色 / 镜头情绪与环境音
    (d.characters || []).forEach(c => {
      if (!c.voice) c.voice = { type: '', desc: '' };
      c.voice.type = c.voice.type || ''; c.voice.desc = c.voice.desc || '';
    });
    if (d.script && !d.script.format) d.script.format = 'solo';
    if (d.script && !d.script.narratorVoice) d.script.narratorVoice = { type: '', desc: '' };
    // 内容策划 / 选题 / 剧本附录字段兼容旧项目
    if (!d.generation) d.generation = { concurrency: 2, maxRetry: 2, batchStatus: 'idle', videoModel: '' };
    else d.generation.videoModel = d.generation.videoModel || '';
    if (d.basics) {
      d.basics.topic = d.basics.topic || ''; d.basics.audience = d.basics.audience || ''; d.basics.positioning = d.basics.positioning || '';
      d.basics.videoMode = ['process', 'knowledge'].includes(d.basics.videoMode) ? d.basics.videoMode : 'character';
      d.basics.ideaCount = Math.min(20, Math.max(1, Math.round(Number(d.basics.ideaCount) || 5)));
      // 目标镜头数量：用户自主决定（1-20），加载不再强制改值；仅非法值 / 旧版三档粒度（shotPace）折算兜底
      const r = this.shotCountRange();
      let n = Math.round(Number(d.basics.shotCount));
      if (!(n >= r.min && n <= r.max)) {
        const t = Number(d.basics.durationTarget) || 30;
        const legacy = { long: r.min, standard: Math.ceil(t / 8), fast: Math.ceil(t / 5) }[d.basics.shotPace];
        n = legacy >= r.min && legacy <= r.max ? legacy : r.def;
      }
      d.basics.shotCount = n;
      delete d.basics.shotPace;
    }
    if (!('idea' in d)) d.idea = null;
    if (!Array.isArray(d.ideas)) d.ideas = [];
    if (!Array.isArray(d.charRecos)) d.charRecos = [];
    if (d.script && !('brief' in d.script)) d.script.brief = null;
    if (d.script && !('directorNote' in d.script)) d.script.directorNote = null;
    if (!('operation' in d)) d.operation = null;
    if (!('audit' in d)) d.audit = null;
    // 旧镜头没有出场角色字段：默认全部角色出场（与旧行为一致）
    const allIds = (d.characters || []).map(c => c.id);
    // 产品资产阶段兼容旧项目：未打标视为成品展示
    if (d.product && Array.isArray(d.product.assets)) d.product.assets.forEach(a => { a.stage = PRODUCT_STAGES.some(s => s.key === a.stage) ? a.stage : 'product'; });
    (d.shots || []).forEach(s => {
      if (!Array.isArray(s.characterIds)) s.characterIds = allIds.slice();
      s.shotSize = s.shotSize || ''; s.camera = s.camera || ''; s.lighting = s.lighting || ''; s.transition = s.transition || '';
      s.emotion = s.emotion || ''; s.ambient = s.ambient || '';
      s.stage = PRODUCT_STAGES.some(x => x.key === s.stage) ? s.stage : '';
      // 镜头级生成模型覆盖：空 = 跟随项目默认模型
      if (!s.video) s.video = { status: 'pending', url: '', version: 0, taskId: '', attempts: 0, model: '' };
      s.video.model = s.video.model || '';
      // 两层结构兼容：旧项目每个镜头视为含 1 段分镜编排（时间轴 0→时长），保留原台词/画面/导演字段
      if (!Array.isArray(s.segments) || !s.segments.length) {
        s.segments = [this.newSegment(1, { start: 0, end: Number(s.duration) || 5, dialogue: s.dialogue || '', scene: s.scene || '', shotSize: s.shotSize || '', camera: s.camera || '', lighting: s.lighting || '', transition: s.transition || '', emotion: s.emotion || '', ambient: s.ambient || '' })];
      } else {
        s.segments.forEach((g, i) => {
          g.id = 'G' + String(i + 1).padStart(2, '0');
          g.start = Number(g.start) || 0; g.end = Number(g.end) || (g.start + 5);
          ['dialogue', 'scene', 'shotSize', 'camera', 'lighting', 'transition', 'emotion', 'ambient'].forEach(k => { g[k] = g[k] || ''; });
          this.normalizeBeats(g);
        });
        this.syncShotFromSegments(s);
      }
    });
    return d;
  },
  save(doc, force) {
    // 归档项目只读：禁止任何写入（含查看时的离页自动保存），避免「只是点开看看」却改动数据 / 失效已有视频；
    // 归档 / 取消归档开关本身用 force 放行。
    if (doc.archived && !force) { const err = new Error('项目已归档（只读）：如需修改请先在列表取消归档'); err.code = 'ARCHIVED_READONLY'; throw err; } // 带错误码：未被页面接住时由 UI 全局兜底转友好提示
    // 点击立即返回、后台落库（乐观写入）：先更新页内缓存并入队，SaveQ 异步提交 D1，不阻塞 UI。
    // 跨页陈旧写回守卫仍由 Worker 条件写入执行（提交时带 expectUpdatedAt/guard，陈旧回 409）。
    // 失败分级：瞬时故障自动重试；409 冲突本页刷新前拒绝再写；其他 4xx 明确报错；关页 keepalive 兜底补传。
    const key = 'alien:project:' + doc.id;
    if (SaveQ._conflict[doc.id]) throw new Error(SAVE_STALE_MSG); // 本页已确认版本冲突：刷新前拒绝再写（与旧守卫体验一致）
    // 模式变更审计旧值：只取页内缓存（0 往返）；缓存无记录则跳过本次审计。
    const persistedRaw = NB.peek(key);
    doc.updatedAt = Date.now();
    this.syncLegacyCharacter(doc);
    const text = JSON.stringify(doc);
    if (text.length > 1500000) throw new Error('项目数据过大（>1.5MB），请精简快照或拆分项目');
    const indexText = this._indexWithEntry(doc);
    if (indexText != null) {
      const items = [{ key, value: text }, { key: 'alien:index', value: indexText }];
      NB._applyCached(items);                       // 乐观更新：本页后续读取立即看到新值
      SaveQ.enqueue(doc.id, items, doc.updatedAt);  // 立即返回，后台落库（同项目多次保存自动合并只留最新）
    } else {
      // 索引缺失/损坏（罕见）：保持同步单键条件写 + 整份重建，确保索引正确
      const seen = this._seen[doc.id];
      Store.set(key, text, seen != null ? seen : undefined);
      this.reindex();
      this._seen[doc.id] = doc.updatedAt;
    }
    const prevMode = rawMode(persistedRaw);
    const newMode = doc.basics ? doc.basics.videoMode : undefined;
    if (prevMode !== undefined && newMode !== undefined && prevMode !== newMode) modeLog({ id: doc.id, from: prevMode, to: newMode, source: 'save' });
    return doc;
  },
  /* 页面级"已见版本"登记：UI.doc() / setup 初始加载时调用，配合 save 的陈旧写回守卫 */
  _seen: {},
  markSeen(doc) { if (doc && doc.id) this._seen[doc.id] = Number(doc.updatedAt) || 0; return doc; },
  /* 同步第一个角色到旧字段 character，保证老代码兼容 */
  syncLegacyCharacter(doc) {
    if (!doc || !Array.isArray(doc.characters) || !doc.characters.length) return doc;
    const c = doc.characters[0];
    if (!doc.character) doc.character = { name: '', profile: { appearance: '', personality: '', details: '' }, voice: { type: '', desc: '' }, refImages: [], locked: false, lockedAt: 0 };
    doc.character.name = c.name;
    doc.character.profile = c.profile;
    doc.character.voice = c.voice || { type: '', desc: '' };
    doc.character.refImages = c.refImages;
    doc.character.locked = c.locked;
    doc.character.lockedAt = c.lockedAt;
    return doc;
  },
  /* 索引单条目（与 reindex 口径一致） */
  _indexEntry(doc) {
    return { id: doc.id, name: doc.name, status: doc.status, archived: doc.archived, updatedAt: doc.updatedAt, progress: this.progress(doc) };
  },
  /* 增量索引：读页内缓存的索引，仅替换/新增本项目条目后排序返回 JSON；索引缺失/损坏返回 null 交由整份重建。
   * 不枚举/重读其它项目，避免保存时 N 次同步读。跨标签页导致的索引不完整由 list() 完整性校验兜底重建。 */
  _indexWithEntry(doc) {
    let l;
    try { l = JSON.parse(NB.get('alien:index') || 'null'); } catch (e) { return null; }
    if (!Array.isArray(l)) return null;
    const entry = this._indexEntry(doc);
    const i = l.findIndex(x => x && x.id === doc.id);
    if (i >= 0) l[i] = entry; else l.push(entry);
    l.sort((a, b) => b.updatedAt - a.updatedAt);
    return JSON.stringify(l);
  },
  reindex() {
    const list = [];
    NB.keys('alien:project:').forEach(k => { const d = this.load(k.slice(14)); if (d && d.id) list.push(this._indexEntry(d)); });
    list.sort((a, b) => b.updatedAt - a.updatedAt);
    Store.set('alien:index', JSON.stringify(list));
    return list;
  },
  /* 索引可信校验：索引条目与云端项目键「双向完整」（数量相等且每条都有对应键）才用之，否则整份重建；
   * 双向校验兜底增量索引在跨标签页增删后可能不完整的情况。不再逐项目整份加载验证（N+1 往返是列表页慢的主因之一） */
  list() {
    try {
      const l = JSON.parse(NB.get('alien:index') || 'null');
      if (Array.isArray(l)) {
        const keys = new Set(NB.keys('alien:project:'));
        if (l.length === keys.size && l.every(x => x && x.id && keys.has('alien:project:' + x.id))) return l;
      }
    } catch (e) { }
    return this.reindex();
  },
  progress(doc) {
    const base = { draft: 5, script_ready: 20, character_ready: 30, asset_ready: 40, storyboard_ready: 55, video_generating: 65, video_ready: 85, reviewed: 100 }[doc.status] || 0;
    if (doc.status === 'video_generating' && doc.shots.length) { const ok = doc.shots.filter(s => s.video.status === 'success').length; return 65 + Math.round(ok / doc.shots.length * 20); }
    return base;
  },
  remove(id) {
    SaveQ.discard(id); // 先同步落库并丢弃该项目待写队列，避免删除后又被后台队列写回
    const d = this.load(id); if (!d) return;
    const urls = this.mediaRecords(d).map(({ rec }) => rec.url);
    (d.shots || []).forEach(s => {
      (Array.isArray(s.storyboards) ? s.storyboards : []).forEach(sb => { if (sb && sb.prevUrl) urls.push(sb.prevUrl); });
      if (s.storyboard && s.storyboard.prevUrl) urls.push(s.storyboard.prevUrl);
      if (s.video && s.video.prevUrl) urls.push(s.video.prevUrl);
    });
    Store.del('alien:project:' + id); this.reindex();
    this.cleanupMedia(urls); // 物理删除本项目 R2 文件（仍被复制/导入项目引用的自动跳过）
  }, // 删除为管理操作，不限状态；二次确认由 UI 层负责
  duplicate(id) { const d = this.load(id); if (!d) throw new Error('项目不存在'); const c = JSON.parse(JSON.stringify(d)); c.id = this.newId(); c.name = d.name + '（副本）'; c.archived = false; c.createdAt = Date.now(); return this.save(c); },
  setArchived(id, flag) { const d = this.load(id); if (!d) return; d.archived = !!flag; return this.save(d, true); },
  landing(doc) {
    let page = LANDING[doc.status] || 'list.html';
    if (this.isProcess(doc) && page === 'character.html') page = 'product.html'; // 过程展示模式跳过角色档案
    if (this.isKnowledge(doc) && page === 'product.html') page = 'shots.html'; // 科普流量模式跳过产品资产
    return page + '?id=' + encodeURIComponent(doc.id);
  },
  shotById(doc, sid) { return doc.shots.find(s => s.id === sid); },

  /* ---------- 视频模式 / 过程展示阶段 ---------- */
  isProcess(doc) { return !!(doc && doc.basics && doc.basics.videoMode === 'process'); },
  isKnowledge(doc) { return !!(doc && doc.basics && doc.basics.videoMode === 'knowledge'); },
  modeLabel(doc) { return this.isProcess(doc) ? '过程展示' : this.isKnowledge(doc) ? '科普流量' : '角色出镜'; },
  /* 角色全就绪后的落点状态：科普流量无产品资产环节，直接就绪进入分镜 */
  charReadyState(doc) { return this.isKnowledge(doc) ? 'asset_ready' : 'character_ready'; },
  stageLabel(key) { const s = PRODUCT_STAGES.find(x => x.key === key); return s ? s.label : ''; },
  /* 切换模式：切到过程展示清空出场角色（台词转旁白）；提示词结构变化，已有下游产出全部失效 */
  setVideoMode(doc, mode) {
    const m = ['process', 'knowledge'].includes(mode) ? mode : 'character';
    if (doc.basics.videoMode === m) return doc;
    const prev = doc.basics.videoMode;
    doc.basics.videoMode = m;
    if (m === 'process') {
      (doc.shots || []).forEach(s => { s.characterIds = []; });
      if (doc.script) doc.script.format = 'solo';
    }
    if (m === 'knowledge' && doc.status === 'character_ready') doc.status = 'asset_ready'; // 科普流量无产品确认环节
    if (prev === 'knowledge' && m !== 'knowledge' && doc.status === 'asset_ready' && !(doc.product.selectedRefIds || []).length) doc.status = m === 'process' ? 'script_ready' : 'character_ready'; // 切回带货需补产品资产
    if ((doc.shots || []).some(s => s.storyboard.url || s.video.url)) this.invalidateAll(doc);
    this.demotePrompts(doc);
    return this.save(doc);
  },
  /* 本镜阶段参考图：仅原材料 / 制作过程阶段需要额外参考；该阶段已勾选主参考优先，否则该阶段第一张公网图 */
  stageRef(doc, s) {
    if (!this.isProcess(doc) || !s || !s.stage || s.stage === 'product') return '';
    const assets = ((doc.product && doc.product.assets) || []).filter(a => a.stage === s.stage && /^https?:\/\//.test(a.url || ''));
    const sel = assets.find(a => (doc.product.selectedRefIds || []).includes(a.id));
    return (sel || assets[0] || {}).url || '';
  },
  /* 该段画面是否需要产品出镜（分镜图逐段判断产品参考图/产品约束的依据）。
   * 科普流量永远不需要；其它模式看该段画面/台词是否提到产品名或产品相关词（拿取/展示/特写/冲泡/服用/包装/瓶罐等）。
   * 纯人物/风景/空镜段返回 false，避免每段分镜图都被强行塞进产品。 */
  segNeedsProduct(doc, shot, seg) {
    if (!doc || this.isKnowledge(doc)) return false;
    if (shot && shot.stage === 'product') return true; // 过程展示的「成品展示」阶段天然要产品
    const g = seg || {};
    // 只判断「当前段自己」的画面/台词（含段内逐拍画面）：绝不能纳入 shot.scene/shot.dialogue——
    // 那是所有段拼接的汇总文本，只要任意一段提到产品，就会把纯场景段也误判成需要产品。
    const beatText = this.beatsOf(g).map(b => String(b.scene || '').trim()).filter(Boolean).join(' ');
    const text = [g.scene, g.dialogue, beatText].filter(Boolean).join(' ');
    if (!text.trim()) return false;
    const pname = String((doc.product && doc.product.name) || (doc.basics && doc.basics.productName) || '').trim();
    if (pname && text.indexOf(pname) >= 0) return true;
    return /产品|商品|包装|瓶|罐|膏|盒|瓶身|瓶盖|开盖|拧开|倒出|舀|冲泡|泡水|服用|口服|品尝|口感|涂抹|喷|成品|装瓶|特写|展示|拿起|端起|举起|吃|喝|嚼|吞/.test(text);
  },
  /* 段级实际出场角色（分镜图逐段生成）：从本镜出场角色里，按该段画面/台词推断本段真正入画的人。
   * 避免镜头设了 2 人时每一段都下发 2 张定妆图并要求「出镜角色：A、B」——某段只拍妈妈特写时
   * 不该把女儿塞进画面，否则更容易同脸或出现多余人物。
   * 判定顺序：段显式 characterIds → 段画面/台词点名的角色或共同出镜词 → 段唯一说话人 → 单人出场 → 镜头全部出场。 */
  segCast(doc, shot, seg) {
    if (!doc || this.isProcess(doc)) return [];
    const all = this.shotCast(doc, shot);
    if (all.length <= 1) return all;
    const g = seg || {};
    if (Array.isArray(g.characterIds) && g.characterIds.length) {
      const picked = all.filter(c => g.characterIds.includes(c.id));
      if (picked.length) return picked;
    }
    const beatText = this.beatsOf(g).map(b => String(b.scene || '').trim()).filter(Boolean).join(' ');
    const text = [g.scene, g.dialogue, beatText].filter(Boolean).join(' ');
    const lines = this.parseDialogue(doc, g.dialogue);
    const who = new Set(lines.filter(x => x.who).map(x => x.who));
    let named = all.filter(c => c.name && (text.includes(c.name) || who.has(c.name)));
    // 长名优先：避免「妈妈」被「妈妈的朋友」这类长名误命中
    const ns = named.map(c => c.name);
    named = named.filter(c => !ns.some(o => o !== c.name && o.includes(c.name) && !who.has(c.name)));
    if (named.length > 1 || /两人|二人|俩人|一起|并肩|同时|面对面|母女|母子|父女|父子|夫妻|一家人|同框|各自/.test(text)) {
      return named.length > 1 ? named : all;
    }
    if (named.length === 1) return named;
    if (lines.length && who.size === 1) {
      const sp = all.find(c => c.name === [...who][0]);
      if (sp) return [sp];
    }
    return all;
  },
  /* 本镜参考图下发清单（唯一口径）：角色定妆图（按出场顺序）+ 过程阶段参考图 + 产品主参考 + 分镜构图。
   * 提示词 @图片N 前缀 / 分镜图生成 / 视频生成 / 参考图口径展示共用，保证编号严格一致；
   * includeStoryboard=false 用于分镜图生成自身（不能引用自己）；
   * includeProduct=false 用于分镜图逐段生成时按段剔除产品图（该段画面不需要产品出镜）；
   * castOverride 用于分镜图逐段生成时只带该段真正出镜角色的定妆图（与段提示词顺序严格一致）。 */
  shotRefPlan(doc, s, includeStoryboard = true, includeProduct = true, castOverride = null, maxImages = 0) {
    const items = [];
    (castOverride || this.shotCast(doc, s)).forEach(c => {
      const u = this.charPick(c);
      if (u) items.push({ url: u, label: '角色「' + (c.name || '角色') + '」的定妆参考图', kind: 'character', role: c.name || '' });
    });
    const st = this.stageRef(doc, s);
    if (st) items.push({ url: st, label: '本镜「' + this.stageLabel(s.stage) + '」阶段参考图', kind: 'stage' });
    /* 只 push 真正有公网 URL 的项：空占位会让 @图片N 编号与实际下发错位（调用方不再需要二次过滤） */
    if (includeProduct && !this.isKnowledge(doc)) {
      const pu = this.httpRefs(doc)[0];
      if (pu) items.push({ url: pu, label: '产品参考图', kind: 'product' }); // 科普流量无产品图
    }
    if (includeStoryboard) {
      const refs = this.storyboardRefs(s);
      refs.forEach(r => items.push({ url: r.url, label: this.storyboardLabel(doc, s, r, refs.length === 1), kind: 'storyboard' }));
    }
    /* 仅当图片配置显式填写了上限（maxImages > 0）时才按「角色定妆图 > 阶段图 > 产品图 > 分镜图」优先级截断；默认全量下发。
     * 每项带 kind/role，调用方据此同步修正提示词中的「第 N 张＝角色」编号，保证编号与实际下发严格一致 */
    return maxImages > 0 && items.length > maxImages ? items.slice(0, maxImages) : items;
  },
  /* 视频阶段参考图数量额度（唯一口径）：按本镜生效模型 maxImages；混装数组协议图+音频共比上限，先给音频留位置；
   * 分类参考数组协议图片独立计数。0 = 模型未注明上限，不裁剪。video.html / prompt.html / api.js 共用 */
  videoRefLimit(doc, s) {
    const mid = (s && s.video && s.video.model) || (doc && doc.generation && doc.generation.videoModel) || '';
    const meta = this.videoModelMeta(mid);
    if (!meta || !meta.maxImages) return 0;
    const prof = this.videoProfileForModel(mid);
    if (prof && prof.protocol !== 'ref-arrays') {
      const auds = meta.maxAudios > 0 ? this.videoAudioPlan(doc, s).slice(0, meta.maxAudios) : [];
      return Math.max(0, meta.maxImages - auds.length);
    }
    return meta.maxImages;
  },
  /* 视频生成参考图口径（第八步）：只带本镜分镜图。
   * 分镜图已把角色长相 / 产品外观画进去，视频阶段不再重复下发角色定妆图 / 产品主参考 / 阶段图，
   * 也让 @图片N 编号只对应分镜图。无分镜图时返回空数组（由 modelIssue 提示先生成分镜图）。
   * maxImages 为生效视频模型的图片额度（混装数组协议已扣掉音频条数）：超出时自动裁剪，
   * 优先保留「含角色出镜」的分镜图（角色一致性优先），空镜 / 纯场景 / 纯产品图先裁，同优先级按段序保留；
   * 返回仍按段序排列，确保 @图片N 与时间轴严格一致。 */
  videoRefPlan(doc, s, maxImages = 0) {
    const refs = this.storyboardRefs(s);
    const segs = Array.isArray(s && s.segments) ? s.segments : [];
    const items = refs.map(r => {
      const seg = segs[r.segIndex - 1] || null;
      /* 段级显式勾选过出镜角色（含空选 = 空镜）时以勾选为准，否则回退 segCast 推断 */
      const explicitCast = seg && Array.isArray(seg.characterIds);
      return {
        url: r.url,
        label: this.storyboardLabel(doc, s, r, refs.length === 1),
        kind: 'storyboard',
        segIndex: r.segIndex,
        hasCast: explicitCast ? seg.characterIds.length > 0 : !!(seg && this.segCast(doc, s, seg).length)
      };
    });
    if (!(maxImages > 0) || items.length <= maxImages) return items;
    const kept = items.map((it, i) => ({ it, i, rank: it.hasCast ? 0 : 1 }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .slice(0, maxImages)
      .sort((a, b) => a.i - b.i)
      .map(x => x.it);
    return kept;
  },
  /* 视频生成参考视频口径（第八步，分类参考数组协议专用）：
   * 来源为视频生成页手动填写的项目级公网 URL 清单 doc.generation.refVideos（每行 / 逗号 / 空格分隔均可），
   * 只收 http(s) 直链并按 URL 去重；实际下发条数由 video.html videosFor 按生效模型 maxVideos 截断，
   * 不支持参考视频的模型 / 混装数组协议一律不下发。 */
  videoVideoPlan(doc) {
    const l = (doc && doc.generation && Array.isArray(doc.generation.refVideos)) ? doc.generation.refVideos : [];
    const out = [], seen = new Set();
    l.forEach(u => {
      const s = String(u || '').trim();
      if (!/^https?:\/\//i.test(s) || seen.has(s)) return;
      seen.add(s); out.push(s);
    });
    return out;
  },
  /* 视频生成音频参考口径（第八步）：
   * · 多人轮流对白（台词用「角色名：」标注 ≥2 位说话人）：按说话人顺序各取 1 条音色样本，明确绑定角色，
   *   实际下发条数受生效模型 maxAudios 截断（video.html），超出部分回退文字声线描述；
   * · 单人说话 / 旁白：只发当前说话人 1 条，同场不出声角色不塞音频样本，避免声线串味；
   * · 上游 v2 按 URL 扩展名区分图片/音频/视频，只认带音频扩展名的公网直链，按 URL 去重；
   * · 无口播 / 未识别说话人 / 无样本时返回空数组，回退文字音色描述，不阻塞生成。 */
  videoAudioPlan(doc, s) {
    if (!s || !String(s.dialogue || '').trim()) return [];
    const speakers = this.shotSpeakers(doc, s);
    const a = this.shotVoiceAnchor(doc, s);
    const targets = speakers.length > 1
      ? speakers.map(c => ({ who: c.name || '角色', type: String((c.voice && c.voice.type) || '').trim(), kind: 'dialogue' }))
      : [{ who: a.who, type: a.type, kind: a.kind }];
    const out = [], byUrl = new Map();
    for (const t of targets) {
      if (!t.type) continue;
      const v = this.resolveVoice(t.type);
      const url = v && v.sample ? String(v.sample.url || '').trim() : '';
      if (!/^https?:\/\//.test(url) || !/\.(mp3|wav|ogg|m4a|aac|flac)(\?|#|$)/i.test(url)) continue;
      const hit = byUrl.get(url);
      if (hit) { if (!hit.owners.some(o => o.who === t.who)) hit.owners.push(t); continue; }
      const item = { url, who: t.who, type: t.type, owners: [t] };
      byUrl.set(url, item);
      out.push(item);
    }
    /* 多个角色 resolveVoice 到同一条样本时合并说明：只写第一个角色并附「其他角色不要使用这段声线」
     * 会与【声音设计】的逐人音色要求自相矛盾，模型容易让其中一人串到别人的声线。
     * sharedWith 供页面提示用户换音色（不下发到模型）。 */
    return out.map(it => {
      const owners = it.owners, shared = owners.length > 1;
      const label = owners[0].kind === 'narration'
        ? '旁白的音色参考音频（音色：' + it.type + '），本镜旁白用这段音频的声线讲述'
        : shared
          ? '角色「' + owners.map(o => o.who).join('」「') + '」共用的音色参考音频（音色：' + it.type + '），这几位角色使用同一声线，不要随意改变其中一人的年龄或性别感'
          : '角色「' + it.who + '」的音色参考音频（音色：' + it.type + '），仅用于该角色开口时的声线，其他角色不要使用这段声线';
      return { url: it.url, label, who: it.who, type: it.type, sharedWith: shared ? owners.map(o => o.who) : [] };
    });
  },
  /* 评审检查项：过程展示无角色，characterMatch 项改为「无真人出镜」检查；
   * 科普流量无产品，productMatch 项改为「科普主体与讲解一致」检查（key 均不变，数据兼容） */
  checklistFor(doc) {
    if (this.isProcess(doc)) return CHECKLIST.map(c => c.key === 'characterMatch' ? { key: c.key, label: '无真人出镜（手部操作除外）' } : c);
    if (this.isKnowledge(doc)) return CHECKLIST.map(c => c.key === 'productMatch' ? { key: c.key, label: '科普主体画面与讲解内容一致' } : c);
    return CHECKLIST;
  },

  /* ---------- 导出 / 导入项目包 ---------- */
  exportPkg(id) { const d = this.load(id); if (!d) throw new Error('项目不存在'); return { manifest: { format: 'video-project-package', version: 1, app: 'video-studio', exportedAt: Date.now() }, project: d }; },
  importPkg(obj) {
    if (!obj || !obj.manifest || !['video-project-package', 'alien-project-package'].includes(obj.manifest.format) || !obj.project || !obj.project.id || !STATES.includes(obj.project.status)) throw new Error('项目包格式不正确');
    const d = obj.project;
    if (this.load(d.id)) d.id = this.newId();
    d.archived = false;
    return this.save(d);
  },

  /* ---------- 合规 / 语速 ---------- */
  complianceScan(text) {
    const risks = [];
    const t = String(text || '');
    HIGH_RISK_WORDS.forEach(w => { let i = t.indexOf(w); while (i >= 0) { risks.push({ word: w, context: t.slice(Math.max(0, i - 12), i + w.length + 12) }); i = t.indexOf(w, i + w.length); } });
    return { result: risks.length ? 'blocked' : 'pass', risks };
  },
  speechCheck(doc) {
    let max = 0;
    doc.shots.forEach(s => { if (s.duration > 0) max = Math.max(max, this.speechChars(s.dialogue, doc) / s.duration); });
    /* 镜头尚未拆分时按剧本正文 + 目标时长估一次语速（原条件 !shots.length && total>0 永假，属死分支） */
    if (!doc.shots.length) {
      const scriptText = String((doc.script && doc.script.text) || '');
      if (scriptText) max = this.speechChars(scriptText, doc) / Math.max(1, Number(doc.basics.durationTarget) || 30);
    }
    doc.script.speechRate = { limit: 6, maxActual: Math.round(max * 100) / 100, passed: max <= 6 };
    return doc.script.speechRate;
  },

  /* ---------- 状态机 ---------- */
  invalidateShot(s) {
    // 段图：已生成的记入 prevUrl 供物理清理，状态重置（保留 url 便于重生成时替换）
    (Array.isArray(s.storyboards) ? s.storyboards : []).forEach(sb => {
      if (sb && sb.url) sb.prevUrl = sb.url;
      if (sb) { sb.status = 'pending'; sb.confirmed = false; }
    });
    if (s.storyboard.url) s.storyboard.prevUrl = s.storyboard.url;
    if (s.video.url) s.video.prevUrl = s.video.url;
    s.storyboard.status = 'pending'; s.storyboard.confirmed = false;
    s.video.status = 'pending'; s.video.taskId = '';
    s.review.result = 'pending';
    Object.keys(s.review.checklist).forEach(k => s.review.checklist[k] = false);
  },
  invalidateAll(doc) {
    doc.shots.forEach(s => this.invalidateShot(s));
    doc.pilot = { shotId: '', status: 'pending', confirmedAt: 0 };
    doc.generation.batchStatus = 'idle';
    /* 失效传播统一收口：下游产出全部失效后，项目状态一律回退到「资产就绪」，
     * 否则「继续编辑」仍落在 video/review 页，用户看不到该回第 7/8 步重做。
     * 需要更靠前状态的调用方（改脚本 → script_ready、改角色 → charReadyState）在调用后自行覆盖。 */
    if (STATES.indexOf(doc.status) > STATES.indexOf('asset_ready')) doc.status = 'asset_ready';
  },
  saveScriptText(doc, text) {
    const changed = doc.script.text !== text;
    if (changed) {
      /* 说话人阵容变化时旧选角候选即失效：清空推荐池，防止把旧剧本角色采纳进新剧本（候选可重新生成，非用户资产） */
      const before = this.scriptSpeakerNames(doc).join('|');
      const after = this.scriptSpeakerNames({ script: { text: text } }).join('|');
      if (before !== after && Array.isArray(doc.charRecos) && doc.charRecos.length) doc.charRecos = [];
      if (doc.script.confirmedAt) { this.invalidateAll(doc); doc.status = 'script_ready'; doc.script.confirmedAt = 0; doc.script.compliance = { result: 'pending', risks: [], releasedBy: '', releasedAt: 0, note: '' }; }
    }
    doc.script.text = text;
    this.syncBriefCharacters(doc);
    return this.save(doc);
  },
  snapshotScript(doc) { doc.script.snapshots.push({ id: 'SCRIPT-SNAP-' + (doc.script.snapshots.length + 1), text: doc.script.text, savedAt: Date.now() }); return this.save(doc); },
  /* ---------- 选题与剧本附录 ---------- */
  setIdeas(doc, ideas) { doc.ideas = Array.isArray(ideas) ? ideas.slice(0, 20) : []; return this.save(doc); },
  setIdea(doc, idea) { doc.idea = idea || null; return this.save(doc); },
  saveScriptBrief(doc, brief) { doc.script.brief = brief || null; this.syncBriefCharacters(doc); return this.save(doc); },
  /* 人物表与正文说话人对账：正文行首说话人标注是唯一事实来源。AI 附录漏列 / 手动改稿新增的说话人
   * 自动补进人物表（默认配角；同名保留原 role/desc），避免正文有人说话但人物表 / 选角 / 视频提示词缺人；
   * 无说话人标注（纯旁白）不动人物表 */
  syncBriefCharacters(doc) {
    const brief = doc.script && doc.script.brief;
    if (!brief) return doc;
    if (!Array.isArray(brief.characters)) brief.characters = [];
    const names = this.scriptSpeakerNames(doc);
    if (!names.length) return doc;
    const old = brief.characters;
    brief.characters = names.map(nm => old.find(c => c && String(c.name || '').trim() === nm) || { name: nm, role: '配角', desc: '' });
    return doc;
  },
  /* 爆款复刻原文 + 复刻比例：随项目保存供反复复刻 / 换产品复用；原文只作结构参考，不进剧本正文。
   * hitRatio ∈ [0,100]，100 = 100% 复刻（逐句贴近原文，仅换产品/事实/人设），0 = 尽量原创；缺省 60 保持原有「结构同构 + 台词重写」行为。
   * 无论比例多少，产品事实一律以 basics 卖点为准（见 API.replicatePrompt 的【产品锁定】）。
   * 文案字数统一走第 1 步 basics.targetChars（按目标生成、允许 ±10% 浮动），旧的 hitMinChars 随保存清理 */
  saveScriptHitRef(doc, text, ratio) {
    doc.script.hitReference = String(text || '').trim().slice(0, 5000);
    const rv = Number(ratio);
    doc.script.hitRatio = Number.isFinite(rv) ? this.clamp(Math.round(rv), 0, 100) : 60;
    delete doc.script.hitMinChars;
    return this.save(doc);
  },
  /* AI 选角推荐结果（第三步角色建档），持久化便于重开页面继续采纳 */
  saveCharRecos(doc, list) { doc.charRecos = Array.isArray(list) ? list.slice(0, 30) : []; return this.save(doc); },
  /* 追加一批推荐：多次生成累积候选池；同名推荐以最新为准（原位更新），上限 30 条保留最新
   * batch 为批次号（递增），供「按位添加」在每个角色位（slot 字母按说话人顺序）只取最新一批候选 */
  addCharRecos(doc, list) {
    const cur = Array.isArray(doc.charRecos) ? doc.charRecos : [];
    const nextBatch = cur.reduce((m, r) => Math.max(m, Number(r.batch) || 0), 0) + 1;
    const byName = new Map(cur.map(r => [(r.name || '').trim(), r]));
    (Array.isArray(list) ? list : []).forEach(r => { const k = (r.name || '').trim(); if (k) byName.set(k, Object.assign({}, r, { batch: nextBatch })); });
    doc.charRecos = [...byName.values()].slice(-30);
    return this.save(doc);
  },
  removeCharReco(doc, i) { if (Array.isArray(doc.charRecos) && i >= 0 && i < doc.charRecos.length) doc.charRecos.splice(i, 1); return this.save(doc); },
  clearCharRecos(doc) { doc.charRecos = []; return this.save(doc); },
  /* ---------- 导演优化（模块三）/ 运营包（第七步）/ 三视角审核（第八步） ---------- */
  saveDirectorNote(doc, note) { doc.script.directorNote = note || null; return this.save(doc); },
  adoptDirectorScript(doc) {
    const n = doc.script.directorNote;
    if (!n || !String(n.optimizedScript || '').trim()) throw new Error('没有可采用的优化剧本');
    this.snapshotScript(doc); // 采用前自动快照原版，可追溯
    const d = this.saveScriptText(doc, n.optimizedScript.trim());
    d.script.source = 'ai';
    /* 导演稿可能增删说话人：附录人物表按优化稿说话人同步（同名角色保留 role/desc，新增说话人补空 desc），
     * 避免附录与正文脱节导致选角 / 分镜参考旧人物 */
    if (d.script.brief && Array.isArray(d.script.brief.characters)) {
      const names = this.scriptSpeakerNames(d);
      if (names.length) {
        const old = d.script.brief.characters;
        d.script.brief.characters = names.map(nm => old.find(c => c && c.name === nm) || { name: nm, role: '配角', desc: '' });
      }
    }
    d.script.directorNote.adoptedAt = Date.now();
    return this.save(d);
  },
  saveOperation(doc, op) { doc.operation = op || null; return this.save(doc); },
  saveAudit(doc, audit) { doc.audit = audit || null; return this.save(doc); },
  restoreScriptSnapshot(doc, snapId) { const s = doc.script.snapshots.find(x => x.id === snapId); if (s) { doc.script.text = s.text; this.save(doc); } return doc; },
  confirmScript(doc) {
    const c = doc.script.compliance;
    if (c.result !== 'pass' && c.result !== 'released') throw new Error('脚本未通过合规校验，不能确认');
    doc.script.confirmedAt = Date.now(); doc.status = 'script_ready';
    return this.save(doc);
  },
  releaseScript(doc, note, by) { doc.script.compliance.result = 'released'; doc.script.compliance.releasedBy = by || '用户'; doc.script.compliance.releasedAt = Date.now(); doc.script.compliance.note = note || ''; return this.save(doc); },
  saveCharacter(doc, name, profile) {
    // 兼容旧接口：作用于首个角色
    if (!doc.characters || !doc.characters.length) return doc;
    const c = doc.characters[0];
    return this.saveCharacterById(doc, c.id, name, profile);
  },
  addCharacterImage(doc, url, view) {
    if (!doc.characters || !doc.characters.length) return doc;
    return this.addCharacterImageById(doc, doc.characters[0].id, url, view);
  },
  lockCharacter(doc) {
    if (!doc.characters || !doc.characters.length) return doc;
    return this.lockCharacterById(doc, doc.characters[0].id);
  },

  /* ---------- 多角色管理 ---------- */
  addCharacter(doc, name, profile, voice) {
    if (!doc.characters) doc.characters = [];
    let n = doc.characters.length + 1;
    const used = new Set(doc.characters.map(c => c.id));
    while (used.has('c' + n)) n++;
    const id = 'c' + n;
    const pf = profile || {};
    const vc = voice || {};
    doc.characters.push({ id, name: name || '角色' + (doc.characters.length + 1), profile: { appearance: pf.appearance || '', personality: pf.personality || '', details: pf.details || '' }, voice: { type: vc.type || '', desc: vc.desc || '' }, refImages: [], locked: false, lockedAt: 0 });
    // 角色数量变化会改变 @图片N 编号，已有分镜图 / 视频全部失效，提示词降为草稿
    if (doc.shots.some(s => s.storyboard.url || s.video.url)) this.invalidateAll(doc);
    this.demotePrompts(doc);
    if (doc.status !== 'draft' && doc.status !== 'script_ready') doc.status = this.charReadyState(doc);
    return this.save(doc);
  },
  saveCharacterById(doc, charId, name, profile, voice) {
    const c = (doc.characters || []).find(x => x.id === charId);
    if (!c) return doc;
    const hadDownstream = doc.shots.some(s => s.storyboard.url || s.video.url);
    const nameChanged = c.name !== name;
    // 声音设定可选传入：不传保留原值；音色变化同样影响下游视频提示词
    const newVoice = voice ? { type: String(voice.type || ''), desc: String(voice.desc || '') } : (c.voice || { type: '', desc: '' });
    const changed = nameChanged || JSON.stringify(c.profile) !== JSON.stringify(profile) || JSON.stringify(c.voice || { type: '', desc: '' }) !== JSON.stringify(newVoice);
    c.name = name; c.profile = profile; c.voice = newVoice;
    // 已锁定角色被改动：下游分镜图 / 视频全部失效（与单角色逻辑一致）
    if (changed && c.locked && hadDownstream) { this.invalidateAll(doc); doc.status = this.charReadyState(doc); }
    if (nameChanged) this.demotePrompts(doc); // 提示词里的角色名过时，降为草稿待复核
    return this.save(doc);
  },
  /* 从全局角色库导入为项目角色（独立副本，库与项目互不影响）：
   * targetId 空 = 追加到列表末尾（首卡为空白占位时直接填充，与 AI 推荐采纳一致）；
   * targetId 传值 = 原位替换该角色（保留 id 与角色位，镜头出场 / 说话人引用不断）。
   * 剧本说话人按角色列表顺序对应（第 1 个 = 第 1 位说话人），导入到哪个角色位由用户在导入弹窗显式选择。
   * 档案 + 音色 + 参考图全部复制；库图已是 R2 永久链接直接复用（三视图命名 → sheet 视角，其余 → front）；
   * 替换时旧定妆图入清理队列（仍被库 / 其他项目引用的自动跳过）；下游失效规则与手动改档案 + 换定妆图一致。 */
  importCharLib(doc, lib, targetId) {
    const entry = this.normCharLib(lib);
    if (!entry.name) throw new Error('该库角色没有名称，无法导入');
    const profile = { appearance: entry.profile.appearance, personality: entry.profile.personality, details: entry.profile.details };
    const voice = { type: entry.voice.type, desc: entry.voice.desc };
    const imgs = entry.refImages.map(i => ({ id: this.uid('img'), url: i.url, view: /三视图/.test(i.name || '') ? 'sheet' : 'front', transferred: true, srcUrl: i.srcUrl || '', createdAt: Date.now() }));
    const hadDownstream = (doc.shots || []).some(s => (s.storyboard && s.storyboard.url) || (s.video && s.video.url));
    let c;
    if (targetId) {
      c = (doc.characters || []).find(x => x.id === targetId);
      if (!c) throw new Error('目标角色不存在，请刷新后重试');
      const oldUrls = (c.refImages || []).map(i => i.url).filter(Boolean);
      const before = this.charPick(c);
      const nameChanged = c.name !== entry.name;
      c.name = entry.name; c.profile = profile; c.voice = voice; c.refImages = imgs;
      // 已锁定角色被改，或实际下发基准图（@图片N）变化：已有分镜图 / 视频失效
      if (hadDownstream && (c.locked || this.charPick(c) !== before)) {
        this.invalidateAll(doc);
        if (doc.status !== 'draft' && doc.status !== 'script_ready') doc.status = this.charReadyState(doc);
      }
      if (nameChanged) this.demotePrompts(doc);
      if (oldUrls.length) this.cleanupMedia(oldUrls);
    } else {
      const chars = doc.characters || [];
      const c0 = chars[0];
      const blank = chars.length === 1 && c0 && !c0.name && !c0.locked && !(c0.refImages || []).length && !c0.profile.appearance && !c0.profile.personality && !(c0.profile.details || '');
      if (blank) {
        c = c0; c.name = entry.name; c.profile = profile; c.voice = voice; c.refImages = imgs;
        if (hadDownstream) this.invalidateAll(doc);
        this.demotePrompts(doc);
        if (doc.status !== 'draft' && doc.status !== 'script_ready') doc.status = this.charReadyState(doc);
      } else {
        doc = this.addCharacter(doc, entry.name, profile, voice); // 角色数变化的失效 / 降级 / 状态推进内部已处理
        c = doc.characters[doc.characters.length - 1];
        c.refImages = imgs;
      }
    }
    return { doc: this.save(doc), charId: c.id };
  },
  /* 项目角色存入全局角色库（importCharLib 的反向操作，独立副本，库与项目互不影响）：
   * 同名库条目视为同一角色模板 → 复用其 id 覆盖更新（库中已填的性别/年龄/定位/简介与置顶保留）；
   * 定妆图视角反推库图命名（sheet → 三视图定妆图，其余 → 正面定妆图），R2 永久链接直接复用；
   * 覆盖时被替换的旧库图入清理队列（仍被项目引用的自动跳过）。 */
  exportCharToLib(doc, charId) {
    const c = (doc.characters || []).find(x => x.id === charId);
    if (!c) throw new Error('角色不存在，请刷新后重试');
    const name = String(c.name || '').trim();
    if (!name) throw new Error('请先填写角色名称');
    const dup = this.charLibList().find(x => x.name === name) || null;
    const pf = c.profile || {}; const vc = c.voice || {};
    const entry = this.saveCharLib({
      id: dup ? dup.id : undefined,
      name: name,
      gender: dup ? dup.gender : '', age: dup ? dup.age : '', role: dup ? dup.role : '', intro: dup ? dup.intro : '',
      profile: { appearance: pf.appearance || '', personality: pf.personality || '', details: pf.details || '' },
      voice: { type: vc.type || '', desc: vc.desc || '' },
      refImages: (c.refImages || []).filter(i => i && i.url).map(i => ({
        url: i.url, name: i.view === 'sheet' ? '三视图定妆图' : '正面定妆图',
        transferred: !!i.transferred, srcUrl: i.srcUrl || '', createdAt: i.createdAt || Date.now()
      }))
    });
    return { entry: entry, replaced: !!dup };
  },
  /* 单个角色实际被下发的定妆图 URL（正面单图优先，其次三视图，否则第一张），与 charFronts 规则一致 */
  charPick(c) {
    const imgs = ((c && c.refImages) || []).filter(i => /^https?:\/\//.test(i.url || ''));
    const front = imgs.find(i => i.view === 'front') || imgs.find(i => i.view === 'sheet') || imgs[0];
    return front ? front.url : '';
  },
  addCharacterImageById(doc, charId, url, view, extra) {
    const c = (doc.characters || []).find(x => x.id === charId);
    if (!c) return doc;
    const before = this.charPick(c);
    c.refImages.push(Object.assign({ id: this.uid('img'), url, view: view || 'front', createdAt: Date.now() }, extra || {}));
    // 该角色实际下发的 @图片N 变了，下游分镜图 / 视频必须失效
    if (this.charPick(c) !== before && doc.shots.some(s => s.storyboard.url || s.video.url)) {
      this.invalidateAll(doc);
      if (doc.status !== 'draft' && doc.status !== 'script_ready') doc.status = this.charReadyState(doc);
    }
    return this.save(doc);
  },
  removeCharacterImageById(doc, charId, imgId) {
    const c = (doc.characters || []).find(x => x.id === charId);
    if (!c || !(c.refImages || []).some(i => i.id === imgId)) return doc;
    if (c.locked && c.refImages.filter(i => /^https?:\/\//.test(i.url || '')).length <= 1) throw new Error('该角色已锁定，至少保留 1 张公网定妆图');
    const gone = (c.refImages || []).find(i => i.id === imgId);
    const before = this.charPick(c);
    c.refImages = c.refImages.filter(i => i.id !== imgId);
    if (this.charPick(c) !== before && doc.shots.some(s => s.storyboard.url || s.video.url)) {
      this.invalidateAll(doc);
      if (doc.status !== 'draft' && doc.status !== 'script_ready') doc.status = this.charReadyState(doc);
    }
    const d = this.save(doc);
    if (gone) this.cleanupMedia([gone.url]); // 物理删除 R2 文件
    return d;
  },
  /* 上传参考图：仅作定妆图生成的输入参考，不参与 @图片N 下发，不影响下游一致性基准 */
  addCharacterRefUpload(doc, charId, url, extra) {
    const c = (doc.characters || []).find(x => x.id === charId);
    if (!c) return doc;
    if (!Array.isArray(c.refUploads)) c.refUploads = [];
    c.refUploads.push(Object.assign({ id: this.uid('ref'), url, createdAt: Date.now() }, extra || {}));
    if (c.refUploads.length > 12) c.refUploads = c.refUploads.slice(-12); // 防止无限累积
    return this.save(doc);
  },
  removeCharacterRefUpload(doc, charId, refId) {
    const c = (doc.characters || []).find(x => x.id === charId);
    if (!c || !(c.refUploads || []).some(i => i.id === refId)) return doc;
    const gone = c.refUploads.find(i => i.id === refId);
    c.refUploads = c.refUploads.filter(i => i.id !== refId);
    const d = this.save(doc);
    if (gone) this.cleanupMedia([gone.url]); // 物理删除 R2 文件
    return d;
  },
  /* 当前角色实际参与生成的公网参考图 URL（上传的本地图，最多取前 6 张） */
  charRefUploadUrls(c) {
    return ((c && c.refUploads) || []).map(i => i && i.url).filter(u => /^https?:\/\//.test(u || '')).slice(0, 6);
  },
  deleteCharacter(doc, charId) {
    if (!doc.characters) return doc;
    const gone = doc.characters.find(x => x.id === charId);
    if (!gone) return doc;
    const goneUrls = [...(gone.refImages || []), ...(gone.refUploads || [])].map(i => i.url);
    doc.characters = doc.characters.filter(x => x.id !== charId);
    // 清理镜头里的出场角色引用
    (doc.shots || []).forEach(s => {
      if (Array.isArray(s.characterIds)) s.characterIds = s.characterIds.filter(id => id !== charId);
    });
    // 角色数量变化会改变 @图片N 编号，已有分镜图 / 视频全部失效，提示词降为草稿
    if (doc.shots.some(s => (s.storyboard && s.storyboard.url) || (s.video && s.video.url))) this.invalidateAll(doc);
    this.demotePrompts(doc);
    if (!doc.characters.length) {
      /* 允许删空：状态回退到脚本阶段，步骤条 /「继续编辑」不再认为角色已就绪 */
      const back = (doc.script && doc.script.text) ? 'script_ready' : 'draft';
      if (STATES.indexOf(doc.status) > STATES.indexOf(back)) doc.status = back;
    } else if (!doc.characters.every(x => x.locked && x.name && (x.refImages || []).some(i => /^https?:\/\//.test(i.url || ''))) && doc.status !== 'draft' && doc.status !== 'script_ready') doc.status = this.charReadyState(doc);
    const d = this.save(doc);
    this.cleanupMedia(goneUrls); // 物理删除该角色全部定妆图 R2 文件
    return d;
  },
  lockCharacterById(doc, charId) {
    const c = (doc.characters || []).find(x => x.id === charId);
    if (!c) throw new Error('角色不存在');
    if (!c.name) throw new Error('请先填写角色名称');
    if (!(c.refImages || []).some(i => /^https?:\/\//.test(i.url || ''))) throw new Error('请先生成或上传至少 1 张公网定妆参考图');
    c.locked = true; c.lockedAt = Date.now();
    const allLocked = doc.characters.every(x => x.locked && x.name && (x.refImages || []).some(i => /^https?:\/\//.test(i.url || '')));
    if (allLocked) doc.status = this.charReadyState(doc);
    return this.save(doc);
  },
  addAsset(doc, asset) {
    const a = Object.assign({ id: this.uid('ast'), createdAt: Date.now() }, asset);
    a.stage = PRODUCT_STAGES.some(s => s.key === a.stage) ? a.stage : 'product';
    doc.product.assets.push(a);
    // 阶段图变化会改变绑定该阶段镜头的参考图，已有下游产出失效
    if (this.isProcess(doc) && a.stage !== 'product' && (doc.shots || []).some(s => s.stage === a.stage && (s.storyboard.url || s.video.url))) this.invalidateAll(doc);
    return this.save(doc);
  },
  /* 修改资产阶段：过程模式下非成品图不能作主参考，自动取消勾选；绑定旧/新阶段的镜头下游失效 */
  setAssetStage(doc, aid, stage) {
    const a = (doc.product.assets || []).find(x => x.id === aid);
    if (!a) return doc;
    const next = PRODUCT_STAGES.some(s => s.key === stage) ? stage : 'product';
    if (a.stage === next) return doc;
    const prev = a.stage;
    a.stage = next;
    if (this.isProcess(doc) && next !== 'product') doc.product.selectedRefIds = doc.product.selectedRefIds.filter(x => x !== aid);
    if ((doc.shots || []).some(s => (s.stage === prev || s.stage === next) && (s.storyboard.url || s.video.url))) this.invalidateAll(doc);
    return this.save(doc);
  },
  removeAsset(doc, aid) {
    const a = (doc.product.assets || []).find(x => x.id === aid);
    doc.product.assets = doc.product.assets.filter(x => x.id !== aid);
    doc.product.selectedRefIds = doc.product.selectedRefIds.filter(x => x !== aid);
    const d = this.save(doc);
    if (a) this.cleanupMedia([a.url]); // 物理删除 R2 文件
    return d;
  },
  confirmAssets(doc) {
    if (this.isKnowledge(doc)) { doc.status = 'asset_ready'; return this.save(doc); } // 科普流量无产品门槛，直接放行
    if (!doc.product.selectedRefIds.length) throw new Error('请至少选定 1 张产品参考图');
    if (this.isProcess(doc) && !this.selectedRefs(doc).some(a => (a.stage || 'product') === 'product' && /^https?:\/\//.test(a.url || ''))) throw new Error('过程展示模式需至少 1 张「成品展示」阶段的公网图作主参考（原材料 / 过程图不能作主参考）');
    const hadDownstream = doc.shots.some(s => s.storyboard.url || s.video.url);
    if (hadDownstream && doc.status !== 'asset_ready') { this.invalidateAll(doc); }
    doc.status = 'asset_ready';
    return this.save(doc);
  },
  selectedRefs(doc) { return doc.product.assets.filter(a => doc.product.selectedRefIds.includes(a.id)); },
  httpRefs(doc) { return this.selectedRefs(doc).map(a => a.url).filter(u => /^https?:\/\//.test(u)); },
  /* 多角色：每个角色取一张定妆图（正面单图优先，其次三视图，否则第一张），与 @图片N 编号严格对应 */
  charFronts(doc) {
    const urls = [];
    (doc.characters || []).forEach(c => {
      const imgs = (c.refImages || []).filter(i => /^https?:\/\//.test(i.url || ''));
      const front = imgs.find(i => i.view === 'front') || imgs.find(i => i.view === 'sheet') || imgs[0];
      if (front) urls.push(front.url);
    });
    if (!urls.length && doc.character) {
      const imgs = (doc.character.refImages || []).filter(i => /^https?:\/\//.test(i.url || ''));
      const front = imgs.find(i => i.view === 'front') || imgs.find(i => i.view === 'sheet') || imgs[0];
      if (front) urls.push(front.url);
    }
    return urls;
  },
  /* 角色名（与 charFronts 一一对应，用于提示词描述） */
  charNames(doc) {
    return (doc.characters || []).filter(c => (c.refImages || []).some(i => /^https?:\/\//.test(i.url || ''))).map(c => c.name || '角色');
  },
  /* 本镜出场角色：按角色列表顺序返回；旧数据未迁移时默认全部角色 */
  shotCast(doc, s) {
    const chars = doc.characters || [];
    const ids = s && Array.isArray(s.characterIds) ? s.characterIds : null;
    if (ids === null) return chars.slice();
    return chars.filter(c => ids.includes(c.id));
  },
  /* 本镜出场角色的定妆图（与 castNames 一一对应，@图片N 按此顺序编号） */
  castFronts(doc, s) { return this.shotCast(doc, s).map(c => this.charPick(c)).filter(Boolean); },
  castNames(doc, s) {
    return this.shotCast(doc, s).filter(c => (c.refImages || []).some(i => /^https?:\/\//.test(i.url || ''))).map(c => c.name || '角色');
  },
  /* 统一台词说话人标注识别：「角色名：」及「角色名说/道/问/答…」，返回按位置排序的 [{who, at, end, kind}]。
   * parseDialogue / shotSpeakers / resolveSpeaker 共用此口径，避免同一段台词在不同环节得出不同说话人。
   * 冒号标注（kind:'colon'）用于切分台词；动词标注（kind:'verb'）只用于识别说话人，不吞掉正文。
   * 只认本项目建档角色名（长名优先），未建档的标注不识别。 */
  dialogueMarks(doc, text) {
    const raw = String(text || '');
    if (!raw) return [];
    const chars = (doc && doc.characters || []).filter(c => c && String(c.name || '').trim())
      .sort((a, b) => String(b.name).length - String(a.name).length);
    const names = chars.map(c => String(c.name).trim());
    if (!names.length) return [];
    const esc = names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const alt = esc.join('|');
    const edge = '[\\n。！？!?；;，,、\\s「」『』（）()]';
    const out = [];
    const colon = new RegExp('(?:^|' + edge + ')\\s*(' + alt + ')\\s*[:：]', 'g');
    let m;
    while ((m = colon.exec(raw))) out.push({ who: m[1], at: m.index, end: colon.lastIndex, kind: 'colon' });
    const verb = new RegExp('(?:^|' + edge + ')(' + alt + ')\\s*(?:说|道|问|答|喊|轻声|低声|笑着|大声)', 'g');
    while ((m = verb.exec(raw))) {
      if (!out.some(x => Math.abs(x.at - m.index) < 3)) out.push({ who: m[1], at: m.index, end: verb.lastIndex, kind: 'verb' });
    }
    return out.sort((a, b) => a.at - b.at);
  },
  /* 段台词按「角色名：」解析为 [{who, text}]，支持一行多句（妈妈：…。女儿：…）、句中切换（…，女儿：…）与多行。
   * 只认本项目的角色名，按名字长度降序避免短名抢匹配；无标注时返回单条 who:''，走单说话人逻辑。 */
  parseDialogue(doc, text) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    const marks = this.dialogueMarks(doc, raw).filter(x => x.kind === 'colon');
    if (!marks.length) return [{ who: '', text: raw }];
    /* 台词常用「」包住整句，分隔处的右引号会留到上一段尾部，统一剥掉首尾引号 */
    const clean = t => t.trim().replace(/^[「『]+/, '').replace(/[」』]+$/, '').trim();
    const out = [];
    let last = 0, curWho = '';
    for (const m of marks) {
      const seg = clean(raw.slice(last, m.at));
      if (seg) out.push({ who: curWho, text: seg });
      curWho = m.who;
      last = m.end;
    }
    const tail = clean(raw.slice(last));
    if (tail) out.push({ who: curWho, text: tail });
    return out.length ? out : [{ who: '', text: clean(raw) }];
  },
  /* 本镜实际说话人清单（按台词标注出现顺序去重），供多人对白声线绑定使用。
   * 台词里的「角色名：」/「角色名说…」是唯一发声依据；无标注时返回空清单，
   * 由上层按「唯一出场角色 / 未指定」兜底，绝不凭镜头级指定猜说话人。 */
  shotSpeakers(doc, shot) {
    const chars = doc.characters || [];
    const seen = new Set(), out = [];
    const push = nm => {
      const c = chars.find(x => x.name === nm);
      if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); }
    };
    const texts = [
      String((shot && shot.dialogue) || ''),
      ...((shot && Array.isArray(shot.segments)) ? shot.segments.map(g => String((g && g.dialogue) || '')) : [])
    ];
    texts.forEach(t => this.dialogueMarks(doc, t).forEach(x => push(x.who)));
    return out;
  },
  /* 页面展示用说话人标签：多人轮流对白时列出全部说话人，避免只显示其中一人造成误解 */
  speakerLabel(doc, s) {
    if (this.isProcess(doc)) return '旁白';
    const list = this.shotSpeakers(doc, s);
    if (list.length > 1) return list.map(c => c.name || '角色').join('、') + '（轮流对白）';
    return this.speakerName(doc, s);
  },
  /* 本镜主说话人判定：只认台词/段台词中的「角色名：」标注（与 shotSpeakers 同一口径）；
   * 无标注返回 null，绝不默认取首位出场角色（多角色时极易拿错声线年龄）。 */
  resolveSpeaker(doc, shot) {
    const chars = doc.characters || [];
    const byName = nm => chars.find(c => c.name === nm) || null;
    const texts = [
      String((shot && shot.dialogue) || ''),
      ...((shot && Array.isArray(shot.segments)) ? shot.segments.map(g => String((g && g.dialogue) || '')) : [])
    ].filter(Boolean);
    for (const t of texts) {
      const mark = this.dialogueMarks(doc, t).find(x => x.kind === 'colon');
      if (mark) return byName(mark.who);
    }
    for (const t of texts) {
      const mark = this.dialogueMarks(doc, t)[0];
      if (mark) return byName(mark.who);
    }
    return null;
  },
  speakerName(doc, s) {
    if (this.isProcess(doc)) return '旁白'; // 商品过程模式无人出镜，台词一律旁白
    const sp = this.resolveSpeaker(doc, s);
    if (sp) return sp.name || '角色';
    const cast = this.shotCast(doc, s);
    if (cast.length === 1) return cast[0].name || '角色'; // 单人出场无歧义
    return '未指定说话人';
  },
  /* ---------- 配音 skill：音色 / 情绪 / 环境音组装 ---------- */
  voiceDesc(name) { const v = this.voiceByName(name); return v ? v.desc : ''; },
  emotionDesc(name) { const e = EMOTION_DEFAULTS.find(x => x.name === name); return e ? e.desc : ''; },
  /* 环境音：镜头手动填写优先，否则按画面描述关键词匹配，兜底安静背景 */
  ambientFor(shot) {
    const manual = String((shot && shot.ambient) || '').trim();
    if (manual) return manual;
    const scene = String((shot && (shot.scene || shot.dialogue)) || '');
    const hit = AMBIENT_DEFAULTS.find(a => a.match.test(scene));
    return hit ? hit.desc : AMBIENT_FALLBACK;
  },
  /* 本镜音色锚点：台词识别的说话人 → 单人出场镜头唯一角色；
   * 多角色且未指明说话人时返回 kind:'unknown'（无音色样本、通用自然人声），避免张冠李戴；
   * 过程展示模式与未建角色的项目用旁白音色；都未设置时退化为通用自然人声，不阻塞生成 */
  shotVoiceAnchor(doc, shot) {
    const chars = doc.characters || [];
    let sp = null;
    if (!this.isProcess(doc)) {
      sp = this.resolveSpeaker(doc, shot);
      if (!sp && shot && shot.dialogue) {
        const cast = this.shotCast(doc, shot);
        if (cast.length === 1) sp = cast[0];
      }
    }
    if (sp) {
      const v = sp.voice || {};
      const type = String(v.type || '').trim();
      const desc = String(v.desc || '').trim() || this.voiceDesc(type);
      return { who: sp.name || '角色', kind: 'dialogue', type, desc: desc || '自然真实人声，符合角色年龄与性别，真实说话感' };
    }
    const nv = (doc.script && doc.script.narratorVoice) || {};
    const nvType = String(nv.type || '').trim();
    const nvDesc = String(nv.desc || '').trim() || this.voiceDesc(nvType);
    if (!this.isProcess(doc) && chars.length > 1) {
      return { who: '未指定', kind: 'unknown', type: '', desc: nvDesc || '自然真实人声，符合说话人年龄与性别，真实说话感' };
    }
    return { who: '旁白', kind: 'narration', type: nvType, desc: nvDesc || '自然真实旁白人声，叙事感强，平缓讲述' };
  },
  /* 本镜完整配音提示词：音色锚点 + 情绪 + 对话/旁白措辞 + 基础模板 + 环境音 + 动作音效 + 自动配乐 + 音量层次 + 负面词
   * 供视频提示词【声音设计】段与导出配音清单共用；无台词镜头返回空串 */
  shotVoicePrompt(doc, shot) {
    if (!shot || !String(shot.dialogue || '').trim()) return '';
    const a = this.shotVoiceAnchor(doc, shot);
    const spk = this.isProcess(doc) ? [] : this.shotSpeakers(doc, shot);
    const multi = spk.length > 1;
    /* 多人轮流对白：逐人给出音色明细（年龄段/音质/语速/语气），不能只给音色名字，
     * 否则音色名不含年龄时模型拿不到具体声线描述，即使下发了多条 @音频N 仍会听着「年龄对不上」。 */
    const voiceDescOf = c => String((c.voice && c.voice.desc) || '').trim()
      || this.voiceDesc(c.voice && c.voice.type) || '符合其年龄性别的自然人声';
    const parts = [multi
      ? '本镜为多人轮流对白，各角色分别按以下音色明细发声：' + spk.map(c => '「' + (c.name || '角色') + '」：' + voiceDescOf(c)).join('；')
      : a.desc];
    /* 情绪：通用情绪库 + 各说话人音色情绪声线表命中项叠加（音色专属变化优先描述），多人时逐人取后去重 */
    const emoTypes = multi ? spk.map(c => String((c.voice && c.voice.type) || '').trim()).filter(Boolean) : [a.type];
    const vEmo = [...new Set(emoTypes.map(t => this.voiceEmotionDesc(t, shot.emotion)).filter(Boolean))].join('；');
    const emo = this.emotionDesc(shot.emotion);
    const merged = [vEmo, emo].filter(Boolean).join('；');
    if (merged) parts.push('本镜情绪：' + merged);
    if (multi) {
      parts.push('本镜多人轮流对白：' + spk.map(c => '「' + (c.name || '角色') + '」用' + ((c.voice && c.voice.type) || '符合其年龄性别的自然人声')).join('、')
        + '；说话人切换时声线同步切换，各角色年龄与音色严格区分，不混用同一声线，非当前说话人只做聆听与反应、不张嘴');
    } else if (a.kind === 'dialogue') {
      /* 单人说话：同场其他角色只做文字声线提示，不下发音频参考（避免串味） */
      const others = this.shotCast(doc, shot).filter(c => c && (c.name || '角色') !== a.who && c.voice && c.voice.type && c.voice.type !== a.type);
      if (others.length) parts.push('同场其他角色声线：' + others.map(c => '「' + (c.name || '角色') + '」用' + c.voice.type).join('、') + '，本镜仅主说话人开口，其他角色不张嘴');
    }
    parts.push(a.kind === 'dialogue' ? '像真人面对面说话，不是念稿子' : a.kind === 'narration' ? '叙事感强，平缓讲述故事' : '自然口语，符合画面人物年龄与性别');
    parts.push(VOICE_BASE);
    parts.push('环境音：' + this.ambientFor(shot) + '，环境音真实持续、清晰可辨，音量低于人声');
    parts.push(SFX_BASE);
    parts.push(this.shotMusicPrompt(doc, shot));
    parts.push('音量层次：人声＞动作音效＞配乐＞环境音');
    return parts.join('，') + '。负面词：' + VOICE_NEG;
  },
  /* 角色声线绑定（独立成行，供提示词长度保护的各级别保留）：
   * 【声音设计】是一整行长文本，提示词超限时会被压缩成配乐锚点，逐人音色明细与说话人切换约束会一起消失；
   * 这条独立短行不参与压缩，保证即使提示词被裁短，模型仍拿得到「谁用哪条声线、切换时怎么变」。
   * 与 shotVoicePrompt / videoAudioPlan 共用 shotSpeakers 与 shotVoiceAnchor，口径不漂移。 */
  voiceBindingLine(doc, shot) {
    if (!shot || !String(shot.dialogue || '').trim()) return '';
    const a = this.shotVoiceAnchor(doc, shot);
    const spk = this.isProcess(doc) ? [] : this.shotSpeakers(doc, shot);
    const descOf = c => String((c.voice && c.voice.desc) || '').trim()
      || this.voiceDesc(c.voice && c.voice.type) || '符合其年龄性别的自然人声';
    const body = spk.length > 1
      ? spk.map(c => '「' + (c.name || '角色') + '」：' + descOf(c)).join('；')
        + '；说话人切换时声线同步切换，各角色不混用同一声线，非当前说话人只做聆听与反应、不张嘴'
      : (a.kind === 'unknown' ? '本镜说话人未指定：' + a.desc : '「' + a.who + '」：' + a.desc)
        + (this.isProcess(doc) ? '' : '；同场其他角色不张嘴');
    return '【声线绑定】' + body + '。';
  },
  /* 分段出镜清单（兜底用）：第 6 步曾保存过「聚合预览」文本的老项目，第 8 步直接沿用旧文本，
   * 里面没有新的「本段仅出镜：」标注。这里单独给一行完整清单，追加到提交提示词上，不改写用户原文。 */
  segCastSummary(doc, shot) {
    if (!shot || this.isProcess(doc)) return '';
    const segs = Array.isArray(shot.segments) ? shot.segments : [];
    if (segs.length < 2 || (doc.characters || []).length < 2) return '';
    const rows = segs.map((g, i) => {
      const cast = this.segCast(doc, shot, g).map(c => c.name || '角色');
      return '第' + (i + 1) + '段：' + (cast.length ? cast.join('、') : '空镜');
    });
    return '【分段出镜】' + rows.join('；') + '；各段只出现该段标明的角色，未标明的角色不要入画。';
  },
  /* ---------- 自动配乐引擎：把影视配乐规范蒸馏为按镜头实时计算的方向，无需手动操作 ----------
   * 全片统一音色宇宙（按体裁+风格锁定），逐镜按情绪/对白密度/位置/时长自动定调；
   * 纯器乐防乱唱、对白避让分级、卡点留白、版权安全（不出现真实人名/片名/厂牌）。 */
  musicBible(doc) {
    const mode = (doc.basics && doc.basics.videoMode) || 'character';
    const name = String((doc.basics && doc.basics.style) || '');
    /* 描述兜底匹配：自定义风格名不含关键词时，扫描设置页填写的风格明细；
     * 先剔除「避免/禁止/不要…」否定短语，防止「避免卡通化」「避免写实恐怖元素」误命中 */
    const desc = this.styleDesc(name).replace(/(避免|禁止|不要|不得|排除|杜绝)[^，。；、]*/g, '');
    const rules = [
      [/古风|国风|水墨|武侠|仙侠|历史|宫廷/, { palette: '古琴/洞箫/琵琶二选二为主奏，现代弦乐克制铺底，五声音阶留白', anchor: 'sparse pentatonic guzheng and bamboo xiao, subtle erhu sustain, airy oriental negative space', key: 'D 羽调式（关系调 F 宫）', bpm: '60–80', space: 'natural wooden room reverb' }],
      [/悬疑|惊悚|恐怖|犯罪|末日/, { palette: '低频持续音＋心跳/秒表脉冲＋不协和弦乐张力，环境声融合', anchor: 'dark minimalist thriller drone, muffled heartbeat sub-pulse, dissonant string tension', key: 'D Minor', bpm: '50–70', space: 'dry close studio tension' }],
      [/赛博|科幻|未来|机甲/, { palette: '模拟合成器铺底＋脉冲节拍＋冷感金属打击，低频 sub 克制', anchor: 'warm analog synth pad, steady pulsing electronic beat, cold metallic percussion, subtle sub-bass', key: 'A Minor', bpm: '90–110', space: 'wide cinematic synthetic space' }],
      [/萌系|治愈|温暖|可爱|卡通/, { palette: '毛毡钢琴＋拨弦＋木管＋温暖大提琴，微观动态轻盈', anchor: 'intimate felt piano, delicate pizzicato, warm woodwind, cozy cello, gentle micro-dynamics', key: 'F Major', bpm: '75–95', space: 'airy acoustic concert hall warmth' }]
    ];
    /* 名称优先（4 条规则按序），名称全不命中再按同序扫描述；都不命中落项目类型兜底 */
    const hit = rules.find(r => r[0].test(name)) || rules.find(r => r[0].test(desc));
    if (hit) return hit[1];
    if (mode === 'process') return { palette: '毛毡钢琴＋温暖大提琴＋柔和弦乐铺底＋轻微有机打击，匠心治愈', anchor: 'intimate felt piano, warm solo cello, soft string pad, subtle organic percussion, nostalgic major-seventh', key: 'F Major', bpm: '70–85', space: 'airy acoustic concert hall' };
    if (mode === 'knowledge') return { palette: '好奇极简脉冲＋温暖模拟铺底＋轻巧马林巴/拨弦，中频通透不抢讲解', anchor: 'curious minimal pulse, warm analog pad, light mallet and pizzicato, clean mid-range', key: 'C Major', bpm: '80–95', space: 'intimate dry studio warmth' };
    return { palette: '温暖上行商业流行管弦混合，清晰稳定节拍网格便于剪辑踩点，明亮拨弦＋柔和钢琴＋轻打击', anchor: 'warm upbeat commercial pop-orchestral hybrid, clear steady beat grid, bright plucked strings, soft piano', key: 'C Major', bpm: '90–110', space: 'intimate dry studio warmth' };
  },
  /* 对白密度分级：D0 无对白 / D1 间歇 / D2 密集（决定配乐避让强度） */
  dialogueLevel(doc, shot) {
    const chars = this.speechChars(shot && shot.dialogue, doc);
    if (!chars) return 'D0';
    const dur = Number(shot && shot.duration) || 0;
    const rate = dur > 0 ? chars / dur : chars;
    return rate > 3 ? 'D2' : 'D1';
  },
  /* 情绪→配乐色彩映射：AI 分镜定的镜头情绪直接驱动配乐色彩 */
  musicMood(emotion) {
    const m = {
      '愤怒': '紧张推进的节奏弦乐＋急促打击，压迫感强',
      '哭泣委屈': '稀疏忧伤大提琴＋缓慢脆弱钢琴，克制催泪',
      '惊恐慌张': '神经质断奏脉冲＋上行不协和张力',
      '冷笑不屑': '冷感极简律动＋狡黠拨弦',
      '疲惫绝望': '缓慢荒凉持续音＋渐弱稀疏音符',
      '激昂热血': '凯旋式铜管渐强＋史诗驱动打击，高燃翻盘'
    };
    return m[emotion] || '';
  },
  /* 本镜自动配乐方向：全片音色锚点 + 情绪色彩 + 对白避让 + 开场钩子 + 动态弧线 + 纯器乐锁 + 卡点留白 + 版权安全 */
  shotMusicPrompt(doc, shot) {
    const bible = this.musicBible(doc);
    const lvl = this.dialogueLevel(doc, shot);
    const mood = this.musicMood(shot && shot.emotion);
    const idx = (doc.shots || []).findIndex(x => x.id === (shot && shot.id));
    const parts = [];
    parts.push('配乐（全片统一音色：' + bible.palette + '；调性 ' + bible.key + '；BPM ' + bible.bpm + '；声场 ' + bible.space + '）');
    parts.push('Global Sonic Anchor: ' + bible.anchor);
    if (mood) parts.push('本镜情绪色彩：' + mood);
    if (idx === 0) parts.push('前 3 秒建立情绪钩子');
    if (lvl === 'D0') parts.push('无对白：全频段饱满编曲，主旋律可推前景');
    else if (lvl === 'D1') parts.push('间歇对白：中低动态 p–mp，留白乐句，避开对白起句瞬间');
    else parts.push('密集对白：中频让位，禁用 300Hz–3kHz 抢戏主奏（高亢萨克斯/密集钢琴琶音/尖锐电吉他），改低频温暖铺底＋极简高频点缀，动态 pp–p，低于人声约 18–22dB');
    if (Number(shot && shot.duration) > 15) parts.push('按时间轴动态演进：开场稀疏铺垫→中段渐强推进→高潮点冲击→结尾余韵衰减，杜绝一平到底');
    parts.push('情绪爆发/反转点前可骤停 0.5–1 秒留白再接低频冲击，不全程铺满音乐');
    parts.push('开场淡入约 1 秒、结尾淡出约 1.5 秒');
    parts.push('purely instrumental, no vocals, no singing, no lyrics, no spoken word');
    parts.push('版权安全：不出现真实作曲家/歌手/乐队/影视/游戏/厂牌名，纯声学配器术语');
    return parts.join('，');
  },
  /* 角色数量 / 名称变化后，已确认提示词里的 @图片N 与角色名会过时，统一降为草稿待复核 */
  demotePrompts(doc) { (doc.shots || []).forEach(s => { if (s.prompt && s.prompt.text) s.prompt.status = 'draft'; }); },
  setShots(doc, shots) {
    const hadDownstream = doc.shots.some(s => s.storyboard.url || s.video.url);
    if (hadDownstream) this.invalidateAll(doc);
    doc.shots = shots; this.speechCheck(doc);
    if (STATES.indexOf(doc.status) > STATES.indexOf('asset_ready')) doc.status = 'asset_ready';
    return this.save(doc);
  },
  saveShot(doc, shot) {
    const i = doc.shots.findIndex(s => s.id === shot.id);
    if (i < 0) return doc;
    const old = doc.shots[i];
    const ids = Array.isArray(shot.characterIds) ? shot.characterIds.slice() : (old.characterIds || []).slice();
    const stage = shot.stage != null ? (PRODUCT_STAGES.some(x => x.key === shot.stage) ? shot.stage : '') : (old.stage || '');
    // 分镜编排（镜头内分段）：传入则替换，否则沿用；镜头层台词/画面由分段派生
    const hasSeg = Array.isArray(shot.segments);
    // 段数统一上限：任何入口写入的段（AI 拆分/手动/导入）都不得超过项目配置的 segMax，超过截断并重排编号
    let segments = hasSeg ? shot.segments.map((g, gi) => this.newSegment(gi + 1, g)) : (old.segments || []).slice();
    if (segments.length > this.segMax(doc)) segments = this.clampSegments(segments, doc);
    const segChanged = hasSeg && JSON.stringify(old.segments || []) !== JSON.stringify(segments);
    // 单镜时长上限：任何入口（AI 拆分/手动/导入）统一钳制，超限自动压缩并重铺段时间轴
    const dur = this.clamp(Math.round(Number(shot.duration) || old.duration || 5), this.SHOT_DUR_MIN, this.shotDurMax(doc));
    const durChanged = old.duration !== dur;
    const changed = durChanged || segChanged || old.note !== shot.note
      || JSON.stringify(old.characterIds || []) !== JSON.stringify(ids) || (old.stage || '') !== stage;
    if (changed && (old.storyboard.url || old.video.url)) {
      this.invalidateShot(old);
      /* 失效传播到项目状态：第 5 步编辑走 saveShot（setShots 另有回退），
       * 不回退会让「继续编辑」仍落在 video/review 页、步骤条停留在后端步骤，看不到该回第 7/8 步重做。 */
      if (STATES.indexOf(doc.status) > STATES.indexOf('asset_ready')) doc.status = 'asset_ready';
    }
    // 段数变化：记录被删段的分镜图 URL 供物理清理，再按新段对齐图数组
    const removedSbUrls = [];
    if (segChanged && Array.isArray(old.storyboards)) {
      const keepIds = new Set(segments.map(g => g.id));
      old.storyboards.forEach(sb => { if (sb && sb.url && !keepIds.has(sb.segId)) { removedSbUrls.push(sb.url); if (sb.prevUrl) removedSbUrls.push(sb.prevUrl); } });
    }
    Object.assign(old, { duration: dur, note: shot.note, characterIds: ids, stage, segments });
    if (durChanged || segChanged) this.normalizeSegmentTimes(old); // 时长微调 / 分段变化后归一化时间轴到镜头时长
    this.syncShotFromSegments(old); // 派生镜头层台词/画面，重新编号 Gxx
    if (segChanged) { this.alignStoryboards(old); this.alignPrompts(old); } // 段变化：分镜图与提示词都按新段对齐（按位置保留，新段补空）
    this.speechCheck(doc);
    const d = this.save(doc);
    if (removedSbUrls.length) this.cleanupMedia(removedSbUrls);
    return d;
  },
  /* 兼容入口：有段时写第一段并同步聚合；无段（旧数据）时直接写聚合 text */
  savePromptText(doc, sid, text) {
    const s = this.shotById(doc, sid); if (!s) return doc;
    const t = String(text || '').trim();
    const segs = Array.isArray(s.prompt.segs) ? s.prompt.segs : [];
    if (segs.length) { const it = segs[0]; if (it.text !== t && (s.storyboard.url || s.video.url)) this.invalidateShot(s); it.text = t; it.status = 'draft'; this.syncPromptMaster(s); }
    else { if (s.prompt.text !== t && (s.storyboard.url || s.video.url)) this.invalidateShot(s); s.prompt.text = t; s.prompt.status = 'draft'; }
    return this.save(doc);
  },
  confirmPrompt(doc, sid) { const s = this.shotById(doc, sid); if (!s) return doc; if (!String(s.prompt.text || '').trim()) throw new Error('提示词不能为空'); const segs = Array.isArray(s.prompt.segs) ? s.prompt.segs : []; if (segs.length) segs.forEach(it => { if (String(it.text || '').trim()) it.status = 'confirmed'; }); s.prompt.status = 'confirmed'; return this.save(doc); },
  snapshotPrompt(doc, sid) { const s = this.shotById(doc, sid); if (s) { s.prompt.snapshots.push({ id: 'PROMPT-SNAP-' + (s.prompt.snapshots.length + 1), text: s.prompt.text, savedAt: Date.now() }); this.save(doc); } return doc; },
  deletePromptSnapshot(doc, sid, snapId) { const s = this.shotById(doc, sid); if (s) { s.prompt.snapshots = s.prompt.snapshots.filter(x => x.id !== snapId); this.save(doc); } return doc; },
  restorePromptSnapshot(doc, sid, snapId) { const s = this.shotById(doc, sid); const sn = s && s.prompt.snapshots.find(x => x.id === snapId); if (sn) { s.prompt.text = sn.text; this.save(doc); } return doc; },
  /* 是否本桶 R2 文件（可物理删除 / 清理历史指针） */
  isR2Url(u) { const b = cloudCfg().mediaBase; return !!(b && typeof u === 'string' && u.startsWith(b + '/media/')); },
  /* 按段设置分镜图：定位 shot.storyboards 中 segId 对应项，写入后同步聚合视图 */
  setSegStoryboard(doc, sid, segId, url, extra) {
    const s = this.shotById(doc, sid); if (!s) return doc;
    if (!Array.isArray(s.storyboards)) s.storyboards = [];
    let sb = s.storyboards.find(x => x && x.segId === segId);
    if (!sb) { sb = this.newStoryboardItem(segId); s.storyboards.push(sb); }
    const old = sb.url;
    sb.status = 'success'; sb.url = url; sb.confirmed = false; sb.attempts++;
    Object.assign(sb, { transferred: false, srcUrl: '' }, extra || {});
    if (old && old !== url && this.isR2Url(old) && sb.prevUrl === old) sb.prevUrl = '';
    this.syncStoryboardMaster(s);
    const d = this.save(doc);
    if (old && old !== url) this.cleanupMedia([old]); // 重新生成：物理删除旧版本 R2 文件
    return d;
  },
  /* 兼容入口：旧调用（无 segId）落到第一段 */
  setStoryboard(doc, sid, url, extra) {
    const s = this.shotById(doc, sid); if (!s) return doc;
    const segId = (Array.isArray(s.storyboards) && s.storyboards[0] && s.storyboards[0].segId) || 'G01';
    return this.setSegStoryboard(doc, sid, segId, url, extra);
  },
  confirmSegStoryboard(doc, sid, segId) {
    const s = this.shotById(doc, sid); if (!s) return doc;
    const sb = (s.storyboards || []).find(x => x && x.segId === segId);
    if (!sb || sb.status !== 'success') throw new Error('请先生成该段分镜图');
    sb.confirmed = true;
    this.syncStoryboardMaster(s);
    if (doc.shots.length && doc.shots.every(x => x.storyboard.confirmed)) doc.status = 'storyboard_ready';
    return this.save(doc);
  },
  /* 兼容入口：确认该镜头全部已生成的段 */
  confirmStoryboard(doc, sid) {
    const s = this.shotById(doc, sid); if (!s) return doc;
    (s.storyboards || []).forEach(sb => { if (sb && sb.status === 'success') sb.confirmed = true; });
    if (!(s.storyboards || []).length) {
      if (s.storyboard.status !== 'success') throw new Error('请先生成分镜图');
      s.storyboard.confirmed = true;
    }
    this.syncStoryboardMaster(s);
    if (doc.shots.length && doc.shots.every(x => x.storyboard.confirmed)) doc.status = 'storyboard_ready';
    return this.save(doc);
  },
  /* 某镜头是否所有段都已生成并确认（页面7进度/顺序生成判定） */
  storyboardDone(s) {
    const list = (Array.isArray(s.storyboards) && s.storyboards.length) ? s.storyboards : [s.storyboard];
    return list.length > 0 && list.every(x => x && x.confirmed && x.url);
  },
  passPilot(doc) { doc.pilot.status = 'passed'; doc.pilot.confirmedAt = Date.now(); doc.pilot.shotId = doc.shots.length ? doc.shots[0].id : ''; return this.save(doc); },
  startBatch(doc) { doc.status = 'video_generating'; doc.generation.batchStatus = 'running'; return this.save(doc); },
  /* taskModel：提交时生效的模型 ID，供轮询/恢复查询解析同一把 Key（模型级独立 Key 场景，提交后换模型不影响续查原任务） */
  setVideoTask(doc, sid, taskId, taskModel) { const s = this.shotById(doc, sid); if (s) { s.video.taskId = taskId; s.video.taskModel = taskModel || ''; s.video.status = 'generating'; this.save(doc); } return doc; },
  setVideoSuccess(doc, sid, url, extra) {
    const s = this.shotById(doc, sid); if (!s) return doc;
    const old = s.video.url;
    s.video.status = 'success'; s.video.url = url; s.video.version++; s.video.attempts++;
    Object.assign(s.video, { transferred: false, srcUrl: '' }, extra || {});
    if (old && old !== url && this.isR2Url(old) && s.video.prevUrl === old) s.video.prevUrl = ''; // 旧文件将被物理删除，清历史指针避免死链
    s.review.result = 'pending'; Object.keys(s.review.checklist).forEach(k => s.review.checklist[k] = false);
    if (doc.shots.length && doc.shots.every(x => x.video.status === 'success')) { doc.status = 'video_ready'; doc.generation.batchStatus = 'done'; }
    const d = this.save(doc);
    if (old && old !== url) this.cleanupMedia([old]); // 重新生成：物理删除旧版本 R2 文件
    return d;
  },
  setVideoFailed(doc, sid) { const s = this.shotById(doc, sid); if (s) { s.video.status = 'failed'; s.video.attempts++; this.save(doc); } return doc; },
  setReview(doc, sid, result, checklist, failReason, note) {
    const s = this.shotById(doc, sid); if (!s) return doc;
    s.review.result = result; s.review.checklist = Object.assign({}, s.review.checklist, checklist || {});
    s.review.failReason = failReason || ''; s.review.note = note || '';
    return this.save(doc);
  },
  markExported(doc, subsetIds) { doc.export.lastExportAt = Date.now(); doc.export.subsetShotIds = subsetIds || []; doc.status = 'reviewed'; return this.save(doc); },
  videoStats(doc) { const t = doc.shots.length; const ok = doc.shots.filter(s => s.video.status === 'success').length; const fail = doc.shots.filter(s => s.video.status === 'failed').length; const gen = doc.shots.filter(s => s.video.status === 'generating').length; return { total: t, ok, fail, gen, pending: t - ok - fail - gen }; },
  /* 预估消耗（按项目内已有生成记录 × 当前配置单价估算，非账单）：
   * - 分镜图：各段 attempts 合计（成功生成次数）× 图片配置单价；
   * - 定妆图 / 产品图：按现存公网图片张数估（含手动上传，可能略高）× 图片配置单价；
   * - 视频：各镜头 attempts（含失败重试）× 该镜提交时模型的单价；按秒计费再乘镜头时长；
   * - 单价缺失的部分不计入金额，unknown 计数提示「估算不完整」（卡片显示 ¥xx+）。 */
  estimateCost(doc) {
    const ip = this.activeImgProfile();
    const imgPrice = ip && ip.price !== '' && ip.price != null && isFinite(Number(ip.price)) ? Number(ip.price) : null;
    let imgCalls = 0;
    (doc.shots || []).forEach(s => {
      const list = (Array.isArray(s.storyboards) && s.storyboards.length) ? s.storyboards : [s.storyboard];
      list.forEach(sb => { imgCalls += Number(sb && sb.attempts) || 0; });
    });
    const charImgs = (doc.characters || []).reduce((a, c) => a + ((c.refImages || []).filter(i => i && /^https?:\/\//.test(i.url || '')).length), 0);
    const prodImgs = (((doc.product && doc.product.assets) || []).filter(a => a && /^https?:\/\//.test(a.url || '')).length);
    imgCalls += charImgs + prodImgs;
    let video = 0, videoCalls = 0, videoSeconds = 0, videoUnknown = 0;
    (doc.shots || []).forEach(s => {
      const v = s.video || {}; const n = Number(v.attempts) || 0; if (!n) return;
      videoCalls += n;
      const mid = v.taskModel || v.model || (doc.generation && doc.generation.videoModel) || '';
      const m = this.videoModelMeta(mid);
      if (!m || !isFinite(Number(m.price))) { videoUnknown += n; return; }
      if (m.billing === 'second') { const dur = Number(s.duration) || 0; videoSeconds += dur * n; video += Number(m.price) * dur * n; }
      else video += Number(m.price) * n;
    });
    const img = imgPrice != null ? imgCalls * imgPrice : 0;
    const unknown = videoUnknown + (imgPrice == null ? imgCalls : 0);
    return { total: img + video, img, video, imgCalls, charImgs, prodImgs, imgPrice, videoCalls, videoSeconds, unknown, hasAny: imgCalls + videoCalls > 0 };
  }
};

/* 启动引导：先于一切页面逻辑执行（core.js 是首个加载的脚本）。
 * 1) 先继承驾驶舱登录态（同源口令）自动启用云端连接；
 * 2) 连通性探测异步进行（不阻塞首屏）；
 * 3) 首屏预热：把本页启动必读的键合并成一次往返填入页内缓存，后续渲染全部命中缓存。 */
autoLoginFromCockpit();
cloudBoot();
(function bootWarm() {
  try {
    if (typeof location === 'undefined' || !cloudCfg().enabled) return;
    SC.clearFlag(); // 清上次刷新守卫标记（缓存已与服务端一致，正常 304 不会再触发刷新）
    const page = (location.pathname.split('/').pop() || '');
    const pid = new URLSearchParams(location.search).get('id');
    /* 偏好会话缓存命中：直接注入页内缓存，首屏零 prefs 网络往返（音色库等近静态配置换页复用） */
    const sc = SC.get();
    const prefsCached = !!sc;
    if (prefsCached) NB._cache.set('alien:prefs', sc.v);
    if (pid) {
      /* 启动即读偏好的页面（风格/音色/模型/音频参考）：未命中会话缓存时项目+偏好一次取回；
       * 其余项目页（产品资产/分镜编排/分镜图/评审）启动只读项目文档，偏好留到点击生成时再读 */
      const needPrefs = { 'setup.html': 1, 'script.html': 1, 'character.html': 1, 'prompt.html': 1, 'video.html': 1 };
      const keys = ['alien:project:' + pid];
      if (needPrefs[page] && !prefsCached) keys.push('alien:prefs');
      NB.warm(keys);
    } else if (page === 'settings.html') {
      if (!prefsCached) NB.warm(['alien:prefs']);
    } else if (page === 'list.html') {
      NB.warm(['alien:index']);
      NB.keys('alien:project:'); // 前缀响应自带项目全文，顺带填缓存：列表卡片渲染零额外往返
    }
    if (prefsCached) SC.revalidate(); // 后台异步校验云端版本：304 静默 / 200 采纳最新（不阻塞首屏）
  } catch (e) { /* 预热失败静默回退：各页照常逐键同步读 */ }
})();
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('pagehide', () => {
    window.__pageHiding = true; // 禁止任何后续同步 XHR 兜底（Chrome 在卸载阶段已禁用）
    try { Store.flushKeepalive(); } catch (e) { /* 兜底失败已留诊断日志 */ }
  });
  window.addEventListener('online', () => { try { SaveQ._kick(); SaveQ._prepAll(); } catch (e) { /* 忽略 */ } }); // 网络恢复：立即补传待落库写入，并为离线期间的存量修改补备兜底报文
  // 浏览器前进 / 后退会从 bfcache 原样恢复旧页面快照：不重新执行脚本、不重新拉云端，
  // 旧 DOM 与旧内存数据会把已切换的视频模式 / 镜头数等显示回旧值（看似"改了没生效"）。
  // 恢复时强制重新加载，走 cloudBoot 取最新数据，保证所见即所存。
  window.addEventListener('pageshow', (ev) => { if (ev.persisted) location.reload(); });
}
if (typeof document !== 'undefined' && document.addEventListener) {
  // 切后台 / 锁屏时尽力异步补传（所有现代浏览器已禁止卸载阶段同步 XHR，统一走异步 fetch）；回前台立即补传
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { try { Store.flush(); } catch (e) { /* 忽略 */ } }
    else { try { SaveQ._kick(); } catch (e) { /* 忽略 */ } }
  });
}
