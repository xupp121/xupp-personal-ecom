/* api.js — 图片 / 视频生成客户端 + AI 脚本客户端（多配置直连）
 * 图片：同步 POST（地址填什么请求什么），返回 data[0].url；OpenAI 兼容协议可按配置下发 size / quality 尺寸画质档位
 * 视频：按厂商协议提交（mixed-array 混装数组 + @引用 / ref-arrays 分类参考数组）；提交后 GET {同一地址}/{task_id} 轮询
 * AI 脚本：OpenAI 兼容 chat/completions
 */
'use strict';

/* 电影级镜头语言速查（浓缩自《电影级分镜生成规范》）：中文名称（英文）＋当前画面具体执行；
 * 第五步分镜与第六步提示词优化共用，只选当前真正采用项，不整串复制候选表 */
const CINE_TERMS = `【镜头语言速查（写法：中文名称（英文）＋具体执行，只选实际采用项）】
景别：大远景（EWS）、远景/全景（WS）、中全景（MWS）、中景（MS）、中近景（MCU）、近景（CU）、特写（ECU）、大特写（BCU）、过肩（OTS）、双人镜头（Two Shot）、插入镜头（Insert Shot）。
机位角度：平视（Eye Level）、俯拍（High Angle）、仰拍（Low Angle）、鸟瞰（Bird's Eye View）、荷兰角（Dutch Angle）、主观视角（POV）。
运镜：固定（Static Shot/Locked-off）、缓推（Dolly In/Push In）、拉远（Dolly Out）、横移/跟拍（Tracking Shot）、摇（Pan）、俯仰（Tilt Up/Down）、升降（Crane Shot）、环绕（Orbit/Arc Shot）、稳定器跟拍（Steadicam）、手持（Handheld）、变焦（Zoom In/Out）、跟焦（Rack Focus）、甩镜（Whip Pan）、一镜到底（Long Take）。
光学：广角纵深（Wide-angle Lens）、长焦压缩（Telephoto Lens）、浅景深虚化（Shallow DOF/Bokeh）、深焦（Deep Focus）、微距（Macro）。
光线：高调（High Key）、低调（Low Key）、硬光（Hard Light）、柔光（Soft Light）、逆光/剪影（Backlight/Silhouette）、黄金时刻（Golden Hour）、蓝时刻（Blue Hour）、霓虹（Neon Lighting）、明暗对比（Chiaroscuro）、顶光（Top Light）、伦勃朗侧光（Rembrandt Lighting）、实用光源（Practical Light）、体积光（Volumetric Light/God Rays）。
色彩：暖调（Warm Tone）、冷调（Cool Tone）、橙蓝调（Teal & Orange）、低饱和（Desaturated）、单色（Monochromatic）、互补色（Complementary Colors）、高饱和（Hyper-saturated）。
构图：三分法（Rule of Thirds）、对称（Symmetrical Composition）、引导线（Leading Lines）、框中框（Frame within Frame）、负空间（Negative Space）、对角线（Diagonal Composition）、单点透视（One-point Perspective）、前景遮挡（Foreground Element）、镜像反射（Mirror Reflection）。`;
/* 镜头写作铁律：供第六步提示词 AI 优化注入（第五步分镜在 JSON 字段说明中内联精简版） */
const CINE_RULES = `【镜头写作铁律】
1. 先定观众此刻要看懂什么（哪项动作/证据/关系变化），再选景别与机位；不按说话人逐句正反打，不套固定镜序。
2. 运镜写成可执行过程：起幅（机位相对主体与场景锚点的位置、起始画面）→运动（何时启动、沿何路径、何速度、跟随谁）→落幅（落到谁/什么关系、结束取景）；固定镜头同样写明主体、机位朝向与持续观察目的，严禁「固定镜头，人物迎上」等标签敷衍。
3. 构图名实相符：三分法写明靠哪条三分线与留白方向；引导线写明由什么线条指向谁；框中框须有真实可见边界；不整串复制候选表，不自造模糊标签。
4. 固定与运动并重：按整段事件与节奏主动设计，不默认全固定，也不把所有运动缩水成一个慢推；不为凑技法加无意义晃动、环绕或变焦。
5. 具象化表演：心理与情绪写成可见动作——眼神落点、肌肉紧绷、呼吸起伏、停顿、姿态变化、物件交互；禁止「内心崩溃」「眼神闪过杀意」等抽象描写。
6. 光影物理：光源位置/方向/色温随空间固定，切换机位绝不重置灯位与影子；低照度写明真实光源与可见范围，不凭空补光、不用无来源轮廓光。`;

/* JSON 输出防解析失败约束：模型常在字符串值内写未转义英文双引号导致 JSON.parse 失败 */
const JSON_SAFE = '严格输出可被 JSON.parse 直接解析的合法 JSON：字符串值内如需引用词语一律用中文引号「」，禁止未转义的英文双引号、裸换行与控制字符；键名按示例固定，不得在值内嵌套新键；每个字段按示例顺序完整写完再写下一个，不得省略字段、漏写引号或括号；数组/对象末尾不要多逗号；不要用 Markdown 代码块包裹。';

/* 视频提示词安全长度上限（字符）：上游视频模型提示词上限 10000 字，留约 5% 余量防尾部约束被截断；
 * 早期按 muse 单段模型约 4000 字上限设为 3800，现已放宽到 10000，故默认值改为 9500。
 * 模型管理条目可选 maxPromptChars 按模型覆盖（0 / 未配置 = 用本默认值）；压缩只在超限时触发，
 * 不是每次都精简：未超限的原样提交，逐拍画面/台词/音色明细一字不动。 */
const PROMPT_CHAR_LIMIT = 9500;

/* 人物关系与称呼一致性（剧本四入口共用硬规则）：防对未出场人物说话（如喊不在场的「爸」）、
 * 称呼前后不一致、年龄与身份矛盾（52岁称青年）、多人对话结尾长段独白；输出前强制逐行自检。
 * 轮流说话约束只限多人对话——单人口播/单人讲解模式天然连续独白，不得误伤 */
const CAST_CONSISTENCY_REQ = '【人物关系与称呼一致性（硬性）】characters 的 desc 必须写明性别、年龄段、身份及与其他角色的关系和互相称呼；台词中的称呼（爸/妈/叔/婶/奶奶/姐/哥/师傅等）必须与人物年龄、辈分、关系吻合，同一角色全片称呼一致；严禁对未出场人物说话（如父亲不在场却喊「爸，您看」）；年龄与身份不得矛盾（如 52 岁称「青年」）。【人物精简与姓名区分（硬性）】人物贵精不贵多：30 秒内 2-3 人、60 秒内不超过 4 人、120 秒内不超过 6 人、更长也不超过 8 人，功能相近的过场角色一律合并（如把多个同类职能的旁观者并为一个人）；全部角色姓名互不相同且一眼可辨：任意两人不得同姓、不得共用同一个名（如「张怀山」与「李怀山」）、不得音近形近；姓名生活化、好记、贴合年龄辈分（老一辈如秀兰/建国，中青年如伟/婷，孩童如小雨/豆豆），避免生僻文艺腔；台词行「姓名：」必须与 characters 的 name 逐字一致，不得简写漏字（人物表「张怀山」不得标成「张怀」），严禁另起小名/昵称指代角色（不得出现人物表之外的小名）；每句台词的内容、口吻、立场必须属于该说话人本人，严禁张冠李戴（如把孩童的台词标给中年人、把外人的台词标给自家人）；role 按戏剧分量判定：驱动主冲突、承担核心卖点、台词量最大的人物必须标为主角，主角合计台词量占全片六成以上，配角只做功能性短台词，严禁配角台词量远超主角。【卖点主体与出场人物（硬性）】核心卖点/产品信任状台词（产地/工艺/材质/包装/功效等）必须由卖家/主角说出，买家/质疑者只负责质疑、体验后的认可与情绪反应，不得由买家输出卖点；台词呼唤/指向的对象必须是 characters 中已出场人物，不得呼唤未出场的家人（父亲未出场不得喊「爸，走」），不得引入未建档的具名第三人（如老赵/老周），提及未出场者用「同事/我让人/家里那位」等泛称。【立场与台词归属（硬性）】characters 的 desc 必须写明该人物的立场：卖方/推荐方（卖家、店主、经销商、厂家、主播、讲解人）或买方/质疑方（顾客、邻居、旁观者）；每句台词的立场必须与说话人本人一致——卖方/主角严禁说出质疑、否定、贬低自家产品或价格的台词（如「一斤上百？这坚果也敢卖？」「这么贵谁买？」「别买」），这类台词一律由买方/质疑方角色说出；买方/质疑方在验证之前也不得抢先陈述核心卖点或替卖家背书；若开场钩子是当众质疑/贬低/挑衅型，说这句质疑的角色必须是质疑方，卖方/主角只能作为被质疑后回应、澄清、展示的一方。称呼必须与被称呼者的性别吻合（称男性不得用「闺女/姑娘/丫头」，称女性不得用「小子/小伙子」）。多人对话时：相邻两行台词的说话人不得相同，同一人长段内容拆成短句由其他角色插话、追问或反应隔开，结尾卖点/总结口播同样拆成多人对话，全片不得出现连续 3 行以上同一人独白（单人口播/单人讲解模式除外）。输出前逐行自检：每行说话人都在 characters 中且姓名逐字一致、台词口吻与说话人年龄身份相符、该行立场与说话人的卖方/买方身份一致（卖方未自我质疑、买方未抢先念卖点）、称呼与人物设定及其性别一致、台词是纯中文口语没有夹杂英文、产品事实只来自提供的卖点，多人对话时相邻行说话人不同。';

/* 把 OpenAI 兼容 SSE 流聚合为单个 chat.completion 结构，供 aiChat 复用原有解析逻辑。
 * 流式让上游边生成边回字节，Worker 透传后 Cloudflare 边缘早收到响应，避免长生成触发 524 源站超时。 */
function sseToCompletion(txt) {
  let content = '', reasoning = '', finish = null, usage = null, model = null, id = null;
  String(txt).split(/\r?\n/).forEach(line => {
    const t = line.trim();
    if (!t.startsWith('data:')) return;
    const data = t.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let j; try { j = JSON.parse(data); } catch (e) { return; }
    if (j.usage) usage = j.usage;
    if (j.model) model = j.model;
    if (j.id) id = j.id;
    const ch = j.choices && j.choices[0];
    if (!ch) return;
    const d = ch.delta || ch.message || {};
    if (typeof d.content === 'string') content += d.content;
    else if (Array.isArray(d.content)) content += d.content.map(x => typeof x === 'string' ? x : (x && x.text) || '').join('');
    if (typeof d.reasoning_content === 'string') reasoning += d.reasoning_content;
    if (ch.finish_reason) finish = ch.finish_reason;
  });
  return { id, model, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content, reasoning_content: reasoning }, finish_reason: finish }], usage };
}

const API = {
  imgHeaders() { const p = Core.activeImgProfile(); return { 'Authorization': 'Bearer ' + (p ? p.apiKey : ''), 'Content-Type': 'application/json' }; },
  /* 模型级独立 API Key（可选）：配置了走该 Key（同厂商不同分组计价场景），留空回退该模型所属厂商配置的 Key；
   * 厂商路由收口在 Core.videoProfileForModel（模型必须绑定所属厂商），提交与轮询共用 */
  videoHeaders(modelId) {
    return { 'Authorization': 'Bearer ' + this.videoAuthKey(modelId), 'Content-Type': 'application/json' };
  },
  videoAuthKey(modelId) {
    const p = Core.videoProfileForModel(modelId);
    const m = modelId ? Core.videoModelMeta(modelId) : null;
    return (m && String(m.apiKey || '').trim()) || (p ? p.apiKey : '');
  },
  /* 接口协议按报文格式命名，不绑定平台：图片 json-url / openai，视频 mixed-array / ref-arrays；
   * 旧值 xw / xw-v2 与缺省一律归一为默认协议，历史配置无需迁移。接新厂商报文格式相同选同协议即可 */
  imgProtocol(p) { return (p && p.protocol) === 'openai' ? 'openai' : 'json-url'; },
  videoProtocol(p) { return (p && p.protocol) === 'ref-arrays' ? 'ref-arrays' : 'mixed-array'; },
  headers() { return this.imgHeaders(); },
  /* 统一 HTTP 封装：所有生成 / 轮询 / AI 请求共用。
   * 超时兜底（默认 120 秒，可用 opts.timeout 覆盖）：上游挂起时 fetch 与流式 body 读取都会一直等待，
   * 之前无超时会让按钮永久停在「生成中…」、批量循环卡死，只能刷新页面；现在超时抛可读错误并恢复按钮。
   * AbortController 在 r.text() 读取阶段同样生效，能打断迟迟不结束的 SSE 流。 */
  async http(url, opts) {
    opts = opts || {};
    const ms = Math.max(1000, Number(opts.timeout) || 120000);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const reqOpts = Object.assign({}, opts);
    delete reqOpts.timeout;
    delete reqOpts.silent;
    /* 外部取消信号与超时兜底并联：任一触发都打断 fetch / 流读取 */
    const ext = opts.signal || null;
    if (ctrl) {
      reqOpts.signal = ctrl.signal;
      if (ext) { if (ext.aborted) ctrl.abort(); else ext.addEventListener('abort', () => ctrl.abort(), { once: true }); }
    }
    const to = ctrl ? setTimeout(() => ctrl.abort(), ms) : 0;
    let r, txt;
    try {
      r = await fetch(url, reqOpts);
      txt = await r.text();
    } catch (e) {
      if (to) clearTimeout(to);
      const aborted = !!(e && (e.name === 'AbortError' || e.name === 'TimeoutError'));
      const cancelled = !!(ext && ext.aborted);
      /* 同源地址 / 自有 Worker 端点（/api/ai/chat、/api/kv、/api/media/*）本身已带 CORS 或不需要预检，
       * 此时「多为跨域被拦截」是误导；改给连接层排查方向（网络抖动、部署瞬间、上游长连接被网关掐断）。
       * 只有第三方 API 直连才保留跨域提示；前缀「网络请求失败」不变，testProfile 的文案匹配仍生效 */
      const ownEndpoint = (() => {
        const s = String(url || '');
        const origin = (typeof location !== 'undefined' && location.origin) || '';
        const path = s.replace(/^https?:\/\/[^/]+/i, '');
        return /^\//.test(s) || (!!origin && (s === origin || s.indexOf(origin + '/') === 0)) || /^\/api\/(ai\/chat|kv|media)\b/.test(path);
      })();
      const msg = cancelled
        ? '已取消请求'
        : aborted
          ? '请求超时（' + Math.round(ms / 1000) + ' 秒无响应）：上游可能拥堵或地址不通，请稍后重试；若已提交生成任务，先到对应页面查看任务状态，不要重复提交'
          : '网络请求失败：' + e.message + (ownEndpoint
            ? '（同源/自有 Worker 端点，不是跨域问题：多为网络抖动、服务端部署瞬间或上游长连接被网关断开，请检查网络后重试）'
            : '（多为网络抖动、连接被重置或跨域被拦截；若该接口此前能正常返回错误响应，通常是瞬时网络故障，稍后重试即可）');
      if (!cancelled) Core.logError('API请求', msg, url);
      const err = new Error(msg);
      if (cancelled) err.cancelled = true;
      if (aborted || cancelled) err.httpStatus = 0; // 超时/取消按瞬时故障，不触发 aiChat 的 400/5xx 特殊重试
      throw err;
    }
    if (to) clearTimeout(to);
    const ct = (r.headers.get('content-type') || '');
    let body = null;
    if (/text\/event-stream/i.test(ct) || /^\s*data:/.test(txt)) body = sseToCompletion(txt); // 流式响应聚合为 completion
    else { try { body = JSON.parse(txt); } catch (e) { body = txt; } }
    if (!r.ok) {
      /* 多套错误信封：{error:{message,code}} / {error:"文案"} / {message|msg|detail|error_msg} / 纯文本；
       * 部分中转站只回状态文本（如 "HTTP 400"），此时如实标注无可读详情并附响应原文，
       * 避免「HTTP 400：HTTP 400」这种看不出原因的日志 */
      const errObj = body && body.error;
      const errText = errObj && typeof errObj === 'object' ? (errObj.message || errObj.code) : (errObj != null ? String(errObj) : '');
      const topText = (body && typeof body === 'object')
        ? (['message', 'msg', 'detail', 'error_msg', 'errmsg'].map(k => body[k]).find(v => typeof v === 'string' && v.trim()) || '')
        : '';
      const rawText = typeof body === 'string' ? body.trim().slice(0, 160) : '';
      const detail = String(errText || topText || rawText || '').trim();
      let msg = detail && !/^HTTP\s+\d{3}\b/i.test(detail)
        ? detail
        : '上游未返回可读错误详情（' + (txt && txt.trim() ? '响应原文：' + txt.trim().slice(0, 160) : '响应体为空') + '）';
      if (r.status === 401) {
        /* 走自有 Worker 中转时，401「口令错误」是访问口令（Access Token）没填/填错，与厂商 API Key 无关，分开提示避免误导 */
        msg = /口令/.test(msg)
          ? '访问口令错误或未填（401）：此地址走自有 Worker 中转，请在配置的「Access Token」栏填登录口令（与厂商 API Key 是两回事）：' + msg
          : 'API Key 无效或已过期（401）：' + msg;
      }
      if (r.status === 402) msg = '账户额度不足（402），请到厂商控制台充值后再试；本次未扣费、不会自动重试：' + msg;
      let tooManyImages = false;
      if (r.status === 400 && /参考图|图片数量|图片数|too many images|image count|maximum.*images/i.test(msg)) {
        tooManyImages = true;
        msg = '参考图数量超过上游限制（HTTP 400，本次未扣费）：已自动按角色定妆图优先逐级减少参考图重试；也可到「设置 → 服务配置 → 图片配置」为该厂商填写「参考图数量上限」直接裁剪（留空/0 为不限制）。上游原文：' + msg;
      }
      if (r.status === 429) msg = '请求过于频繁（429），请稍后重试';
      /* 网关级 5xx 且响应非 JSON（如 Cloudflare 纯文本 error code: 502）：多为中转站/上游网关瞬时故障，翻译为可读提示 */
      if ([502, 503, 504].includes(r.status) && typeof body === 'string') msg = '上游网关异常（HTTP ' + r.status + '）：中转站/上游服务暂时不可用，多为对方瞬时故障，请稍后重试或更换 AI 配置';
      if (r.status === 524) msg = '上游响应超时（HTTP 524）：AI 生成超过网关时限（约 100 秒）。请缩短文案 / 减少镜头数，或在「配置管理」换更快的模型后重试';
      /* silent 只抑制「参考图超限」这类预期内降级重试的 400 日志，其它错误照常留痕 */
      if (!(opts && opts.silent && tooManyImages)) Core.logError('API请求', 'HTTP ' + r.status + '：' + msg, url);
      const err = new Error(msg);
      err.httpStatus = r.status;
      if (tooManyImages) err.tooManyImages = true;
      if (errObj && typeof errObj === 'object') {
        if (errObj.code || errObj.type) err.code = String(errObj.code || errObj.type);
        err.errObj = errObj;
      }
      if (r.status === 402 || (errObj && typeof errObj === 'object' && Number(errObj.code) === 402)) err.noRetry = true;
      throw err;
    }
    if (body && body.error && (typeof body.error === 'string' || body.error.code || body.error.message)) {
      const eo = body.error;
      const msg = typeof eo === 'string' ? eo : ((eo.code ? eo.code + '：' : '') + (eo.message || '上游返回错误'));
      Core.logError('API请求', msg, url);
      const err = new Error(msg);
      if (typeof eo === 'object') {
        if (eo.code || eo.type) err.code = String(eo.code || eo.type);
        err.errObj = eo;
        if (Number(eo.code) === 402) err.noRetry = true;
      }
      throw err;
    }
    return body;
  },
  httpUrls(arr) { return (arr || []).filter(u => typeof u === 'string' && /^https?:\/\//.test(u)); },

  /* ---------- 图片生成（同步；按配置协议双适配） ----------
   * json-url（默认）：POST JSON {prompt, model, size:画幅比例, image:[外链]}；
   * openai（OpenAI 兼容）：无参考图走 generations JSON；带参考图自动改走 edits multipart 文件上传；
   * 两条请求体都按图片配置下发文档 size / quality 字段（尺寸留空时按项目画幅比例映射，画质留空不下发） */
  /* 画质档位：只认文档枚举 auto / low / medium / high，脏值一律视为不传，避免给上游送非法参数 */
  imgQuality(p) {
    const q = String((p && p.quality) || '').trim().toLowerCase();
    return ['auto', 'low', 'medium', 'high'].includes(q) ? q : '';
  },
  /* 输出尺寸：配置手动填了就用它（1024x1024 / 1536x1024 / 1024x1536 / auto / 1K / 2K / 4K 等以模型实际支持为准），
   * 留空才回退按项目画幅比例映射；仅 OpenAI 兼容协议调用，json-url 仍传比例字符串 */
  imgSize(p, size) {
    const s = String((p && p.size) || '').trim();
    return s || this.openaiImageSize(size);
  },
  /* 参考图裁剪（可选）：所有图片生成调用点统一入口，仅当图片配置显式填写 maxImages > 0 时截断；
   * 默认不限制、全量下发，由用户按上游实际能力决定 */
  capImgRefs(p, refs) {
    const urls = this.httpUrls(refs);
    const max = Core.imgRefMax(p);
    return max > 0 && urls.length > max ? urls.slice(0, max) : urls;
  },
  /* 会话内探测缓存：仅当上游明确报「参考图数量超过限制」并自动降级成功时记下该厂商+模型可成功的最大张数，
   * 避免同一接口反复撞 400。只存内存、不落盘、不改变用户配置，刷新页面即失效 */
  imgRefProbe: {},
  imgRefProbeKey(p) { return String(p.baseUrl || '') + '|' + String(p.model || ''); },
  /* 按「角色定妆图 > 阶段图 > 产品图 > 分镜图」排序后取前 n 张，再按原序返回，保证降级时角色图优先且编号稳定 */
  keepImgRefs(plan, n) {
    const order = { character: 0, stage: 1, product: 2, storyboard: 3 };
    return plan.map((it, idx) => ({ it, idx }))
      .sort((a, b) => (order[a.it && a.it.kind] ?? 9) - (order[b.it && b.it.kind] ?? 9) || a.idx - b.idx)
      .slice(0, Math.max(0, n))
      .sort((a, b) => a.idx - b.idx)
      .map(x => x.it);
  },
  /* opts: { plan: 与 refs 一一对应的参考图清单（含 kind/role）, rebuildPrompt(keptPlan), onFallback({from,to}) }
   * 默认全量下发；只有上游明确报「参考图数量超过限制」时才自动降级重试（角色定妆图优先），
   * 提示词通过 rebuildPrompt 随实际下发清单重建，保证「第 N 张＝角色」不错位。 */
  async genImage(prompt, refs, size, opts) {
    const p = Core.activeImgProfile();
    if (!p) throw new Error('请先在设置页添加并启用一个图片配置');
    const o = opts || {};
    const cap = Core.imgRefMax(p);
    const probe = this.imgRefProbe[this.imgRefProbeKey(p)] || 0;
    const limit = cap > 0 ? cap : probe;
    const plan = Array.isArray(o.plan) && o.plan.length === (refs || []).length
      ? o.plan
      : (refs || []).map(u => ({ url: u }));
    const kept = limit > 0 ? this.keepImgRefs(plan, limit) : plan;
    const urls = this.httpUrls(kept.map(x => x.url));
    const curPrompt = (limit > 0 && o.rebuildPrompt) ? o.rebuildPrompt(kept) : prompt;
    /* 连接层瞬断（Failed to fetch）/ 网关瞬时故障与 AI 对话链路同口径：全局最多补发一次，
     * 2 秒后重试，避免部署瞬间或网络抖动让整批并发卡片一起失败；不放大等待，也不重试 400/401/402/超时 */
    let netRetry = false;
    const callOnce = async (prompt2, urls2) => {
      for (;;) {
        try {
          return await this.genImageOnce(p, prompt2, urls2, size, true);
        } catch (e) {
          const transient = (e.httpStatus == null && /网络请求失败/.test(e.message)) || [429, 502, 503, 504, 524].includes(e.httpStatus);
          if (transient && !netRetry) {
            netRetry = true;
            Core.logNotice('图片生成', '网络连接中断或网关异常，2 秒后自动重试一次', e.message.slice(0, 200));
            await new Promise(r => setTimeout(r, 2000));
            continue;
          }
          throw e;
        }
      }
    };
    let firstErr;
    try {
      return await callOnce(curPrompt, urls);
    } catch (e) {
      if (!e.tooManyImages || !urls.length) throw e;
      firstErr = e;
      for (let n = urls.length - 1; n >= 0; n--) {
        const k2 = this.keepImgRefs(plan, n);
        const u2 = this.httpUrls(k2.map(x => x.url));
        const p2 = o.rebuildPrompt ? o.rebuildPrompt(k2) : prompt;
        try {
          const url = await callOnce(p2, u2);
          if (cap === 0) this.imgRefProbe[this.imgRefProbeKey(p)] = n;
          if (o.onFallback) o.onFallback({ from: urls.length, to: n, truncated: n < plan.length });
          return url;
        } catch (e2) {
          /* 非「参考图超限」错误立即停止，不做无意义重试 */
          if (!e2.tooManyImages) throw e2;
        }
      }
      throw firstErr;
    }
  },
  async genImageOnce(p, prompt, urls, size, silent) {
    if (this.imgProtocol(p) === 'openai') return this.genImageOpenAIRaw(p, prompt, urls, size, silent);
    const b = await this.http(p.baseUrl, {
      method: 'POST', headers: this.imgHeaders(),
      body: JSON.stringify({ prompt, model: p.model, size: size || '9:16', image: urls }),
      silent: !!silent
    });
    const d = (b.data && b.data[0]) || {};
    const url = d.url || (/^https?:\/\//.test(d.b64_json || '') ? d.b64_json : '');
    if (!url) throw new Error('图片接口未返回 URL');
    return url;
  },
  /* OpenAI 兼容画幅映射：调用方传比例（9:16 等），网关要像素档位；已是 宽x高 原样透传 */
  openaiImageSize(size) {
    const s = String(size || '');
    if (/^\d+x\d+$/.test(s)) return s;
    return ({ '1:1': '1024x1024', '16:9': '1536x1024', '9:16': '1024x1536', '4:3': '1536x1024', '3:4': '1024x1536', '21:9': '1536x1024' })[s] || '1024x1024';
  },
  async genImageOpenAI(p, prompt, refs, size) {
    return this.genImageOpenAIRaw(p, prompt, this.capImgRefs(p, refs), size, false);
  },
  async genImageOpenAIRaw(p, prompt, urls, size, silent) {
    const px = this.imgSize(p, size);
    const quality = this.imgQuality(p);
    const auth = { 'Authorization': 'Bearer ' + (p.apiKey || '') };
    let b;
    if (!urls.length) {
      const payload = Object.assign({ model: p.model, prompt, size: px, n: 1 }, quality ? { quality } : {});
      b = await this.http(p.baseUrl, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, auth), body: JSON.stringify(payload), timeout: 300000, silent: !!silent });
    } else {
      /* 编辑接口只收 multipart 文件，不收图片外链：请求地址按 generations → edits 推导；
       * 参考图先经同源 Worker 代理取回 blob（规避 R2/图床跨域），失败再尝试浏览器直连 */
      const editUrl = String(p.baseUrl || '').replace(/\/generations\/?$/, '/edits');
      if (editUrl === String(p.baseUrl || '')) throw new Error('OpenAI 兼容协议带参考图时，请求地址须以 …/v1/images/generations 结尾（自动改走 …/v1/images/edits 上传参考图）');
      const fd = new FormData();
      fd.append('model', p.model); fd.append('prompt', prompt); fd.append('size', px); fd.append('n', '1');
      if (quality) fd.append('quality', quality);
      for (let i = 0; i < urls.length; i++) {
        let blob = await Core.downloadMediaBlob(urls[i], true);
        if (!blob) { try { const r = await fetch(urls[i]); if (r.ok) blob = await r.blob(); } catch (e) { /* 直连被跨域拦截 */ } }
        if (!blob) throw new Error('参考图 ' + (i + 1) + ' 读取失败（链接过期或被跨域拦截），无法上传到该厂商的图片编辑接口');
        const ext = ({ 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' })[blob.type] || 'png';
        fd.append('image', blob, 'ref-' + (i + 1) + '.' + ext);
      }
      b = await this.http(editUrl, { method: 'POST', headers: auth, body: fd, timeout: 300000, silent: !!silent });
    }
    /* 异步兜底：部分网关图片编辑返回任务号而非图片，按任务号轮询取图（5 分钟预算） */
    if (!this.openaiImageData(b) && b && (b.task_id || b.id)) {
      const tid = b.task_id || b.id;
      const pollUrl = b.poll_url || b.query_url || (String(p.baseUrl).replace(/\/$/, '') + '/' + encodeURIComponent(tid));
      const t0 = Date.now();
      while (Date.now() - t0 < 300000) {
        await new Promise(r => setTimeout(r, 5000));
        const q = await this.http(pollUrl, { method: 'GET', headers: auth });
        const st = String((q && q.status) || '').toLowerCase();
        if (['failed', 'failure', 'error'].includes(st)) throw new Error('图片任务失败：' + JSON.stringify(q).slice(0, 160));
        if (this.openaiImageData(q)) { b = q; break; }
      }
    }
    return this.extractOpenAIImage(b);
  },
  openaiImageData(b) { const d = b && b.data && b.data[0]; return (d && (d.url || d.b64_json)) ? d : null; },
  async extractOpenAIImage(b) {
    const d = this.openaiImageData(b);
    if (!d) throw new Error('图片接口未返回图片（data[0].url / b64_json 均缺失）：' + JSON.stringify(b).slice(0, 160));
    if (d.url) return d.url;
    if (/^https?:\/\//.test(d.b64_json || '')) return d.b64_json;
    /* base64 图数据：本系统只存 URL，转存 R2 换永久链接 */
    const m = await Core.transferMedia('data:image/png;base64,' + d.b64_json, { kind: 'image' });
    if (!m.ok) throw new Error('该厂商返回 base64 图片，转存 R2 失败（' + (m.skipped ? '请先启用云端存储' : m.error) + '），无法得到可用图片 URL');
    return m.url;
  },

  /* ---------- 视频提交（异步） ---------- */
  /* 节拍感知去重：有 1–2 秒逐拍时，只删段首总览行（与逐拍重复的画面/景别/运镜），
   * 完整保留独立的「段台词：」行（台词唯一出处）；再对同段连续拍完全相同的光影去重；每拍时间轴、画面、景别、机位/运镜一律不动 */
  beatDedupe(text) {
    let s = String(text || '');
    const actions = [];
    if (!/·\s*\d+–\d+秒：/.test(s)) return { text: s, actions };
    const headerRe = /^(第\d+段（\d+–\d+秒，共 \d+ 个 1–2 秒画面节拍）：)[^\n]*$/gm;
    const next = s.replace(headerRe, (m, head) => { actions.push('段级总览去重'); return head; });
    if (next !== s) s = next;
    let prevLight = '', dropped = 0;
    s = s.split('\n').map(line => {
      if (/^第\d+段（/.test(line)) { prevLight = ''; return line; }
      if (!/^·\s*\d+–\d+秒：/.test(line)) return line;
      const lm = line.match(/；光影：([^；｜]+)/);
      if (!lm) return line;
      const val = lm[1].trim();
      if (val && val === prevLight) { dropped++; return line.replace(lm[0], ''); }
      prevLight = val;
      return line;
    }).join('\n');
    if (dropped) actions.push('连续拍同光影去重×' + dropped);
    return { text: s, actions };
  },
  /* 通用块紧凑化：只压固定模板话术与配乐/音效/环境音，不碰逐拍画面与台词 */
  compactPromptShell(text, level, anchor0, avoid0) {
    let s = String(text || '');
    const musicRe = /配乐（全片统一音色：[\s\S]*?纯声学配器术语/;
    if (musicRe.test(s)) {
      s = s.replace(musicRe, '配乐' + (anchor0 ? '（Global Sonic Anchor: ' + anchor0 + '）' : '') + '：' + avoid0 + '，purely instrumental, no vocals, no singing, no lyrics, no spoken word，版权安全：不出现真实人名/片名/厂牌');
    }
    s = s.split(SFX_BASE).join('动作音效：可见动作与物体交互时间点同步的真实音效，材质声可辨，音量低于人声');
    s = s.replace(/环境音：[^，。；]+，环境音真实持续、清晰可辨，音量低于人声/g, '环境音：贴合场景的真实底噪，持续可辨，低于人声');
    s = s.replace(/环境音（[^）]*）真实持续、清晰可辨/g, '环境音贴合场景真实底噪，持续可辨');
    s = s.replace(/环境音：[^；。]+（音量低于人声）/g, '环境音贴合场景（低于人声）');
    s = s.split('术语用中文名称（英文）+具体执行；运镜写明起幅、运动路径与速度、落幅，固定镜头写明主体与观察目的。').join('');
    s = s.split('情绪写成可见动作（眼神落点/呼吸起伏/停顿/姿态变化/物件交互），不用抽象心理描写。').join('情绪化为可见动作。');
    s = s.replace(/【画面质感】[^【\n]+/, level >= 2 ? '【画面质感】光源随空间固定，材质真实，底部字幕安全区，无文字水印。' : '【画面质感】光源随空间固定，材质真实，景深自然，底部字幕安全区，无文字水印。');
    if (level >= 1) {
      s = s.replace(/^【分镜序列】.*$/m, '【分镜序列】一镜到底连续推进，拍间/段间以运镜与焦点转移衔接，不硬切、不复位：');
      s = s.replace(/^【镜头设计】.*$/m, '【镜头设计】逐拍写明景别、机位与运镜起幅→路径→落幅，人物/产品/空间/光线连续一致，动作有起止，不复位。');
      s = s.replace(/^【起始与结束】.*$/m, '【起止】开场承接上镜末态，起始主体位置明确；结尾稳定构图并留下一镜衔接状态。');
      s = s.replace(/^【(人物与产品一致性|人物与科普画面一致性|产品与过程一致性)】.*$/m, '【一致性】角色、产品外观与分镜构图参考一致，不漂移。');
      /* 【声音设计】整行可压缩成配乐锚点，但角色声线绑定在独立的【声线绑定】行，这里不碰它。
       * 长度压缩若把逐人音色明细 / 说话人切换约束一起删掉，只剩 @音频N 样本，多角色镜头会串音、年龄对不上。 */
      s = s.replace(/^【声音设计】.*$/m, '【声音设计】' + (anchor0 ? 'Global Sonic Anchor: ' + anchor0 + '；' : '') + avoid0 + '；purely instrumental, no vocals, no singing, no lyrics, no spoken word；动作音效与画面同步，环境音低于人声。');
    }
    if (level >= 2) s = s.replace(/^段级补充：.*$/gm, '');
    return s;
  },
  /* 逐拍行紧凑化：保留每拍「时间轴 + 画面 + 景别 + 机位/运镜」，只缩写标签与装饰（兼容旧拍级台词标签） */
  compactBeatLines(text, dropLighting) {
    return String(text || '').split('\n').map(line => {
      if (!/^·\s*\d+–\d+秒：/.test(line)) return line;
      let l = line.replace(/｜景别：/g, '｜景:').replace(/｜机位\/运镜：/g, '｜运:')
        .replace(/；光影：/g, '；光:').replace(/｜「[^」]+」台词：/g, '｜词:')
        .replace(/｜旁白：/g, '｜词:').replace(/（关键帧）/g, '★');
      if (dropLighting) l = l.replace(/；光:[^；｜]+/g, '');
      return l;
    }).join('\n');
  },
  /* 均匀保拍兜底：极端长镜（如 120s/60 拍）无法全量塞进模型上限时，均匀保留首/尾与等间隔拍，
   * 显式写明省略拍数并提示拆分镜头，杜绝「静默丢掉后半段画面」 */
  sampleBeatsEvenly(text, max) {
    const lines = String(text || '').split('\n');
    const beatIdx = [];
    lines.forEach((l, i) => { if (/^·\s*\d+–\d+秒：/.test(l)) beatIdx.push(i); });
    const total = beatIdx.length;
    if (!total) return { text, keptBeats: 0, totalBeats: 0 };
    const beatSet = new Set(beatIdx);
    const avg = beatIdx.reduce((a, i) => a + lines[i].length, 0) / total;
    const shellLen = lines.reduce((a, l, i) => a + (beatSet.has(i) || /^段级补充：|^第\d+段（/.test(l) ? 0 : l.length + 1), 0);
    const notice = '【压缩提示】本镜共 ' + total + ' 个 1–2 秒节拍，超出模型 ' + max + ' 字上限，已均匀保留首/尾及等间隔拍，建议缩短单镜时长或增加镜头数完整保留每一拍。';
    const build = (keepN, compactShell) => {
      const chosen = new Set();
      if (keepN === 1) chosen.add(beatIdx[0]);
      else for (let k = 0; k < keepN; k++) chosen.add(beatIdx[Math.round(k * (total - 1) / (keepN - 1))]);
      let segKeep = false, lastSegHeader = '';
      const kept = [];
      lines.forEach((l, i) => {
        if (/^第\d+段（/.test(l)) { lastSegHeader = l; segKeep = false; return; }
        if (beatSet.has(i)) {
          if (chosen.has(i)) {
            if (!segKeep && lastSegHeader) { kept.push(lastSegHeader); segKeep = true; }
            kept.push(l);
          }
          return;
        }
        if (/^段级补充：/.test(l)) return;
        if (compactShell && /^【/.test(l)) {
          if (/^【画面质感】/.test(l)) kept.push('【画面质感】光源随空间固定，材质真实，底部字幕安全区，无文字水印。');
          else if (/^【镜头设计】/.test(l)) kept.push('【镜头设计】逐拍景别与机位运镜连续，不复位。');
          else if (/^【起止】|^【起始与结束】/.test(l)) kept.push('【起止】承接上镜末态，留下一镜衔接。');
          else if (/^【一致性】|^【人物与产品一致性】|^【人物与科普画面一致性】|^【产品与过程一致性】/.test(l)) kept.push('【一致性】人物/产品外观与分镜构图参考一致。');
          else kept.push(l);
          return;
        }
        kept.push(l);
      });
      let out = kept.join('\n');
      const nPos = out.indexOf('【分镜序列】');
      if (nPos >= 0) {
        const eol = out.indexOf('\n', nPos);
        out = eol >= 0 ? out.slice(0, eol + 1) + notice + '\n' + out.slice(eol + 1) : out + '\n' + notice;
      } else out = notice + '\n' + out;
      return { text: out, keptBeats: chosen.size, totalBeats: total };
    };
    const startN = Math.min(total, Math.max(1, Math.floor(Math.max(0, max - shellLen - notice.length - 20) / Math.max(20, avg))));
    for (let k = startN; k >= 1; k--) {
      const r = build(k, false);
      if (r.text.length <= max) return r;
    }
    for (let k = startN; k >= 1; k--) {
      const r = build(k, true);
      if (r.text.length <= max) return r;
    }
    /* 极端场景：固定块本身就接近上限，仅保留首拍 + 核心约束并裁到上限。
     * 头部硬截断会砍掉靠后的【声线绑定】/【参考音频】行，单独抽出重注入（与 guardPromptLength 非节拍兜底同一口径）；
     * @图片N/@音频N 说明行在最前，一般不会被截，但重排前也一并抽出锁到最前，保证编号与实际下发顺序不漂移。 */
    const last = build(1, true);
    if (last.text.length <= max) return last;
    const tailLines = last.text.split('\n');
    const refText = tailLines.filter(l => /^@(图片|音频)\d+/.test(l)).join('\n');
    const lockText = tailLines.filter(l => /^【(声线绑定|分段出镜|参考音频)】/.test(l)).join('\n');
    const negIdx = last.text.lastIndexOf('负面约束：');
    const neg = negIdx > 0 ? last.text.slice(negIdx) : '';
    let head = negIdx > 0 ? last.text.slice(0, negIdx) : last.text;
    const locks = new Set([refText, lockText].filter(Boolean).join('\n').split('\n'));
    head = head.split('\n').filter(l => !locks.has(l)).join('\n');
    const fixLen = (refText ? refText.length + 1 : 0) + (lockText ? lockText.length + 1 : 0) + (neg ? neg.length + 1 : 0);
    head = head.slice(0, Math.max(0, max - fixLen));
    const order = [refText, head, lockText, neg];
    let outText = order.filter(Boolean).join('\n');
    if (outText.length > max) {
      /* 同上：固定块本身就超上限时按关键度整块舍弃，不做字符级硬截（不留下半句负面约束） */
      const chosen = new Set();
      let used = 0;
      for (const blk of [neg, lockText, refText, head]) {
        if (!blk) continue;
        const cost = (chosen.size ? 1 : 0) + blk.length;
        if (used + cost <= max) { chosen.add(blk); used += cost; }
      }
      outText = order.filter(b => b && chosen.has(b)).join('\n');
    }
    return { text: outText, keptBeats: 1, totalBeats: total };
  },
  /* 提示词长度保护：超过安全上限时按「节拍感知」顺序精简，防止模型端截断尾部约束。
   * 顺序：段级总览/同光影去重 → 配乐/音效/环境音 → 固定话术 → 拍行标签紧凑 → 均匀保拍；
   * 每拍时间轴、画面、景别、机位/运镜与台词原文在前面各级绝不删改；@图片N/@音频N 与负面约束保留 */
  guardPromptLength(prompt, limit, quiet) {
    let text = String(prompt || '');
    const max = Math.max(500, Number(limit) || PROMPT_CHAR_LIMIT);
    const orig = text.length;
    const actions = [];
    this._lastGuard = { orig, final: orig, limit: max, totalBeats: 0, keptBeats: 0, lostBeats: 0, actions };
    const beatRe = /·\s*\d+–\d+秒：/g;
    const totalBeats = (text.match(beatRe) || []).length;
    if (orig <= max) {
      this._lastGuard = { orig, final: orig, limit: max, totalBeats, keptBeats: totalBeats, lostBeats: 0, actions };
      return text;
    }
    const anchor0 = (text.match(/Global Sonic Anchor: ([^，]+)/) || [])[1] || '';
    const avoid0 = /密集对白：/.test(text) ? '密集对白中频让位（禁300Hz–3kHz抢戏主奏），动态pp–p，低于人声18–22dB'
      : /间歇对白：/.test(text) ? '间歇对白中低动态p–mp，留白乐句避开对白起句'
      : '无对白饱满编曲，主旋律可推前景';
    const record = (msg, t) => { actions.push(msg); text = t; };
    const finish = msg => {
      const keptBeats = (text.match(beatRe) || []).length;
      this._lastGuard = { orig, final: text.length, limit: max, totalBeats, keptBeats, lostBeats: Math.max(0, totalBeats - keptBeats), actions };
      if (msg && !quiet) console.info('[prompt] 长度保护：' + orig + '→' + text.length + ' 字符（' + msg + '）');
      return text;
    };
    /* 第 0 级：节拍冗余去重（优先，因为段级总览与逐拍重复度最高） */
    if (totalBeats) {
      const d = this.beatDedupe(text);
      if (d.actions.length) record(d.actions.join('、'), d.text);
      if (text.length <= max) return finish('节拍冗余去重，逐拍全保留');
    }
    /* 第 1 级：配乐块压缩为核心锚点版 */
    const musicRe = /配乐（全片统一音色：[\s\S]*?纯声学配器术语/;
    if (musicRe.test(text)) record('精简配乐描述，保留音色锚点', text.replace(musicRe, '配乐' + (anchor0 ? '（Global Sonic Anchor: ' + anchor0 + '）' : '') + '：' + avoid0 + '，purely instrumental, no vocals, no singing, no lyrics, no spoken word，版权安全：不出现真实人名/片名/厂牌'));
    if (text.length <= max) return finish('精简配乐描述，保留音色锚点');
    /* 第 2–3 级：音效/环境音 + 通用导演话术与固定块紧凑化 */
    record('精简音效/环境音与通用话术', this.compactPromptShell(text, 1, anchor0, avoid0));
    if (text.length <= max) return finish('精简音效/环境音与通用话术，逐拍全保留');
    if (totalBeats) {
      /* 第 4 级：逐拍行标签紧凑，画面/景别/机位运镜一字不动 */
      record('逐拍标签紧凑', this.compactBeatLines(text, false));
      if (text.length <= max) return finish('逐拍标签紧凑，画面/景别/机位运镜全保留');
      /* 第 5 级：固定块进一步压缩 + 省略同光影/段级补充 */
      record('固定块极简 + 省略逐拍光影标签', this.compactBeatLines(this.compactPromptShell(text, 2, anchor0, avoid0), true));
      if (text.length <= max) return finish('固定块极简，逐拍画面/景别/机位运镜全保留');
      /* 第 6 级：仍超限 → 均匀保拍并明确提示，绝不静默截断后半段 */
      const s = this.sampleBeatsEvenly(text, max);
      record('均匀保拍（省略 ' + (s.totalBeats - s.keptBeats) + ' 拍）', s.text);
      if (!quiet) console.warn('[prompt] 长度保护均匀保拍：' + orig + '→' + text.length + ' 字符（省略 ' + (s.totalBeats - s.keptBeats) + ' 拍，建议拆分镜头）');
      return finish('');
    }
    /* 非节拍镜头兜底：按句边界截断正文，完整保留音色锚点、角色锁定行与尾部负面约束。
     * 【声线绑定】/【分段出镜】/【参考音频】行位置靠后，头部截断会砍掉，必须单独抽出并注入，
     * 否则压缩后多角色无逐人声线依据、无逐段出镜依据。 */
    const anchorLine = anchor0 ? '【配乐锚点】Global Sonic Anchor: ' + anchor0 + '；' + avoid0 + '；purely instrumental, no vocals, no singing, no lyrics, no spoken word。' : '';
    const lines = text.split('\n');
    const refText = lines.filter(l => /^@(图片|音频)\d+/.test(l)).join('\n');
    const lockText = lines.filter(l => /^【(声线绑定|分段出镜|参考音频)】/.test(l)).join('\n');
    const ni = text.lastIndexOf('负面约束：');
    const neg = ni > 0 ? text.slice(ni) : '';
    let head = ni > 0 ? text.slice(0, ni) : text;
    const locks = new Set([refText, lockText].filter(Boolean).join('\n').split('\n'));
    head = head.split('\n').filter(l => !locks.has(l)).join('\n');
    const fixedLen = (anchorLine ? anchorLine.length + 1 : 0) + (refText ? refText.length + 1 : 0) + (lockText ? lockText.length + 1 : 0);
    const budget = max - neg.length - 1 - fixedLen;
    if (budget > 100) {
      head = head.slice(0, budget);
      const cut = head.lastIndexOf('。');
      if (cut > 100) head = head.slice(0, cut + 1);
      const parts = [];
      if (refText) parts.push(refText);
      parts.push(head);
      if (lockText) parts.push(lockText);
      if (anchorLine && !head.includes(anchor0)) parts.push(anchorLine);
      if (neg) parts.push(neg);
      text = parts.join('\n');
    } else {
      /* 极限（上限被配到极小）：正文全舍，按关键度整块装载 负面约束 > 声线/分段绑定 > @图片N/@音频N 编号 > 配乐锚点。
       * 装不下就整块舍弃，绝不做字符级硬截——被截半句的「负面约束」比没有更会误导模型。
       * 输出仍按提示词原位置顺序排（编号说明在最前、约束在最后）。 */
      const chosen = new Set();
      let used = 0;
      for (const blk of [neg, lockText, refText, anchorLine]) {
        if (!blk) continue;
        const cost = (chosen.size ? 1 : 0) + blk.length;
        if (used + cost <= max) { chosen.add(blk); used += cost; }
      }
      text = [refText, lockText, anchorLine, neg].filter(b => b && chosen.has(b)).join('\n');
    }
    record('按句截断兜底', text);
    if (!quiet) console.warn('[prompt] 长度保护兜底：' + orig + '→' + text.length + ' 字符（精简后仍超限，已按句截断并保留负面约束），建议减少分镜段数或缩短台词');
    return finish('');
  },
  /* 供页面预警展示：原长度、提交长度、上限、执行的压缩手段与节拍保全情况 */
  promptFitInfo(prompt, limit) {
    const raw = String(prompt || '');
    const max = Math.max(500, Number(limit) || PROMPT_CHAR_LIMIT);
    const text = this.guardPromptLength(raw, max, true);
    const g = this._lastGuard || {};
    return { raw, text, limit: max, over: raw.length > max, actions: g.actions || [], totalBeats: g.totalBeats || 0, keptBeats: g.keptBeats || 0, lostBeats: g.lostBeats || 0 };
  },
  async submitVideo({ prompt, refs, audios, videos, duration, ratio, model }) {
    const mid = model || '';
    if (!mid) throw new Error('未选择生成模型：请在视频生成页选择默认模型，或在镜头卡片单独选择');
    const p = Core.videoProfileForModel(mid);
    if (!p) throw new Error('该模型未绑定可用厂商：请在设置→模型管理为其选择所属厂商（绑定的厂商配置已删除时需重新选择）');
    const meta = Core.videoModelMeta(mid);
    prompt = this.guardPromptLength(prompt, meta && meta.maxPromptChars);
    const urls = this.httpUrls(refs);
    const auds = this.httpUrls(audios);
    /* 参考视频只属分类参考数组协议（reference_videos），且必须模型声明支持（maxVideos>0）并按上限截断；
     * 素材来源为视频生成页手动填写的项目级公网 URL 清单，混装数组协议完全不使用 */
    const maxVid = (meta && Number(meta.maxVideos) > 0) ? Math.round(Number(meta.maxVideos)) : 0;
    const vids = maxVid ? this.httpUrls(videos).slice(0, maxVid) : [];
    // 时长按镜头规划原样下发，不按模型上限钳制：由用户自选支持该时长的模型（生成前页面已按所选模型校验提示）
    const dur = Math.max(1, Math.round(duration || 5));
    let body;
    if (this.videoProtocol(p) === 'ref-arrays') {
      /* 分类参考数组协议（ref-arrays）：图/视频/音频分数组下发，不混装；
       * 分辨率档位由模型目录声明（留空不下发，走上游默认）；该协议不认提示词里的 @图片N/@音频N 标记 */
      body = { model: mid, prompt, duration: dur, aspect_ratio: ratio || '16:9' };
      if (urls.length) body.reference_images = urls;
      if (vids.length) body.reference_videos = vids;
      if (auds.length) body.reference_audios = auds;
      if (meta && meta.resolution) body.resolution = meta.resolution;
    } else {
      /* 混装数组协议（mixed-array，默认）：images 数组混装图片/音频/视频 URL（上游按扩展名区分类型），音频追加在图片之后；
       * prompt 中 @图片N / @音频N 各按类型独立编号，与实际下发顺序严格一致（是否下发由页面按模型 maxAudios 决定） */
      body = { model: mid, prompt, images: urls.concat(auds), duration: dur, aspect_ratio: ratio || '16:9' };
    }
    let b;
    try {
      b = await this.http(p.baseUrl, { method: 'POST', headers: this.videoHeaders(mid), body: JSON.stringify(body) });
    } catch (e) {
      /* 提交请求已发出但结果未知：超时 / 5xx / 网络层失败都可能是「已建单、已扣费」，
       * 打 noRetry 让页面停止自动重提交（避免二次扣费）；400/401/404/429 属明确未提交，仍按原策略可重试 */
      const st = e && e.httpStatus;
      if (e && e.noRetry) throw e; // 402 额度不足：明确未扣费、未建单，只停重试，不提示核对任务
      if (st === 400 && e && !e.tooManyImages) {
        /* 上游 400 常只回状态文本，把本次提交参数一并留痕，便于判断是时长 / 画幅 / 参考素材 / 提示词还是通道问题 */
        const brief = '模型 ' + mid + '、时长 ' + dur + 's、画幅 ' + (ratio || '16:9') + '、参考图 ' + urls.length + ' 张、参考音频 ' + auds.length + ' 条、参考视频 ' + vids.length + ' 段、提示词 ' + prompt.length + ' 字';
        e.message += '（提交参数：' + brief + '；HTTP 400 属明确未建单、未扣费）';
        Core.logError('视频提交', 'HTTP 400 提交参数：' + brief, p.baseUrl);
      }
      if (st === 0 || st === undefined || (typeof st === 'number' && st >= 500)) {
        if (e) { e.noRetry = true; e.submitted = true; }
      }
      throw e;
    }
    const tid = b && (b.task_id || b.id);
    if (!tid) {
      const err = new Error('任务已提交成功，但厂商接口未返回任务 ID（task_id / id）：请勿重复提交（会二次扣费），可到厂商控制台确认该任务');
      err.noRetry = true; err.submitted = true;
      throw err;
    }
    return tid;
  },

  /* ---------- 任务查询 / 轮询 ---------- */
  async queryTask(taskId, model) {
    const p = Core.videoProfileForModel(model);
    if (!p) throw new Error('该模型未绑定可用厂商：请在设置→模型管理重新选择所属厂商');
    const base = String(p.baseUrl || '').replace(/\/$/, '');
    const b = await this.http(base + '/' + encodeURIComponent(taskId), { method: 'GET', headers: this.videoHeaders(model) });
    const t = this.normalizeTask(b);
    /* ref-arrays 协议：成功但响应无成片直链时，走带鉴权的 /content 下载端点（转存 R2 时自动附带厂商 Key） */
    if (t.status === 'success' && !t.url && this.videoProtocol(p) === 'ref-arrays') {
      t.url = base + '/' + encodeURIComponent(taskId) + '/content';
      t.authRequired = true;
    }
    return t;
  },
  normalizeTask(b) {
    const s = String((b && (b.status || b.state)) || '').toLowerCase();
    const code = String((b && (b.code || (b.error && typeof b.error === 'object' && b.error.code))) || '').toUpperCase();
    let status = 'running';
    if (['success', 'succeeded', 'completed', 'complete', 'finished', 'done'].includes(s)) status = 'success';
    else if (['failed', 'failure', 'fail', 'error', 'cancelled', 'canceled', 'timeout'].includes(s) || this.taskQueryFatal({ code })) status = 'failed';
    else if (['pending', 'queued', 'queueing', 'waiting'].includes(s)) status = 'pending';
    const url = this.findVideoUrl(b);
    if (url && status !== 'failed') status = 'success';
    const eo = b && b.error;
    const error = (typeof eo === 'string' ? eo : (eo && typeof eo === 'object' ? (eo.message || eo.code) : '')) || (b && b.message) || (status === 'failed' ? code : '');
    return { status, progress: Number((b && b.progress) || 0), url, error, raw: b };
  },
  /* 任务详情接口返回的「明确业务失败」判定：
   * 如 MODEL_PROVIDER_ERROR：当前模型负载较高，暂时无法完成请求 —— 原任务在服务端已失败，
   * 不能再当成「仍在生成中」无限轮询（点「恢复查询」时也必须立刻显示失败原因）；
   * 网络层失败 / 超时 / 429 / 网关 5xx 属瞬时查询故障，仍按 running 续等，避免误判。 */
  taskQueryFatal(e) {
    if (!e) return false;
    const code = String(e.code || '').toUpperCase();
    const msg = String(e.message || '');
    const st = e.httpStatus;
    if (/^(MODEL_PROVIDER_ERROR|PROVIDER_ERROR|MODEL_ERROR|TASK_FAILED|GENERATION_FAILED|VIDEO_GENERATION_FAILED|INVALID_TASK|TASK_NOT_FOUND|MODEL_NOT_FOUND|CONTENT_FILTERED|SAFETY_CHECK_FAILED)$/.test(code)) return true;
    if (/当前模型负载较高|暂时无法完成请求|该任务已失败|任务生成失败|视频生成失败|任务不存在|已取消|cancelled|generation failed|task failed/i.test(msg)) return true;
    if (st === 401 || st === 402 || st === 403) return true; // 鉴权 / 额度：续等也不会成功
    return false;
  },
  findVideoUrl(obj) {
    const seen = new Set(); let found = '';
    const walk = o => {
      if (found || !o || typeof o !== 'object' || seen.has(o)) return;
      seen.add(o);
      for (const [k, v] of Object.entries(o)) {
        if (typeof v === 'string') {
          if (/^https?:\/\/\S+\.(mp4|mov|webm|m3u8)(\?\S*)?$/i.test(v)) { found = v; return; }
          if (/^(video_url|videourl|video_remote_url|remote_url|download_url|url|result|output)$/i.test(k) && /^https?:\/\//.test(v) && !/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(v)) { found = v; return; }
        } else if (typeof v === 'object') { walk(v); if (found) return; }
      }
    };
    walk(obj); return found;
  },
  /* 轮询：5s 起步指数退避（5→10→20→30s 封顶），减少长任务的无效请求；
   * 超时返回 status='timeout'（区别于 failed）：任务可能仍在服务端生成，
   * 由调用方保留 taskId 供「恢复查询」续等原任务，避免重新提交重复扣费 */
  async pollTask(taskId, { onProgress, interval = 5000, maxInterval = 30000, timeout = 600000, model = '' } = {}) {
    const t0 = Date.now();
    let wait = interval;
    for (;;) {
      let t;
      try { t = await this.queryTask(taskId, model); }
      catch (e) {
        /* 上游明确判失败（如 MODEL_PROVIDER_ERROR / 负载过高）直接结束轮询，不再等超时；
         * 网络瞬断 / 429 / 5xx 才按 running 续等，并把查询异常带给页面展示 */
        if (this.taskQueryFatal(e)) return { status: 'failed', progress: 0, url: '', error: e.message, raw: { error: e.message, code: e.code || '' } };
        t = { status: 'running', progress: 0, url: '', error: '', queryError: e.message, raw: { error: e.message } };
      }
      if (onProgress) onProgress(t);
      if (t.status === 'success' || t.status === 'failed') return t;
      if (Date.now() - t0 > timeout) return { status: 'timeout', progress: t.progress || 0, url: '', error: t.queryError || '', raw: { error: t.queryError || '轮询超时，任务可能仍在服务端生成，可恢复查询原任务' } };
      await new Promise(r => setTimeout(r, wait));
      wait = Math.min(maxInterval, wait * 2);
    }
  },

  /* ---------- 配置连通性测试（不消耗生成额度） ---------- */
  async probe(url, apiKey, model) {
    const headers = { 'Authorization': 'Bearer ' + (apiKey || '') };
    let r;
    try { r = await fetch(url, { method: 'GET', headers }); }
    catch (e) { throw new Error('地址不可达或被跨域拦截：' + e.message); }
    if (r.status === 401 || r.status === 403) throw new Error('地址可达，但 API Key 被拒绝（HTTP ' + r.status + '）');
    if (r.status >= 500) throw new Error('上游服务异常（HTTP ' + r.status + '），请稍后重试或换地址');
    if (r.status !== 404) return { reachable: true, status: r.status };
    /* GET 404 常为 POST-only 路由的假阴性（多数网关对 GET 打 POST 接口直接回 404）：
     * 用带 model 但缺 prompt 等必填参数的 body POST 复核——上游只会回校验错误（400/422），不会触发生成扣费。
     * 必须带 model：new-api 类中转网关按 model 选通道，空模型会被误报 503「无可用通道」 */
    let p;
    try { p = await fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: JSON.stringify(model ? { model } : {}) }); }
    catch (e) { throw new Error('地址不可达或被跨域拦截：' + e.message); }
    if (p.status === 401 || p.status === 403) throw new Error('地址可达，但 API Key 被拒绝（HTTP ' + p.status + '）');
    if (p.status === 404) throw new Error('地址不存在（HTTP 404），请检查请求地址是否填错');
    if (p.status === 400 || p.status === 422 || p.status >= 500) {
      let txt = '';
      try { txt = await p.text(); } catch (e) { /* 读不到 body 时按状态码兜底 */ }
      if (/no available channel|model_not_found|无可用通道|无可用渠道|没有可用通道|当前分组/i.test(txt)) {
        throw new Error('地址与 Key 有效，但上游无「' + (model || '该模型') + '」可用通道（HTTP ' + p.status + '）：请核对模型 ID 是否与上游模型列表一致，或该 Key 分组是否开通此模型');
      }
      if (p.status >= 500) throw new Error('上游服务异常（HTTP ' + p.status + '），请稍后重试或换地址');
    }
    return { reachable: true, status: p.status, via: 'POST' };
  },
  async testImageProfile(p) {
    const url = (p.baseUrl || '').trim();
    if (!url) throw new Error('未填写请求地址');
    if (!p.model) throw new Error('未填写图片模型');
    // GET 探测 + 404 时带 model 的 POST 复核（缺 prompt 不扣费）：验证域名可达、Key 未被拒绝且模型有可用通道
    return this.probe(url, p.apiKey, p.model);
  },
  async testVideoProfile(p) {
    const url = (p.baseUrl || '').trim();
    if (!url) throw new Error('未填写请求地址');
    // 连通性测试优先借用绑定到该厂商的模型（new-api 类网关按 model 选通道，拿别家模型 ID 探测会误报「无可用通道」）；与生成时选哪个模型无关
    const models = Core.videoModels();
    const m = models.find(x => x.profileId === p.id) || models.find(x => !x.profileId) || models[0];
    return this.probe(url.replace(/\/$/, ''), p.apiKey, m ? m.id : '');
  },

  /* ---------- AI 脚本（OpenAI 兼容） ---------- */
  /* 全站 AI 生成统一输出预算：所有页面 / 所有任务共用同一 max_tokens 上限（按实际用量计费，预算大不增加短输出成本）；
   * 模型自身硬上限低于该值时上游报 400，会自动降档重试适配，无需手动改配置 */
  AI_MAX_TOKENS: 128000,
  async aiChat(messages, opts) {
    const profile = (opts && opts.profile) || Core.activeProfile(); // 页面可指定专用配置（如分镜模型），未指定走脚本生成生效配置
    if (!profile) throw new Error('请先在设置页添加并启用一个 AI 配置');
    if (!profile.model) throw new Error('当前配置未填写模型 ID');
    if (!profile.apiKey) throw new Error('当前配置未填写 API Key');
    const url = (profile.baseUrl || '').replace(/\/$/, '');
    if (!url) throw new Error('当前配置未填写请求地址');
    if (/\/responses$/.test(url)) throw new Error('请求地址是 Responses API 端点（/v1/responses），本工具使用 OpenAI 兼容 chat/completions 格式，请到设置页把请求地址改为 …/v1/chat/completions');
    const headers = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + profile.apiKey };
    if (profile.accessToken) headers['X-Access-Token'] = profile.accessToken;
    /* 流式：上游边生成边回字节，规避 Cloudflare 524 源站超时 */
    const isReasoning = /opus-5|o[134][-_]|deepseek-r1|qwq/i.test(profile.model || '');
    const payload = { model: profile.model, messages, stream: true };
    payload.max_tokens = this.AI_MAX_TOKENS; // 全站统一 128000：不再按任务估算小预算，从源头杜绝输出截断
    if (isReasoning) payload.reasoning_effort = 'low'; // 推理模型压低思考强度，防止 reasoning 吃光正文额度
    /* 走自己的 Worker/本地代理中转时，附带 upstream 指定上游（Worker 转发前会剥离）；直连公网 API 绝不发送该字段 */
    if (/\/api\/ai\/chat$/.test(url) && profile.upstream && profile.upstream.trim()) payload.upstream = profile.upstream.trim();
    let b, ch, c, reason = '';
    let maxCap = this.AI_MAX_TOKENS, clampTries = 0; // 模型硬上限自动降档后的有效上限，避免后续重试又把预算抬回去
    let netRetry = false; // 连接层瞬断补发标记：全局最多一次，不放大等待
    const onStatus = (opts && opts.onStatus) || null; // 页面实时进度回调（重试 / 提高预算等事件）
    const signal = (opts && opts.signal) || null; // 页面取消信号
    const baseMessages = messages; // 原始提示词：格式重试时在其后追加「纠正指令」，不改动调用方传入的数组
    /* 按钮状态文案只放短标签；完整原因（含模型实际吐出的正文片段）留在诊断日志 */
    const shortReason = r => /未找到/.test(r) ? '未输出JSON' : /无损修复后仍无法解析/.test(r) ? '无法解析' : /会改写|截断/.test(r) ? '需改写式修复' : '结构不符';
    /* 全站 JSON 提示词统一以「只输出 JSON 数组/对象」声明：自动识别本次调用要求的结构，
     * 在源头上做保真校验 + 失败重试，任何页面都拿不到「需要改写式修复」的正文（也可用 opts.jsonShape 显式指定） */
    const lastMsg = messages && messages[messages.length - 1];
    const reqText = String((lastMsg && lastMsg.content) || '');
    const jsonShape = (opts && opts.jsonShape) || (/只输出 JSON 数组/.test(reqText) ? 'array' : /只输出 JSON 对象/.test(reqText) ? 'object' : '');
    /* 自动重试：① 网关级 502/503/504/524 瞬时故障 2 秒后重试；
     * ② 上游不认 reasoning_effort 报 400 时去掉该字段重试；
     * ③ 空正文：若 reasoning/completion token 很大说明思考耗尽预算，自动提高 max_tokens 再试，不盲目原样重试；
     * ④ 声明 JSON 输出的调用：正文必须能无损解析，否则重发（保护文案完整性，绝不采用改写式修复） */
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (signal && signal.aborted) { const e = new Error('已取消请求'); e.cancelled = true; throw e; }
      const body = JSON.stringify(payload);
      try {
        /* AI 流式响应要等整段生成结束才返回 body，推理模型 / 大批量拆分可能超过 http 默认 120 秒；
         * 单独放宽到 5 分钟，避免把正常长生成误判为挂起（图片/视频接口仍用 120 秒兜底）。 */
        b = await this.http(url, { method: 'POST', headers, body, timeout: 300000, signal });
      } catch (e) {
        if (e.cancelled) throw e;
        /* 连接层瞬断（Failed to fetch）：http() 不会给它 httpStatus，上面 502/503/504/524 与 400 分支都命中不了，
         * 旧逻辑直接抛错 → 同一批并发段一起退化成本地骨架。这类失败是即时的（不是等满 300 秒超时），
         * 给一次 2 秒后重试就能救回部署瞬间 / 网络抖动；attempt-- 不占 3 次正常重试额度，
         * 且全局最多一次、只在 attempt<3 时补，链路真断了也不会被放大成多倍等待。 */
        if (e.httpStatus == null && /网络请求失败/.test(e.message) && !netRetry && attempt < 3) {
          netRetry = true;
          Core.logNotice('AI对话', '网络请求被中断，2 秒后自动重试一次，不占正常重试次数（model=' + profile.model + '）', e.message.slice(0, 200));
          if (onStatus) onStatus('网络连接中断，2 秒后重试');
          await new Promise(r => setTimeout(r, 2000));
          attempt--;
          continue;
        }
        if (attempt === 1 && [502, 503, 504, 524].includes(e.httpStatus)) {
          /* 524 = 生成超过网关约 100 秒时限：重试时压低思考强度（若未设置），缩短思考避免原样重发再次超时；
           * 上游不认该参数会报 400，由下方去参数分支兜底 */
          const lowered = e.httpStatus === 524 && !payload.reasoning_effort;
          if (lowered) payload.reasoning_effort = 'low';
          Core.logError('AI对话', '上游网关异常 HTTP ' + e.httpStatus + '，2 秒后自动重试一次' + (lowered ? '（已压低思考强度）' : '') + '（model=' + profile.model + '）', e.message);
          if (onStatus) onStatus('上游网关异常，2 秒后重试');
          await new Promise(r => setTimeout(r, 2000));
          continue;
        }
        if (e.httpStatus === 400 && Number(payload.max_tokens) > 4096 && clampTries < 6 && /max_tokens|max.{0,12}tokens?|tokens?.{0,20}(limit|exceed)|too (large|long)|maximum|输出.{0,8}(上限|长度|token)|超过.{0,8}(上限|最大)/i.test(e.message || '')) {
          /* 模型自身输出硬上限低于统一预算（如部分模型最高 8192）：优先解析报错中的允许值，否则减半探测，自动适配不用改配置 */
          clampTries++;
          const cur = Number(payload.max_tokens) || maxCap;
          const m = String(e.message || '').match(/(?:less than or equal to|at most|no more than|<=?|不超过|最大为?|上限为?)\s*(\d{3,6})/i);
          maxCap = Math.max(1024, Math.min(m ? Number(m[1]) : Math.floor(cur / 2), cur - 1));
          payload.max_tokens = maxCap;
          Core.logError('AI对话', '模型输出上限低于统一预算（' + cur + '），已自动降至 ' + maxCap + ' 重试（model=' + profile.model + '）', e.message);
          if (onStatus) onStatus('模型输出上限较低，降预算重试');
          attempt--; // 降档适配不占用正常重试次数
          continue;
        }
        if (e.httpStatus === 400 && payload.reasoning_effort) {
          /* 去参数兜底不限首次尝试：524 重试时新加的 reasoning_effort 若被上游拒绝，同样在此去掉再试 */
          delete payload.reasoning_effort;
          Core.logError('AI对话', '上游不支持 reasoning_effort，已去掉该参数重试（model=' + profile.model + '）', e.message);
          if (onStatus) onStatus('上游不支持思考强度参数，已去掉重试');
          continue;
        }
        throw e;
      }
      ch = b.choices && b.choices[0];
      c = ch && ch.message && ch.message.content;
      /* 兼容部分中转直接透传 Claude 原生块数组 content: [{type:'text',text:'…'}] */
      if (Array.isArray(c)) c = c.map(x => typeof x === 'string' ? x : (x && x.text) || '').join('');
      reason = (ch && ch.message && ch.message.reasoning_content) || '';
      if (c && String(c).trim()) {
        /* ④ JSON 结构保真校验：结构损坏或需要会改写/截断文案的修复，一律重发而不采用本次正文；
         * 重试过程记诊断日志（不弹横幅），用尽该档上限才升级为真异常并丢弃结果。
         * 分级上限：纯文字 / 无结构输出纠正后恢复率极低 → 最多 2 次快速兜底，避免占用并发位；
         * 已有结构但损坏 / 需改写式修复 → 保留 3 次，纠正后恢复率高，值得多给一次机会。 */
        if (jsonShape) {
          const verdict = this.checkJSONShape(String(c), jsonShape);
          if (!verdict.ok) {
            const limit = verdict.missing ? 2 : 3;
            if (attempt < limit) {
              /* 原样重发对「稳定不按格式输出」的模型无效（同一提示词同一模型，只是重复同样的失败）。
               * 逐次升级格式纠正指令：常规档明确首末字符 + 禁止说明文字，最后一档给出最强约束；
               * 只有一次纠正机会（limit=2）时直接上最强档。每次只保留一条最新的 user 纠正消息，
               * 不改原始提示词内容、不碰剧本 / 台词文案。 */
              const isObjShape = jsonShape === 'object';
              const label = isObjShape ? 'JSON 对象' : 'JSON 数组';
              const open = isObjShape ? '{' : '[', close = isObjShape ? '}' : ']';
              /* 用 attempt-limit 判定强弱：若前面被网关异常 / 空正文占过重试，最后一档仍必须给最强约束 */
              const tighten = attempt < limit - 1
                ? `【格式纠正】上一次回复不是${label}。请严格按原始提示词的字段与格式，只输出一个${label}：回复第一个字符必须是 ${open}，最后一个字符必须是 ${close}；禁止输出任何说明文字、思考过程、分析、前后缀或 Markdown 代码块。`
                : `【格式纠正·最后一次】仍不是可直接解析的${label}。现在直接以 ${open} 开头输出（回复第一个字符必须是 ${open}、最后一个字符必须是 ${close}），按原始提示词示例把每个字段按顺序写全，并以 ${close} 结尾；除这个${label}外不输出任何字符。`;
              payload.messages = baseMessages.concat([{ role: 'user', content: tighten }]);
              Core.logNotice('AI对话', 'AI 输出 JSON 结构异常' + (verdict.lossy ? '（修复会改写/截断文案，已拒绝采用）' : '') + (verdict.missing ? '（未输出结构，快速兜底档）' : '') + '，已加强格式约束后重试 ' + (attempt + 1) + '/' + limit + '（model=' + profile.model + '）', verdict.reason);
              if (onStatus) onStatus('格式异常·' + shortReason(verdict.reason) + '，带约束重试 ' + (attempt + 1) + '/' + limit);
              continue;
            }
            Core.logError('AI对话', 'AI 连续 ' + attempt + ' 次返回不可无损解析的 JSON，已丢弃本次结果以保护文案完整性（model=' + profile.model + '）', verdict.reason);
            throw new Error('AI 返回的 JSON 结构损坏且自动重试 ' + (attempt - 1) + ' 次未恢复；为避免改写或截断文案，本次结果已丢弃，请重试或更换模型');
          }
        }
        break;
      }
      const used = b && b.usage && b.usage.completion_tokens;
      const rtok = b && b.usage && b.usage.completion_tokens_details && b.usage.completion_tokens_details.reasoning_tokens;
      const reasoningOut = rtok != null ? rtok > 500 : (used > 500 || String(reason).length > 300);
      if (attempt < 3) {
        if (reasoningOut) {
          /* 统一预算默认已是上限 128000；若此前因模型硬上限自动降过档，则不超过该档。
           * 同预算重试仍可救回偶发空正文，并记录思考量便于诊断。 */
          const observed = Math.max(Number(used) || 0, Number(rtok) || 0);
          const headroom = Math.max(4096, Number(payload.max_tokens) || 4096);
          payload.max_tokens = Math.min(maxCap, Math.max(Number(payload.max_tokens) || 0, observed + headroom));
          /* 保留 reasoning_effort=low：去掉只会让思考更重，加剧耗尽 */
          Core.logError('AI对话', '推理思考耗尽输出（' + (rtok != null ? 'reasoning ' + rtok + ' token' : '输出 ' + used + ' token') + '），正文为空；已按输出上限 max_tokens=' + payload.max_tokens + ' 重试（model=' + profile.model + '）', String(reason).slice(-200));
          if (onStatus) onStatus('模型思考耗尽输出，提高预算重试 ' + (attempt + 1) + '/3');
        } else {
          Core.logError('AI对话', 'AI 返回空内容，自动重试一次（model=' + profile.model + '）', JSON.stringify(b).slice(0, 800));
          if (onStatus) onStatus('AI 返回空内容，自动重试 ' + (attempt + 1) + '/3');
        }
        continue;
      }
    }
    if (!c || !String(c).trim()) {
      const used = b && b.usage && b.usage.completion_tokens;
      const rtok = b && b.usage && b.usage.completion_tokens_details && b.usage.completion_tokens_details.reasoning_tokens;
      const exhausted = (rtok != null && rtok > 500) || (used != null && used > 500);
      const why = exhausted
        ? '推理思考占满输出额度导致正文为空，请减少本次输出（镜头数 / 每镜分镜段数）或在「配置管理」切换非推理模型'
        : '多为上游模型/通道异常，请重试或在「配置管理」更换模型';
      Core.logError('AI对话', 'AI 未返回正文（已自动重试' + (rtok != null ? '，reasoning ' + rtok + ' token' : '') + '）', JSON.stringify(b).slice(0, 700));
      throw new Error('AI 未返回内容（模型 ' + profile.model + (used != null ? '，输出 ' + used + ' token' : '') + (rtok != null ? '，其中推理 ' + rtok + ' token' : '') + '，已自动重试）：' + why);
    }
    this.lastFinishReason = ch.finish_reason || '';
    if (ch.finish_reason === 'length') Core.logError('AI对话', '输出达到 token 上限被截断（finish_reason=length），本次 max_tokens=' + (payload.max_tokens || '上游默认'), 'model=' + profile.model);
    return String(c).trim();
  },

  async testProfile(profile) {
    const url = (profile.baseUrl || '').replace(/\/$/, '');
    if (!url) throw new Error('未填写请求地址');
    if (/\/responses$/.test(url)) throw new Error('该地址是 Responses API 端点（/v1/responses），本工具使用 OpenAI 兼容 chat/completions 格式，请把请求地址改为 …/v1/chat/completions');
    const headers = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (profile.apiKey || '') };
    if (profile.accessToken) headers['X-Access-Token'] = profile.accessToken;
    const payload = { model: profile.model || 'test', messages: [{ role: 'user', content: 'hi' }], stream: false, max_tokens: 5 };
    if (/\/api\/ai\/chat$/.test(url) && profile.upstream && profile.upstream.trim()) payload.upstream = profile.upstream.trim();
    const body = JSON.stringify(payload);
    try {
      return await this.http(url, { method: 'POST', headers, body });
    } catch (e) {
      /* 自有 Worker 中转的 CORS 白名单已含 x-access-token，不是 Access Token 引发的跨域问题，别再误导用户去清空 */
      if (profile.accessToken && /网络请求失败/.test(e.message) && !/\/api\/ai\/chat$/.test(url)) throw new Error(e.message + '。注意：已填 Access Token 会附加 X-Access-Token 自定义请求头，公网 API 的跨域白名单通常不含它，导致预检被拦；公网直连请清空 Access Token 后重试');
      throw e;
    }
  },
  /* AI 输出 JSON 保真修复：只允许「可证明不改动任何文案字符」的变换——
   * 值内未转义英文双引号转义、裸控制字符转义、字符串外尾逗号删除（解析后字符串值逐字等价）。
   * 其余变换会改写正文或掩盖截断（值内嵌套键合并为中文冒号、补齐/丢弃括号、闭合未完成字符串），
   * 全部通过 diag.lossy 标记，由调用方拒绝采用；宁可重试 / 抢救 / 本地兜底，也不拿可疑文案冒充完整原文。
   * 用容器栈区分键/值字符串：键字符串后跟冒号属正常收尾；其余「非结构性」引号按正文引号转义。
   * diag 可选：{ lossy, reasons }；对合法 JSON 恒等返回。 */
  repairJSON(s, diag) {
    let out = '', inStr = false, isKey = false, last = '';
    const stack = []; // 容器栈：'{' 对象 / '[' 数组，用于判定当前字符串是键还是值
    const mark = r => { if (!diag) return; diag.lossy = true; if (diag.reasons.indexOf(r) < 0) diag.reasons.push(r); };
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (ch === '\\') { out += ch; if (i + 1 < s.length) { out += s[i + 1]; i++; } continue; }
        if (ch === '"') {
          let j = i + 1; while (j < s.length && /\s/.test(s[j])) j++;
          const next = s[j];
          if (next === undefined || ',}]'.includes(next)) { out += ch; inStr = false; last = '"'; continue; } // 真正的收尾引号
          if (next === ':' && isKey) { out += ch; inStr = false; last = '"'; continue; } // 键的正常收尾
          if (next === ':') {
            let k = j + 1; while (k < s.length && /\s/.test(s[k])) k++;
            if (s[k] === '"') { mark('值内嵌套键合并会改写正文'); out += '：'; i = k; continue; } // 有损：模型把正文写成嵌套键，合并会改写文案
            out += '\\"'; continue; // 值后孤立冒号：按正文引号转义
          }
          out += '\\"'; continue; // 正文内引号 → 转义
        }
        if (ch === '\n') { out += '\\n'; continue; }
        if (ch === '\r') { out += '\\r'; continue; }
        if (ch === '\t') { out += '\\t'; continue; }
        out += ch; continue;
      }
      if (ch === ',') { let j = i + 1; while (j < s.length && /\s/.test(s[j])) j++; if (s[j] === '}' || s[j] === ']') continue; out += ch; last = ','; continue; } // 去尾逗号
      if (ch === '{' || ch === '[') { stack.push(ch); out += ch; last = ch; continue; }
      if (ch === '}' || ch === ']') {
        /* 模型漏掉内层闭合（如 "reason":"…"] 少一个 }）：先按容器栈补齐未闭合的内层，再消费本层收尾；
         * 直接 pop 会把栈错乱、输出仍是非法 JSON，导致整段有效内容被判废 */
        const open = ch === '}' ? '{' : '[';
        if (!stack.includes(open)) { mark('丢弃多余闭合符'); continue; } // 有损：结构已错乱，丢弃后结果不可信
        if (stack[stack.length - 1] !== open) mark('补齐漏掉的内层闭合'); // 有损：可能改变字段归属
        while (stack[stack.length - 1] !== open) out += stack.pop() === '{' ? '}' : ']';
        stack.pop();
        out += ch; last = ch; continue;
      }
      if (ch === '"') { inStr = true; isKey = stack[stack.length - 1] === '{' && (last === '{' || last === ','); out += ch; continue; }
      out += ch;
      if (!/\s/.test(ch)) last = ch;
    }
    /* 输出被截断或模型忘收尾：标记有损（可能吞字符 / 掩盖尾部缺失），仍产出文本供诊断，但调用方必须拒绝采用 */
    if (inStr) { mark('闭合未完成字符串'); out += '"'; }
    if (stack.length) mark('末尾补齐未闭合容器');
    while (stack.length) out += stack.pop() === '{' ? '}' : ']';
    return out;
  },
  /* 截断兜底（保真口径）：只提取「完整闭合」的顶层 {} 对象，且只允许无损修复；
   * 未闭合的残缺尾部一律丢弃，不再猜测补括号 / 补引号救回——截断文案可能少字，绝不拼成看似完整的结果 */
  salvageJSONArray(s) {
    const out = [];
    let depth = 0, start = -1, inStr = false, esc = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') { if (depth === 0) start = i; depth++; }
      else if (ch === '}') {
        depth--;
        if (depth === 0 && start >= 0) {
          const blk = s.slice(start, i + 1);
          try { out.push(JSON.parse(blk)); }
          catch (e) {
            const diag = { lossy: false, reasons: [] };
            try { const o = JSON.parse(this.repairJSON(blk, diag)); if (!diag.lossy) out.push(o); } catch (e2) { /* 跳过需有损修复的坏块 */ }
          }
          start = -1;
        }
      }
    }
    return out;
  },
  /* JSON 修复诊断：原解析错误 + 首个修复差异点前后文，说明模型到底违反哪条约束；
   * 仅作 logNotice 的 extra（上限 300 字），不参与解析流程 */
  /* AI 调用源头的保真校验：判断正文能否在「不改写任何文案字符」的前提下解析成目标 JSON 结构。
   * 合法 JSON / 无损修复 → ok；需要改写式修复或结构损坏 → 不 ok，由 aiChat 自动重试而不是交给页面。 */
  checkJSONShape(text, shape) {
    const s = String(text), isObj = shape === 'object';
    const m = isObj ? s.match(/\{[\s\S]*\}/) : s.match(/\[[\s\S]*\]/);
    /* 只说「未找到」无法判断模型到底吐了什么（思考过程 / 道歉 / Markdown / 空壳）：
     * 附压平后的正文前 120 字到诊断日志，本机可查，不参与解析、不改文案 */
    /* missing=true：正文连结构起止符都不成对（纯文字 / 思考过程 / 截断），格式纠正后恢复率极低，
     * aiChat 据此把重试上限压到 2 次，避免同一个并发位被锁住 3 倍时长（有结构但损坏的仍给 3 次） */
    if (!m) return { ok: false, lossy: false, missing: true, reason: '未找到' + (isObj ? 'JSON 对象' : 'JSON 数组') + '；正文前 120 字：' + s.replace(/[\r\n\t]+/g, ' ').slice(0, 120) };
    const fits = v => isObj ? (!!v && typeof v === 'object' && !Array.isArray(v)) : Array.isArray(v);
    try { const v = JSON.parse(m[0]); if (fits(v)) return { ok: true, lossy: false, reason: '' }; } catch (e) { /* 再试无损修复 */ }
    const diag = { lossy: false, reasons: [] };
    const fixed = this.repairJSON(m[0], diag);
    if (diag.lossy) return { ok: false, lossy: true, reason: diag.reasons.join('、') + ' | ' + this.jsonFixHint(m[0], fixed, null).slice(0, 180) };
    try { const v = JSON.parse(fixed); if (fits(v)) return { ok: true, lossy: false, reason: '' }; }
    catch (e) { return { ok: false, lossy: false, reason: '无损修复后仍无法解析：' + e.message }; }
    return { ok: false, lossy: false, reason: '解析结果与目标结构不符' };
  },
  jsonFixHint(raw, fixed, err) {
    const R = String(raw), F = String(fixed);
    const em = String(err && err.message || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    const pm = /position\s+(\d+)/i.exec(em);
    let d = -1;
    const n = Math.min(R.length, F.length);
    for (let i = 0; i < n; i++) if (R[i] !== F[i]) { d = i; break; }
    if (d < 0) d = n;
    const at = pm ? Math.max(0, Math.min(Number(pm[1]), R.length)) : d;
    const flat = x => x.replace(/[\r\n\t]/g, ' ');
    return [
      em ? '原错误: ' + em : '',
      '位置 ' + d + ' 附近: …' + flat(R.slice(Math.max(0, at - 40), at + 40)) + '…',
      '修复为: …' + flat(F.slice(Math.max(0, d - 16), d + 32)) + '…'
    ].filter(Boolean).join(' | ').slice(0, 280);
  },
  extractJSON(text) {
    const s = String(text);
    const start = s.indexOf('[');
    if (start < 0) { Core.logError('JSON解析', 'AI 返回中未找到 JSON 数组', s.slice(0, 300)); throw new Error('AI 返回中未找到 JSON 数组，请重试或手动拆分'); }
    const m = s.match(/\[[\s\S]*\]/);
    if (m) {
      let rawErr;
      try { return JSON.parse(m[0]); } catch (e) { rawErr = e; /* 合法 JSON 直接返回，绝不经过任何改写 */ }
      const diag = { lossy: false, reasons: [] };
      const fixed = this.repairJSON(m[0], diag);
      if (diag.lossy) {
        /* 需要的修复会改写正文或掩盖截断：拒绝采用，宁可抢救完整对象 / 本地兜底，也不让脏文案进入产物 */
        Core.logError('JSON解析', 'AI 输出需会改写/截断文案的修复（' + diag.reasons.join('、') + '），已拒绝采用，改走完整对象抢救 / 本地兜底', this.jsonFixHint(m[0], fixed, rawErr));
      } else {
        try {
          const obj = JSON.parse(fixed);
          Core.logNotice('JSON解析', 'JSON 数组经无损修复后解析成功（仅转义引号/控制字符、去尾逗号，文案一字未改）', this.jsonFixHint(m[0], fixed, rawErr));
          return obj;
        } catch (e) { /* 无损修复仍失败：走截断抢救 */ }
      }
    }
    const salvaged = this.salvageJSONArray(s.slice(start));
    if (salvaged.length) {
      Core.logError('JSON解析', 'AI 输出疑似被截断，已自动抢救 ' + salvaged.length + ' 个完整对象（丢弃残缺尾部）', s.slice(-200));
      return salvaged;
    }
    const cut = this.lastFinishReason === 'length';
    Core.logError('JSON解析', cut ? 'JSON 数组解析失败且无完整对象可抢救（输出达到 token 上限）' : 'JSON 数组解析失败且无完整对象可抢救', s.slice(start, start + 300));
    throw new Error(cut ? 'AI 输出达到 token 上限被截断，请重试；若仍截断，请减少目标镜头数或每镜分镜段数' : 'AI 返回的 JSON 数组不完整，请重试');
  },
  extractObject(text) {
    const m = String(text).match(/\{[\s\S]*\}/);
    if (!m) { Core.logError('JSON解析', 'AI 返回中未找到 JSON 对象', String(text).slice(0, 300)); throw new Error('AI 返回中未找到 JSON 对象'); }
    let rawErr;
    try { return JSON.parse(m[0]); } catch (e) { rawErr = e; /* 合法 JSON 直接返回，绝不经过任何改写 */ }
    const diag = { lossy: false, reasons: [] };
    const fixed = this.repairJSON(m[0], diag);
    if (diag.lossy) {
      /* 剧本文案等长文本绝不接受改写式修复：丢弃本次结果，由页面提示重试 */
      Core.logError('JSON解析', 'AI 输出需会改写/截断文案的修复（' + diag.reasons.join('、') + '），已拒绝采用，本次结果丢弃以保护文案完整性', this.jsonFixHint(m[0], fixed, rawErr));
      throw new Error('AI 返回的 JSON 结构损坏，且修复可能改写或截断文案，已拒绝采用；请重试一次或更换模型');
    }
    try {
      const obj = JSON.parse(fixed);
      Core.logNotice('JSON解析', 'JSON 对象经无损修复后解析成功（仅转义引号/控制字符、去尾逗号，文案一字未改）', this.jsonFixHint(m[0], fixed, rawErr));
      return obj;
    } catch (e2) {
      const cut = this.lastFinishReason === 'length';
      Core.logError('JSON解析', cut ? 'JSON 对象解析失败（输出达到 token 上限被截断）：' + e2.message : 'JSON 对象解析失败：' + e2.message, m[0].slice(0, 300));
      throw new Error(cut ? 'AI 输出达到 token 上限被截断，JSON 不完整：请重试一次（输出预算已按剧本长度自动加大）；若仍截断请缩短剧本字数' : 'AI 返回的 JSON 对象不完整（' + e2.message + '），请重试');
    }
  },

  /* ---------- 提示词模板 ---------- */
  /* 视觉风格明细扩写：把风格名称扩成可注入生成提示词的画面规范（设置页「AI 生成明细」用） */
  styleExpandPrompt(name) {
    return `你是顶级 AI 视觉设计师。请为视觉风格「${name}」写一段用于 AI 图片/视频生成的全片风格正文。
按以下脉络写成一段连贯文字（不用小标题或列表）：整体观感与媒介（写实/二维/三维等，明确材质表现）→色彩与明暗（主辅色倾向、饱和度、肤色处理、亮暗部反差与高光过渡）→成像与材质（颗粒/锐度/柔化范围、皮肤与物件纹理）→摄影与表演倾向（观察距离、运动重量感、清晰范围）→一致性底线（全片稳定的色彩、肤色与材质，禁止元素）。
具体可视化，避免「高级、电影感、史诗」等空泛标签；80-160 字，一段话，中文，直接输出明细文本，不要标题、解释或引号。`;
  },
  /* 音色明细扩写：按名称/性别/年龄/定位生成结构化声音设计（设置页音色表单「AI 生成音色明细」用） */
  voiceExpandPrompt(b) {
    const scales = Core.voiceScales();
    const keys = Object.keys(scales);
    const designTpl = keys.map(k => '"' + k + '":0').join(',');
    const designReq = keys.map(k => '"' + k + '"（' + scales[k].label + '）取整数 0-' + (scales[k].options.length - 1) + '：' + scales[k].options.map((o, i) => i + '=' + o).join('、') + '；不适用给 null').join('；');
    const meta = [b.name && '音色名称「' + b.name + '」', b.gender && '性别：' + b.gender, b.age && '年龄：' + b.age, b.role && '一句话定位「' + b.role + '」'].filter(Boolean).join('，');
    return `你是顶级配音导演与声音设计师。请为音色（${meta || '未提供基础信息，请自行设计一个自然人声'}）设计一套完整声音方案，用于 AI 视频生成的配音提示词。
只输出 JSON 对象，格式 {"intro":"人物简介","features":{"line":"声线","rhythm":"节奏","emotion":"情绪","mark":"辨识点","avoid":"避免"},"design":{${designTpl}},"emotions":[{"name":"情绪名","desc":"该情绪下的声线变化"}],"keywords":["关键词"]}。
字段要求：intro 60-100 字，写这个声音「是谁」（身份、性格、说话气质）；features 各项 15-35 字、具体可听——line 写音高质地与距离感，rhythm 写语速呼吸与句尾处理，emotion 写常态与波动时的声音表现，mark 写 3 个左右最独特听感，avoid 写与该音色冲突的发声方式（如气泡音、朗诵腔）；不用「高级、有磁性」等空泛词。
design 各项：${designReq}。
emotions 给 4-6 行，情绪名优先从「愤怒、哭泣委屈、惊恐慌张、冷笑不屑、疲惫绝望、激昂热血」中选贴合该音色的，可按定位补充「平静、温柔」等日常情绪；desc 写具体声线变化（音高/语速/气息/力度），不超过 30 字。
keywords 5-8 个中文短语。${JSON_SAFE}`;
  },
  /* 角色明细扩写：按名称/性别/年龄/定位生成档案与造型字段，并从音色库匹配音色（设置页角色表单「AI 生成角色明细」用） */
  charExpandPrompt(b) {
    const meta = [b.name && '角色名称「' + b.name + '」', b.gender && '性别：' + b.gender, b.age && '年龄：' + b.age, b.role && '一句话定位「' + b.role + '」'].filter(Boolean).join('，');
    const voiceEntries = Core.voiceList().map(v => {
      const hint = [v.role, v.intro].map(s => String(s || '').trim()).filter(Boolean).join('，');
      const sum = hint.length > 40 ? hint.slice(0, 40) + '…' : hint;
      return v.name + (sum ? '（' + sum + '）' : '');
    });
    const voiceReq = voiceEntries.length
      ? 'voiceType 从音色库选一个最贴合该角色性别、年龄、身份、性格的，只填名称、不带括号简介。音色库：' + voiceEntries.join('；') + '。'
      : 'voiceType 留空（音色库为空）。';
    return `你是资深影视选角导演与角色概念设计师。请为角色（${meta || '未提供基础信息，请自行设计一个真实自然的人物'}）补全角色档案，用于 AI 视频的选角、三视图定妆图与配音。
只输出 JSON 对象，格式 {"intro":"人物简介","appearance":"外形描述","personality":"性格气质","details":"造型细节","voiceType":"音色名称","voice":"音色明细"}。
字段要求：intro 60-100 字，写这个角色「是谁」（身份、性格、说话气质与擅长），供选角参考；appearance 40-80 字、具体可见（发型发色、脸型、体态、服装款式与颜色），写得越具体定妆图越稳定，按真实普通人设计，避免夸张造型与奇装异服；personality 20-40 字，写性格与说话气质（语速、口头习惯、肢体习惯）；details 按固定格式「身份：…；身高体型：…cm …；发型：…；服装：…；配饰：…」，身高必须给具体厘米值，发型服装与外形描述一致不冲突。
${voiceReq}voice 为 40-80 字音色明细（年龄段/音质/语速/语气/呼吸感），与角色及所选音色定位一致。所有字段须与给定名称、性别、年龄、定位一致，不得冲突。${JSON_SAFE}`;
  },
  /* 核心卖点 / 核心知识点 AI 生成：按产品名称（科普模式按题材）扩写，输出可直接填入表单的纯文本
   * 卖点无真实产品资料输入，只能是品类通用共性草稿（禁臆造具体特征/口味/配件），需用户核实后才会被下游当作产品事实 */
  sellingPointsPrompt(b) {
    const audience = b.audience ? `目标用户：${b.audience}。` : '';
    if (b.videoMode === 'knowledge') {
      return `你是科普内容策划。围绕主题「${b.topic || b.productName || '待定主题'}」提炼 1-2 个适合短视频讲解的核心知识点（优先常见误区纠正、原理拆解、反常识冷知识）。${audience}要求：知识点必须真实可靠、不编造事实与数据，通俗有钩子，避免医疗功效宣称。输出格式：知识点用「 / 」分隔，总字数不超过 80 字。直接输出纯文本，不要标题、解释或引号。`;
    }
    return `你是资深电商卖点策划。为产品「${b.productName}」提炼多个核心卖点草稿。${audience}注意：你只有产品名称、没有该产品的任何真实资料，只能写该品类几乎必然成立的通用共性（外观/材质/功能/使用便利等大类属性），供用户核实修改；严禁臆造具体产品特征——产地、品种、规格参数、配件与包装形态、口味与加工形态、具体工艺、成分含量、认证与疗效数据一律不得写，除非产品名称本身已明示；卖点只写产品本身属性，食用/使用/搭配方式、适用人群与使用场景一律不写。避免广告法极限词与医疗功效宣称（尤其食品、保健类不得宣称治疗、预防疾病）。输出格式：卖点用「 / 」分隔，不附加人群、场景或用法语句，总字数不少于 100 字、不超过 200 字。直接输出纯文本，不要标题、解释或引号。`;
  },
  /* 模块一：爆款选题与故事创意生成（资深抖音内容策划总监 skill）
   * 选题数量由页面输入（默认 5，上限 20）；六维评分各 0-100；aiEase 为 AI 制作容易度（越容易分越高），综合分由前端取平均，保证口径一致
   * 防截断：字段限长 + 紧凑 JSON；excludeTitles 用于补齐批次去重 */
  topicPrompt(basics, count, excludeTitles) {
    const n = Math.min(20, Math.max(1, Math.round(Number(count) || 5)));
    const knowledge = basics.videoMode === 'knowledge';
    const processLine = basics.videoMode === 'process'
      ? '\n视频模式：过程展示（无人出镜，允许手部操作特写）——选题必须围绕该商品「原材料 → 制作过程 → 成品」的全流程展示：源头溯源、工艺揭秘、质检细节、成品对比等方向，突出真实感与工艺感，不设计人物剧情。'
      : knowledge
        ? '\n视频模式：科普流量（角色出镜讲解，不卖货）——选题必须围绕知识本身：常见误区纠正、反常识真相、原理可视化拆解、冷知识对比等方向，目标是完播、互动与涨粉；知识点必须真实可靠，不编造事实与数据，不设计带货剧情、不植入商品卖点。'
        : '';
    const audienceDef = knowledge ? '未提供，请按大众科普受众设计' : '未提供，请按大众带货受众设计';
    const positionDef = knowledge ? '未提供，请按垂直科普知识账号设计' : '未提供，请按垂直带货账号设计';
    const exclude = Array.isArray(excludeTitles) && excludeTitles.length
      ? '\n已有选题（禁止重复或近似）：' + excludeTitles.map(t => '「' + t + '」').join('、') + '。'
      : '';
    return `你现在是一名资深抖音内容策划总监和短视频编剧。请围绕我提供的内容方向，策划具有传播潜力的短视频选题。
我的内容方向：${basics.topic || '未提供，请合理发挥'}
目标用户：${basics.audience || audienceDef}
账号定位：${basics.positioning || positionDef}
视频时长：${basics.durationTarget || 30} 秒${processLine}
投放平台：${basics.platform || '视频号'}；视觉风格：${Core.stylePrompt(basics.style || '写实')}${basics.productName && !knowledge ? '；关联产品：' + basics.productName : ''}${exclude}
请提出 ${n} 个具有差异化的短视频选题。每个选题提供：吸引人的标题、最核心的看点、前 3 秒开场钩子、中间的主要冲突、结尾的情绪回报或反转、用户为什么愿意看完、用户为什么可能点赞评论或关注、优先制作推荐理由。
从六个维度打分（各 0-100，越高越好）：opening 开场吸引力、freshness 故事新鲜度、emotion 情绪感染力、visual 视觉表现力、aiEase AI制作容易度（越容易用 AI 制作分越高）、series 系列化开发潜力。
注意：不要只追求猎奇，要兼顾故事质量、制作成本和账号长期发展。
【字数限制】title 不超过 20 字；highlight / hook / conflict / ending / whyWatch / whyEngage / reason 各不超过 40 字，写精炼短句，不要展开论述。
只输出紧凑 JSON 数组（单行、无缩进），${n} 个元素，格式 [{"title":"标题","highlight":"核心看点","hook":"前3秒开场钩子","conflict":"中间主要冲突","ending":"结尾情绪回报或反转","whyWatch":"为什么愿意看完","whyEngage":"为什么可能点赞评论关注","reason":"推荐理由","scores":{"opening":0,"freshness":0,"emotion":0,"visual":0,"aiEase":0,"series":0}}]，不要 markdown 代码块，不要任何其他文字。`;
  },
  /* 选题生成编排：按批（每批≤8）生成，截断/去重后自动补齐，最多 4 轮；首批失败才抛错，后续批次失败保留已生成部分 */
  async topicIdeas(basics, count) {
    const n = Math.min(20, Math.max(1, Math.round(Number(count) || 5)));
    const out = []; const seen = new Set();
    let guard = 0;
    while (out.length < n && guard < 4) {
      guard++;
      const take = Math.min(8, n - out.length);
      let arr;
      try {
        const raw = await this.aiChat([{ role: 'user', content: this.topicPrompt(basics, take, [...seen]) }]);
        arr = this.extractJSON(raw);
      } catch (e) {
        if (out.length) { Core.logError('选题生成', '后续批次失败，保留已生成 ' + out.length + ' 个：' + e.message); break; }
        throw e;
      }
      if (!Array.isArray(arr)) break;
      for (const x of arr) {
        const title = String((x && x.title) || '').trim();
        if (!title || seen.has(title)) continue;
        seen.add(title); out.push(x);
        if (out.length >= n) break;
      }
    }
    return out.slice(0, n);
  },
  /* 文案字数目标（第 1 步项目基础「文案字数」，doc.basics.targetChars；旧数据 basics.minChars / script.minChars 自动兼容）：
   * 必填；未填/旧数据缺失时按「目标总时长 × 6 字/秒」兜底。这是全系统唯一文案字数口径，
   * 不再叠加「时长上限」「3-4 字/秒密度建议」等其他字数限制；不做拦截，目标超过时长容量也按用户目标生成 */
  scriptTargetChars(doc) {
    const b = doc.basics || {}, s = doc.script || {};
    const raw = b.targetChars !== undefined ? b.targetChars : (b.minChars !== undefined ? b.minChars : s.minChars);
    const n = Math.max(0, Math.round(Number(raw) || 0));
    return n > 0 ? n : Math.floor((Number(b.durationTarget) || 30) * 6);
  },
  /* 字数要求（全系统唯一口径：只取项目基础「文案字数」目标）：只算实际说出口的台词正文，不含（）舞台提示与说话人姓名；
   * 按目标 ±10% 浮动，不再叠加时长上限、语速密度建议等其他字数限制 */
  scriptCharsReq(doc, noun) {
    const n = this.scriptTargetChars(doc);
    const lo = Math.round(n * 0.9), hi = Math.round(n * 1.1);
    const over = n > (Number((doc.basics || {}).durationTarget) || 30) * 6;
    return `全文${noun}以 ${n} 字为目标（只统计实际说出口的台词正文：不含（）内舞台提示/动作描述、说话人姓名与标点），允许上下浮动 10%（${lo}-${hi} 字），靠情节与内容细节自然达成，禁止注水重复${over ? `。【字数优先于时长（硬性）】本目标高于「目标时长 × 6 字/秒」的常规容量，是用户明确指定的字数：必须写满 ${lo}-${hi} 字，严禁按 3-4 字/秒的自然语速自行缩减台词来迁就时长——宁可成片时长顺延、后续多拆几个镜头，也不要字数不足` : ''}`;
  },
  /* 时长表述：用户填的文案字数若超过「时长 × 6 字/秒」的常规口播容量，模型会自行按自然语速砍台词（实测 1000 字/120s 只出 367 字）；
   * 此时把时长降级为参考值，明确「字数优先、时长顺延」，避免两条要求打架时牺牲字数 */
  durLabel(doc) {
    const b = (doc && doc.basics) || {};
    const dur = Number(b.durationTarget) || 30;
    const n = this.scriptTargetChars(doc);
    return n > dur * 6
      ? dur + ' 秒（仅供参考：本片以目标文案 ' + n + ' 字优先，成片时长按实际台词量顺延，后续会拆成多个镜头）'
      : dur + ' 秒';
  },
  /* 随机姓名池：每次生成注入新鲜候选，避免 AI 反复复用同一批高频名；候选间姓氏互不重复、名互不重复，从源头杜绝同姓/同名混淆 */
  randomNamePool() {
    const S = ['陈','林','黄','张','李','王','吴','刘','杨','许','郑','谢','郭','洪','曾','邱','廖','周','叶','苏','庄','江','何','萧','罗','高','潘','朱','钟','彭','游','胡','沈','余','卢','梁','赵','颜','翁','魏','孙','戴','范','方','宋','邓','杜','傅','侯','曹','薛','丁','卓','马','董','唐','温','蓝','蒋','石','古','纪','姚','连','冯','欧','程','汤','田','康','姜','白','邹','黎','龚','严','韩','袁','金','童','陆','夏','柳','邵','钱','伍','倪','覃','霍','欧阳','司马','上官'];
    const M = ['建国','建军','志强','国华','德福','满堂','大川','根生','福来','有福','炳坤','兆丰','庆余','怀山','树声','克勤','承业','铁生','广财','守业','继祖','耀祖','长生','占魁','伟','磊','洋','勇','杰','涛','浩然','子轩','宇航','俊杰','文博','天宇'];
    const F = ['秀兰','桂芳','淑芬','玉梅','春梅','素芬','秀英','桂枝','兰香','玉珍','淑贤','慧敏','凤霞','桂英','秀珍','玉华','淑兰','春芳','红','敏','静','娟','艳','丽','娜','婷','婷婷','小雨','欣怡','梓涵','雨桐','思琪','雅静','晓燕'];
    /* 洗牌后顺序分配：16 个候选各占一个不同姓氏，名取自互不重复的池，保证全池无同姓、无同名 */
    const shuffle = a => { const r = a.slice(); for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };
    const surnames = shuffle(S);
    const males = shuffle(M).slice(0, 8).map((g, i) => surnames[i] + g);
    const females = shuffle(F).slice(0, 8).map((g, i) => surnames[i + 8] + g);
    return `男性候选：${males.join('、')}；女性候选：${females.join('、')}`;
  },
  /* 模块二：文案剧本生成（资深编剧兼导演 skill）
 * 口播正文进 script 字段供下游拆分/合规使用；其余设定进附录。所有说话人按文案人设命名（男性男性化/女性女性化）并全部进 characters（不用路人代号），下游按剧本说话人自动识别 */
  screenplayPrompt(doc) {
    if (Core.isProcess(doc)) return this.processScreenplayPrompt(doc);
    if (Core.isKnowledge(doc)) return this.knowledgeScreenplayPrompt(doc);
    const b = doc.basics;
    const idea = doc.idea;
    const formReq = `说话人数由你按剧情需要决定，每个说话人（含顾客/邻居等次要人物）都取一个真实自然的中文姓名，姓名必须贴合性别与年龄身份；禁止用「角色A/角色B」「路人A/B」这类代号。本次随机姓名候选（优先从中选用，也可自创同风格新名）：${this.randomNamePool()}。所有说话人全部列入 characters 数组并标注 role（主角/配角）：主角=驱动主冲突、承担核心卖点台词的人物（1-3 个），配角=功能性过场人物（台词简短不抢戏）；每句台词前标注「姓名：」，姓名与 characters 数组一致；多人对话自然口语化、有来有回，共同推进剧情与卖点，不要写成独白；相邻两行台词的说话人不得相同：同一人要连续表达时拆成短句，中间由其他角色插话、追问、附和或反应隔开。`;
    const ideaReq = idea
      ? `【已选定选题】「${idea.title}」。核心看点：${idea.highlight || '—'}；开场钩子：${idea.hook || '—'}；主要冲突：${idea.conflict || '—'}；结尾回报：${idea.ending || '—'}。剧本必须落实该选题的钩子、冲突与结尾设计。`
      : '';
    /* 文案字数优先：目标字数高于「时长 × 6 字/秒」容量时不再叠加信息量管控，避免与字数目标互相打架导致砍台词 */
    const shortReq = (b.durationTarget || 30) <= 30 && this.scriptTargetChars(doc) <= (b.durationTarget || 30) * 6
      ? `时长仅 ${b.durationTarget || 30} 秒，必须严格控制剧情信息量，避免塞入过多事件和人物。`
      : '';
    /* 产品事实注入：选题选中后卖点曾被挤出提示词，导致 AI 编造产品鉴别知识写反事实；
     * 事实与卖点为最高优先级，选题创意与事实冲突时改选题呈现、不改事实 */
    const factsReq = `【产品事实（最高优先级）】产品：${b.productName || doc.product.name || '待定'}；用户提供的事实与卖点：${b.sellingPoints || '未提供'}。产品的外观、质地、成分、工艺、用法与真假鉴别等一切事实性描述只能来自用户提供的事实与卖点，严禁编造产品知识或民间鉴别方法；未提供相关事实时，不得设计以产品真伪/优劣鉴别为核心冲突的剧情；严禁为制造冲突编造产品缺陷或外观异常（如臆断发霉、变质、瑕疵、掺假），质疑/对立的落点由你按本项目品类、目标人群与已选选题自行设计（价格与价值错位、渠道偏见、身份误会、审美或需求错配、急迫处境皆可），不得不分品类一律套用同一种套路，唯一硬边界是不得把质疑建立在编造的产品固有质量/真伪/优劣上，或改为围绕本项目真实卖点展开。选题创意与产品事实冲突时，以产品事实为准调整选题呈现（保留钩子与冲突结构，替换错误事实）。卖点中的食用/使用/搭配等场景建议只能作为使用场景呈现，严禁改写成产品的口味、品种、形态、工艺等固有属性。`;
    return `你现在是一名拥有丰富商业短片、电影短片和短剧经验的资深编剧兼导演。请根据以下信息创作一份完整的短视频剧本，保证剧本具有画面感，能够被导演直接理解，也能够被 AI 视频模型执行。
【基本信息】题材：${b.topic || b.productName || '带货短视频'}；故事主题：${idea ? idea.title : (b.sellingPoints || b.productName || '待定')};视频时长：${this.durLabel(doc)}；视频比例：${b.ratio}；视觉风格：${Core.stylePrompt(b.style)}；目标用户：${b.audience || '未提供'}；人物数量：由你按剧情决定，每个说话人都是命名角色（含次要人物，全部进 characters）；故事场景：未限定，请合理设计。
${ideaReq}
${factsReq}
【剧本创作要求】
一、开头设计（黄金3秒，硬性要求）：第一句台词就必须抛出强钩子——冲突对立（当众质疑/贬低/挑衅）、悬念、反常识、危险、误会或情绪刺激，立刻制造张力与停留理由；严禁用温情关怀、寒暄铺垫、缓慢介绍或纯动作描写开场，禁止长篇背景介绍；钩子必须由第一句台词本身承担，不得依赖动作描写。【开场说话人（硬性）】若钩子是当众质疑/贬低/挑衅型，说这句质疑的必须是买方/质疑方角色（通常为配角），严禁卖方或主角自我质疑、自我贬低自家产品，卖方只以回应、澄清、展示接住这句钩子。【冲突安全（优先于钩子强度）】质疑/对立的具体落点由你结合本项目品类、目标人群与已选选题自行设计，可用价格与价值错位、渠道偏见、身份误会、审美或需求错配、急迫处境等多种角度，严禁不分品类一律套用同一种套路；唯一硬边界是不得把质疑建立在编造的产品固有质量/真伪/优劣上，严禁把卖点未逐字提供的物理特征、外观表现当作真伪或优劣判据这类民间鉴别法与功效，卖点未逐字提供的随附配件、规格参数、工艺名称、成分宣称一律不得出现。
二、中间发展：必须有明确的故事目标；人物必须有行动；必须出现矛盾或阻碍；冲突必须逐步升级；每一段都要推动故事发展。
三、高潮设计：设计最重要的情绪爆发点，可使用反转、揭露真相、人物对抗或意外事件；高潮必须有前面的剧情铺垫。
四、结尾设计：给观众明确的情绪回报；可以留下悬念或设置下一集的故事引子；不允许毫无意义地强行断尾。
【剧本格式（严格遵守）】script 正文只由台词行组成——「姓名：台词」，每句一行；严禁出现（）舞台提示、场景/动作/表情描述行与任何旁白说明；画面与动作信息一律写进 scenes 与 actions 附录字段。字数只统计台词正文。【台词语言（硬性）】台词一律用中文口语，严禁夹杂英文单词或字母（如 pantry、mini、snack、OK），要说这个概念就换成中文（如「食品柜/抽屉/零食」）；仅品牌名、型号等专有名词可保留原文。
${CAST_CONSISTENCY_REQ}
${shortReq}
口播形式：${formReq}${this.scriptCharsReq(doc, '口播')}；避免广告法极限词与医疗功效宣称。
【说话人全部命名建档】剧本中每个开口说话的人（含顾客/邻居/围观者等次要人物）都必须取一个真实自然的中文姓名并全部列入 characters 数组，姓名必须贴合性别与年龄身份；禁止使用「路人A/B/C」「角色A/B」这类代号；每个角色标注 role（主角/配角），次要人物台词可简短、不抢主角戏份（role 为配角），并在 desc 里写明其性别、年龄段与外形要点。
只输出 JSON 对象，格式 {"title":"剧本名称","theme":"故事核心主题","logline":"故事一句话简介","characters":[{"name":"角色名","role":"主角或配角","desc":"人物设定"}],"scenes":["场景设定"],"script":"完整台词正文：只有「姓名：台词」行，不含任何（）舞台提示与动作描述","actions":["关键动作"],"sound":["音效和背景音乐建议"],"endingHook":"结尾悬念或互动设计"}，${JSON_SAFE}不要其他文字。`;
  },
  /* 爆款复刻（独立入口）：拆用户提供的爆款原文结构（钩子/冲突/节奏/反转/句式），换产品事实与人设后重写。
   * doc.script.hitRatio ∈ [0,100] 控制复刻强度（100 = 逐句复刻只换产品，0 = 近全原创，缺省 60）；
   * 任何比例下【产品锁定】与【产品事实】都保证片中产品与卖点只用本项目内容。
   * 输出 JSON 结构与 screenplayPrompt 一致，合规扫描/附录/分镜全部复用；原文存 doc.script.hitReference */
  replicatePrompt(doc) {
    const b = doc.basics;
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const formReq = process ? '纯旁白（无人出镜，允许手部操作，无说话人标注），characters 必须为空数组。'
      : `说话人数由你按剧情需要决定，每个说话人（含顾客/邻居等次要人物）都取一个真实自然的中文姓名，姓名必须贴合性别与年龄身份；禁止用「角色A/角色B」「路人A/B」这类代号，也严禁沿用爆款原文里的人名。本次随机姓名候选（优先从中选用，也可自创同风格新名）：${this.randomNamePool()}。所有说话人全部列入 characters 数组并标注 role（主角/配角）：主角=驱动主冲突、承担核心卖点台词的人物（1-3 个），配角=功能性过场人物（台词简短不抢戏）；每句台词前标注「姓名：」，姓名与 characters 数组一致；多人对话自然口语化、有来有回，不要写成独白；相邻两行台词的说话人不得相同：同一人要连续表达时拆成短句，中间由其他角色插话、追问、附和或反应隔开。`;
    const fmtReq = process
      ? '【剧本格式】script 为纯旁白正文，无说话人标注；严禁（）舞台提示与动作/画面描述行，画面信息写进 scenes 与 actions 附录字段。字数只统计旁白正文。旁白一律用中文口语，严禁夹杂英文单词或字母，仅品牌名、型号等专有名词可保留原文。'
      : '【剧本格式（严格遵守）】script 正文只由台词行组成——「姓名：台词」，每句一行；严禁出现（）舞台提示、场景/动作/表情描述行与任何旁白说明；画面与动作信息一律写进 scenes 与 actions 附录字段。字数只统计台词正文。【台词语言（硬性）】台词一律用中文口语，严禁夹杂英文单词或字母（如 pantry、mini、snack、OK），要说这个概念就换成中文（如「食品柜/抽屉/零食」）；仅品牌名、型号等专有名词可保留原文。';
    const factsReq = knowledge
      ? `【知识事实（最高优先级）】科普主题：${b.topic || b.productName || '待定'}；核心知识点：${b.sellingPoints || '未提供，围绕主题合理设计'}。知识点必须真实可靠，严禁把爆款原文里的事实、数据、结论带入新剧本，不编造事实与数据，不加入带货话术与商品植入。`
      : `【产品事实（最高优先级）】产品：${b.productName || doc.product.name || '待定'}；用户提供的事实与卖点：${b.sellingPoints || '未提供'}。产品的外观、质地、成分、工艺、用法与真假鉴别等一切事实性描述只能来自这里，严禁编造产品知识，严禁把爆款原文里的产品事实/成分/功效/鉴别知识带入新剧本；原文中的包装规格、随附配件、工艺名称、成分与功效宣称一律不得带入，除非本项目卖点逐字提供；原文冲突依赖特定产品事实时，用新产品真实卖点构造同构冲突。严禁为制造冲突编造产品缺陷或外观异常（如臆断发霉、变质、瑕疵、掺假），质疑/对立的落点由你按本项目品类、目标人群与选题自行设计（价格与价值错位、渠道偏见、身份误会、审美或需求错配、急迫处境皆可），不得不分品类一律套用同一种套路，唯一硬边界是不得把质疑建立在编造的产品固有质量/真伪/优劣上，或改为围绕本项目真实卖点展开。卖点中的食用/使用/搭配等场景建议只能作为使用场景呈现，严禁改写成产品的口味、品种、形态、工艺等固有属性。`;
    const nameReq = process ? '' : '\n【说话人全部命名建档】剧本中每个开口说话的人（含顾客/邻居/围观者等次要人物）都必须取一个真实自然的中文姓名并全部列入 characters 数组，姓名必须贴合性别与年龄身份；禁止使用「路人A/B/C」「角色A/B」这类代号；每个角色标注 role（主角/配角），次要人物台词可简短、不抢主角戏份（role 为配角），并在 desc 里写明其性别、年龄段与外形要点。';
    /* 原创复刻比例：100 = 100% 复刻（逐句贴近原文，只换产品/事实/人设），0 = 近全原创；缺省 60 保持原有强度。
     * 只影响「结构 / 句式 / 文字」的贴近程度，【产品锁定】与【产品事实】红线在任何比例下都不放宽 */
    const rv = Number((doc.script || {}).hitRatio);
    const ratio = Number.isFinite(rv) ? Core.clamp(Math.round(rv), 0, 100) : 60; // 与 Core.saveScriptHitRef 的解析口径一致
    const ratioReq = ratio >= 90
      ? `【复刻强度 ${ratio}%（近乎 100% 复刻）】新剧本与原文逐句 1:1 对应：句数、语序、句式（反问 / 排比 / 感叹 / 口头禅 / 语气词）、每句长短与停顿节奏、说话人轮次全部对齐；只把产品名、产品事实、功效宣称、人名、场景与专有名词换成本项目内容，其余连接词、口语助词与句式骨架尽量原样保留。连续相同字数放宽到 ≤20 字（产品名等专有名词除外），但严禁整句照搬原文的产品描述、功效与鉴别知识；本项目产品事实仍以【产品事实】为唯一来源。`
      : ratio >= 60
        ? `【复刻强度 ${ratio}%（结构同构 + 台词重写）】钩子类型与强度、冲突机制、反转位置、情绪曲线、句式风格与结尾设计逐项同构，节奏节拍对齐目标时长；产品、事实、人设、场景与全部台词换成下方新项目内容，文字必须全新；任何一句与原文连续相同不得超过 10 个字（产品名等专有名词除外）。`
        : ratio >= 30
          ? `【复刻强度 ${ratio}%（借钩子 + 换冲突）】保留原文前 3 秒钩子机制与整体情绪曲线、节奏密度；冲突机制、反转位置、句式风格与结尾设计可重新设计，鼓励用本项目真实卖点构造新的冲突落点；台词全原创，任何一句与原文连续相同不得超过 8 个字。`
          : `【复刻强度 ${ratio}%（近全原创）】只借鉴原文的前 3 秒钩子机制与信息密度，其余叙事结构、冲突、反转、句式与人物关系全部按本项目重新创作；台词全原创，任何一句与原文连续相同不得超过 6 个字。`;
    const productLock = knowledge
      ? `【主题锁定（任何复刻比例均不得突破）】科普主题只能是「${b.topic || b.productName || '待定'}」，知识点以【知识事实】为准；即使复刻强度为 100% 也不得带入爆款原文里的事实、数据、结论或商品信息。`
      : `【产品锁定（任何复刻比例均不得突破）】片中带货的产品只能是「${b.productName || doc.product.name || '待定'}」，一切产品事实、卖点、功效与鉴别描述只来自【产品事实】；严禁把爆款原文里的产品名、品牌、规格、成分、功效、包装或鉴别知识带进新剧本，即使复刻强度为 100% 也必须逐处替换成本项目内容。`;
    return `你现在是一名资深短视频编剧兼爆款拆解专家。用户提供了一条已验证的爆款文案，请「复刻其爆款结构」为${knowledge ? '科普' : '带货'}新项目创作一条全新剧本：复刻骨架、更换血肉，是重写不是抄写。
【复刻方法（先拆后写）】
一、拆原文骨架：前 3 秒钩子类型与情绪强度（冲突对立/悬念/反常识/危险/误会/情绪刺激，张力来自哪句台词、哪种对立关系）、冲突/悬念机制、节奏与节拍密度、反转/高潮位置、情绪曲线、句式风格（反问/排比/口头禅/语气）、结尾互动设计。
二、保骨架：新剧本逐项对应上述结构——钩子类型与强度、冲突机制、反转位置、情绪曲线、句式风格与结尾设计必须与原文同构，节奏节拍对齐目标时长。
三、换血肉：产品、事实、人设、场景与专有名词一律换成下方新项目内容；人物关系可同构但身份背景重新设计。台词贴近程度以【复刻强度】段为准（高比例时只做替换、句式骨架尽量保留，低比例时全新创作）。
【开场黄金3秒（硬性要求，不得软化）】新剧本第一句台词必须复刻原文开场的钩子机制与同等冲击力：原文若以当众质疑/贬低/挑衅制造对立开场（如「别碰，脏死了，这也敢拿出来卖？」），新剧本也必须由一个命名角色用一句等量齐观的质疑/对立台词开场，立刻建立冲突与停留理由；原文若是悬念/反常识/危险/误会开场，同样用同机制、同等强度开场。严禁把冲突/质疑/对立开场改成温情关怀、寒暄铺垫、缓慢介绍或纯动作描写；严禁只抄「别碰」等字面词却抽掉对立感；开场冲击力不得低于原文，钩子必须由第一句台词本身承担；该质疑/贬低型开场台词必须由质疑方角色（买方/旁观者）说出，严禁由卖方或主角自我否定自家产品。
${fmtReq}
${process ? '' : CAST_CONSISTENCY_REQ}
${ratioReq}
【冲突改造红线（优先于「保骨架」与「黄金3秒」）】原文若以产品真伪/优劣/质量质疑为冲突或开场核心（如「脏死了/掺假/一看就有问题/这也敢用」），而本项目卖点未提供相关鉴别事实，必须保留「质疑→验证→反转」的结构与同等冲击力，但把质疑对象从「产品本身」整体迁移到与本项目品类、人群、选题相称的外部张力上（如价格与价值错位、渠道或身份偏见、误会与错配、急迫处境等），由你自行挑选最贴合本品类且冲击力不弱于原文的落点，严禁不分品类一律套用同一种套路；唯一硬边界是严禁把质疑落在编造的产品质量/真伪/鉴别上，严禁编造「某外观特征＝真货/好产品」「某特征可延长保质期」这类民间鉴别法与功效。原文的（）舞台提示/动作/场景描述行一律不得带入，新剧本正文只允许「姓名：台词」行，行内不得出现（）括号；原文的随附配件、规格参数、工艺名称、成分宣称除非本项目卖点逐字提供否则一律不得出现。
${factsReq}
${productLock}
【基本信息】时长 ${this.durLabel(doc)}；画幅 ${b.ratio}；视觉风格 ${Core.stylePrompt(b.style)}；目标用户 ${b.audience || '未提供'}；人物数量 ${process ? '0（纯旁白）' : '由你按剧情决定，每个说话人都是命名角色（含次要人物，全部进 characters）'}。
口播形式：${formReq}${this.scriptCharsReq(doc, process ? '旁白' : '口播')}；避免广告法极限词与医疗功效宣称。${nameReq}
只输出 JSON 对象，格式 {"title":"剧本名称","theme":"故事核心主题","logline":"故事一句话简介","characters":[${process ? '' : '{"name":"角色名","role":"主角或配角","desc":"人物设定"}'}],"scenes":["场景设定"],"script":"${process ? '完整旁白正文，不含（）舞台提示与动作描述' : '完整台词正文：只有「姓名：台词」行，不含任何（）舞台提示与动作描述'}","actions":["关键动作"],"sound":["音效和背景音乐建议"],"endingHook":"结尾悬念或互动设计"}，${JSON_SAFE}不要其他文字。
【爆款原文（只拆结构，禁止照抄）】：\n${String(doc.script.hitReference || '').trim().slice(0, 3000)}`;
  },
  /* 商品过程模式剧本（源头工厂 / 工艺揭秘 skill）：无人出镜、纯旁白，原材料→制作过程→成品全流程叙事
   * 输出 JSON 结构与角色模式一致（characters 恒为空数组），下游拆分 / 合规 / 附录复用 */
  processScreenplayPrompt(doc) {
    const b = doc.basics;
    const idea = doc.idea;
    const ideaReq = idea
      ? `【已选定选题】「${idea.title}」。核心看点：${idea.highlight || '—'}；开场钩子：${idea.hook || '—'}；主要冲突：${idea.conflict || '—'}；结尾回报：${idea.ending || '—'}。剧本必须落实该选题的钩子与结尾设计。`
      : '';
    /* 文案字数优先：目标字数高于「时长 × 6 字/秒」容量时不再叠加信息量管控，避免与字数目标互相打架导致砍台词 */
    const shortReq = (b.durationTarget || 30) <= 30 && this.scriptTargetChars(doc) <= (b.durationTarget || 30) * 6
      ? `时长仅 ${b.durationTarget || 30} 秒，制作过程最多选 1-2 个关键工艺步骤，避免塞入过多环节。`
      : '';
    return `你现在是一名资深电商短视频编剧兼导演，擅长「源头工厂 / 工艺揭秘」式过程展示带货视频。请为产品「${b.productName || doc.product.name || '待定产品'}」创作一条展示从原材料到成品完整制作过程的旁白剧本：全程无人出镜（允许手部操作特写），所有台词均为旁白。
【基本信息】产品：${b.productName || doc.product.name || '待定'}；核心卖点：${b.sellingPoints || '未提供，请合理发挥'}；视频时长：${this.durLabel(doc)}；视频比例：${b.ratio}；视觉风格：${Core.stylePrompt(b.style)}；目标用户：${b.audience || '大众带货受众'}；投放平台：${b.platform}。
${ideaReq}
【叙事结构（必须按此推进）】
一、前 3 秒钩子（硬性要求）：第一句旁白就用原材料反差 / 工艺悬念 / 反常识事实抓住注意力（如「你绝对想不到它是用什么做的」），立刻制造好奇与停留理由；严禁用温情铺垫、寒暄或缓慢介绍开场，禁止长篇背景介绍。
二、原材料：展示原料源头与挑选标准，画面具体可拍，突出真实感。
三、制作过程：1-2 个关键工艺步骤，动作具体可执行（手部操作 / 机器加工 / 手工细节），体现工艺价值。
四、质检 / 细节：检查、测试或细节打磨的特写，建立信任感。
五、成品展示：成品外观与产品参考图一致，呼应核心卖点。
六、结尾：情绪回报 + 行动引导（关注 / 评论 / 下单提示），可留系列悬念。
${shortReq}
旁白要求：口语化、自然、像懂行的朋友在介绍，不是念广告；一律中文口语，严禁夹杂英文单词或字母（品牌名、型号除外）；${this.scriptCharsReq(doc, '旁白')}；避免广告法极限词与医疗功效宣称。
只输出 JSON 对象，格式 {"title":"剧本名称","theme":"核心主题","logline":"一句话简介","characters":[],"scenes":["原材料场景","制作过程场景","成品展示场景"],"script":"完整旁白正文（无说话人标注，只含旁白台词，纯中文不得夹英文，严禁（）舞台提示与动作描述行，画面信息写进 scenes 与 actions）","actions":["关键工艺动作"],"sound":["音效和背景音乐建议"],"endingHook":"结尾悬念或互动设计"}，characters 必须为空数组，${JSON_SAFE}不要其他文字。`;
  },
  /* 科普流量模式剧本（知识博主 / 科普讲解 skill）：角色出镜讲科普做流量，不卖货
   * 输出 JSON 结构与角色模式一致（characters 有值），下游拆分 / 合规 / 附录复用 */
  knowledgeScreenplayPrompt(doc) {
    const b = doc.basics;
    const idea = doc.idea;
    const formReq = `说话人数由你按剧情需要决定，每个说话人（含次要人物）都取一个真实自然的中文姓名，姓名必须贴合性别与年龄身份；禁止用「角色A/角色B」「路人A/B」这类代号。本次随机姓名候选（优先从中选用，也可自创同风格新名）：${this.randomNamePool()}。所有说话人全部列入 characters 数组并标注 role（主角/配角）：主角=主讲人/驱动讲解的人物，配角=提问互动的功能性人物；每句台词前标注「姓名：」，姓名与 characters 数组一致；多人时一问一答自然口语化：一人提出误区或疑问、一人讲清原理，层层递进，相邻两行台词的说话人不得相同（连续讲解拆成短句由另一人插话/追问隔开），单人时像懂行的朋友面对面讲解。`;
    const ideaReq = idea
      ? `【已选定选题】「${idea.title}」。核心看点：${idea.highlight || '—'}；开场钩子：${idea.hook || '—'}；主要冲突：${idea.conflict || '—'}；结尾回报：${idea.ending || '—'}。剧本必须落实该选题的钩子与结尾设计。`
      : '';
    /* 文案字数优先：目标字数高于「时长 × 6 字/秒」容量时不再叠加信息量管控，避免与字数目标互相打架导致砍台词 */
    const shortReq = (b.durationTarget || 30) <= 30 && this.scriptTargetChars(doc) <= (b.durationTarget || 30) * 6
      ? `时长仅 ${b.durationTarget || 30} 秒，只讲透 1 个核心知识点，最多 2 个支撑细节，避免塞入过多概念。`
      : '';
    return `你现在是一名资深科普短视频编剧兼导演，擅长把专业知识讲得通俗、有趣、有画面感。请围绕主题「${b.topic || '待定科普主题'}」创作一条角色出镜的科普剧本，目标是完播、互动与涨粉，不卖货、不植入商品卖点。
【基本信息】科普主题：${b.topic || '待定'}；核心知识点：${b.sellingPoints || '未提供，请围绕主题合理设计'}；视频时长：${this.durLabel(doc)}；视频比例：${b.ratio}；视觉风格：${Core.stylePrompt(b.style)}；目标用户：${b.audience || '大众科普受众'}；人物数量：由你按剧情决定，每个说话人都是命名角色（含次要人物，全部进 characters）；投放平台：${b.platform}；故事场景：未限定，请设计便于讲解与演示的具体场景。
${ideaReq}
【叙事结构（必须按此推进）】
一、前 3 秒钩子（硬性要求）：第一句旁白就用常见误区 / 反常识事实 / 悬念提问抓住注意力（如「你一直以为的 XX 其实是错的」），立刻制造好奇与停留理由；严禁用温情铺垫、寒暄或缓慢介绍开场，禁止长篇背景介绍。
二、误区或疑问展开：呈现大众的错误认知或好奇点，制造「为什么会这样」的求知张力。
三、知识点递进讲解：由浅入深讲清原理，每个抽象概念配一个可见画面演示、类比或对比实验，讲解人必须有具体动作与演示对象，不能干站着念稿。
四、真相揭示 / 恍然大悟点：给出明确结论，呼应开场钩子，让观众获得「原来如此」的获得感。
五、结尾：一句话总结记忆点 + 互动引导（评论提问 / 关注看下期），可留系列悬念。
【剧本格式（严格遵守）】script 正文只由台词行组成——「姓名：台词」，每句一行；严禁出现（）舞台提示、场景/动作/表情描述行与任何旁白说明；画面与动作信息一律写进 scenes 与 actions 附录字段。字数只统计台词正文。【台词语言（硬性）】台词一律用中文口语，严禁夹杂英文单词或字母（如 pantry、mini、snack、OK），要说这个概念就换成中文（如「食品柜/抽屉/零食」）；仅品牌名、型号等专有名词可保留原文。
${CAST_CONSISTENCY_REQ}
${shortReq}
【准确性红线】知识点必须真实可靠，不编造事实、数据、实验结果与出处；不确定的内容不写；避免广告法极限词与医疗功效宣称。
口播形式：${formReq}${this.scriptCharsReq(doc, '口播')}。
【说话人全部命名建档】剧本中每个开口说话的人（含次要人物）都必须取一个真实自然的中文姓名并全部列入 characters 数组，姓名必须贴合性别与年龄身份；禁止使用「路人A/B/C」「角色A/B」这类代号；每个角色标注 role（主角/配角），次要人物台词可简短（role 为配角），并在 desc 里写明其性别、年龄段与外形要点。
只输出 JSON 对象，格式 {"title":"剧本名称","theme":"核心知识点主题","logline":"一句话简介","characters":[{"name":"角色名","role":"主角或配角","desc":"人物设定"}],"scenes":["场景设定"],"script":"完整台词正文：只有「姓名：台词」行，不含任何（）舞台提示与动作描述","actions":["关键演示动作"],"sound":["音效和背景音乐建议"],"endingHook":"结尾悬念或互动设计"}，${JSON_SAFE}不要其他文字。`;
  },
  /* 模块三：资深导演剧本优化（故事逻辑 / 人物 / 节奏 / 视觉表达 / 商业传播五维审查）
   * 优化稿保留原有核心设定；重大剧情修改单独列入 majorChanges 等待人工确认 */
  directorReviewPrompt(doc) {
    const b = doc.basics;
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const people = Core.scriptPeople(doc);
    const formReq = process ? '纯旁白（无人出镜，允许手部操作，无说话人标注）' : people > 1 ? `原剧本 ${people} 人对话（可按人物上限合并过场角色），每句台词前用「角色姓名：」标注说话人（保留角色姓名与原剧本逐字一致，不得改名/漏字）；相邻两行台词的说话人不得相同，同一人长段内容拆成短句并由其他角色插话、追问或反应隔开` : '单人口播（角色姓名与原剧本一致）';
    const dim2 = process
      ? '二、过程叙事：原材料→制作过程→成品链路完整/工艺动作具体可拍/质检信任细节充分/成品外观与产品参考一致。'
      : knowledge
        ? '二、科普内容：知识点准确、不编造事实与数据/讲解逻辑由浅入深/抽象概念有可见演示或类比/讲解人设可信亲和。'
        : '二、人物塑造：性格鲜明/动机明确/关系清晰/表情行为符合性格。';
    const specialReq = process
      ? '优先保留原有工艺链路、核心卖点与关键旁白，不得为追求爆款擅自改变制作过程事实；任何重大内容修改必须单独列入 majorChanges 等待人工确认；不要大量无意义旁白，不要设计AI难以稳定生成的复杂动作，不要加入人物剧情。'
      : knowledge
        ? '优先保留原有核心知识点、科学事实与关键台词，不得为追求爆款编造或篡改科学事实、数据与结论；任何重大内容修改必须单独列入 majorChanges 等待人工确认；不要加入带货话术与商品植入，不要大量无意义对白，不要设计AI难以稳定生成的复杂动作。'
        : '优先保留原有人物、核心事件、人物关系和关键对白，不得为追求爆款擅自改变原故事核心设定；任何重大剧情修改必须单独列入 majorChanges 等待人工确认；不要为反转牺牲故事逻辑，不要大量无意义对白，不要设计AI难以稳定生成的复杂动作。新增说话人一律按文案人物设定取真实姓名（男性取男性化名字、女性取女性化名字，符合年龄身份）并列入 characters 数组，禁止使用「路人A/B」「角色A/B」这类代号。【冲突改造优先于「保留原有」】原剧本若把冲突建立在产品事实之外的东西上——编造的产品质量/真伪/优劣鉴别（如凭外观特征断言真伪、以正常现象臆断品质问题、臆断掺假含杂质）、卖点未逐字提供的随附配件、规格参数、工艺名称、成分与功效宣称——这类内容属于错误产品事实，不属于「核心事件」，必须改掉：保留冲突强度与「质疑→验证→反转」结构，把质疑点换成不依赖产品固有质量的合理落点（由你按本项目品类/人群/选题重新设计，价格与价值错位、渠道偏见、身份误会、审美或需求错配、急迫处境皆可，不得不分品类一律套用同一种套路），删除编造的鉴别说法与未提供的配件参数，并逐项列入 majorChanges 说明。同时逐行核对台词立场：质疑、否定、贬低自家产品或价格的台词必须归属买方/质疑方角色，若原稿把这类台词安在卖方或主角身上，属于立场颠倒，必须改判给质疑方角色并列入 majorChanges。核心卖点台词必须由卖家/主角说出，买家配角只负责质疑与认可，不得让买家替主角念卖点。';
    const dim5 = knowledge ? '五、传播效果：停留理由/知识获得感/评论讨论空间/关注与看下期的动力。' : '五、商业传播：停留理由/情绪价值/评论讨论空间/下一集观看动力。';
    const ideaReq = doc.idea ? `已选选题「${doc.idea.title}」：钩子 ${doc.idea.hook || '—'}；冲突 ${doc.idea.conflict || '—'}；结尾 ${doc.idea.ending || '—'}。` : '';
    /* 产品事实红线：导演优化不得编造产品知识；原剧本与用户卖点冲突时以卖点为准改正 */
    const factsReq = knowledge
      ? ''
      : `【产品事实（必须遵守）】${b.sellingPoints || '用户未提供卖点，一切产品事实一律不得自行编造'}。产品的外观、质地、成分、工艺、功效与真假鉴别等事实性描述只能来自这里，严禁编造产品知识或民间鉴别法（即用卖点未提供的物理特征、外观表现反推产品真伪或优劣），卖点未逐字提供的随附配件、规格参数、工艺名称、成分宣称一律不得出现；严禁为制造冲突编造产品缺陷或外观异常（如臆断发霉、变质、瑕疵、掺假）。原剧本若含上述编造的产品质量/真伪冲突，即使它是原稿的「核心事件」，也必须改写冲突来保留同等张力——新落点由你按本项目品类/人群/选题重新设计（价格与价值错位、渠道偏见、身份误会、审美或需求错配、急迫处境皆可，不得不分品类一律套用同一种套路），不得以「优先保留原有设定」为由沿用编造事实；此类改动必须单独列入 majorChanges 供人工确认。卖点中的食用/使用/搭配等场景建议只能作为使用场景呈现，严禁改写成产品的口味、品种、形态、工艺等固有属性。`;
    return `你现在是一名资深电影导演、短剧导演和商业短视频导演。请站在专业导演角度全面审查并优化以下${knowledge ? '科普' : '带货'}短视频剧本。
【基本信息】时长 ${this.durLabel(doc)}；画幅 ${b.ratio}；风格 ${Core.stylePrompt(b.style)}；口播形式 ${formReq}；${knowledge ? '科普主题 ' + (b.topic || '待定') : '产品 ' + (b.productName || doc.product.name || '待定')}。${ideaReq}
${factsReq}
【审查维度】一、故事逻辑：完整性/行为合理/因果成立/逻辑漏洞/反转铺垫。${dim2}三、节奏设计：开头3秒钩子强度（冲突/悬念/反常识，是否被软化）/拖沓情节/无效对白/冲突升级/高潮突出。四、视觉表达：无法视觉化的文字/用动作代替对白/值得记忆的画面/适合AI视频制作。${dim5}
【特别要求】${specialReq}
【开场黄金3秒（硬性要求，不得软化）】优化时必须保留或强化原剧本开场的钩子机制与冲击力：原文若以冲突对立/质疑/悬念/反常识开场，优化版开场第一句（台词或旁白）必须维持同类钩子与同等（或更强）张力，严禁把强开场改软成温情关怀、寒暄铺垫、缓慢介绍或纯动作描写；若原开场偏软、缺乏停留理由，应主动强化为强钩子。钩子必须由第一句台词（或旁白）本身承担；开场钩子若被改动须在 changes 中说明。
优化后剧本要求：${formReq}；${this.scriptCharsReq(doc, process ? '旁白' : '口播')}；前3秒钩子、冲突升级、结尾情绪回报；避免广告法极限词与医疗功效宣称；只输出「姓名：台词」台词行（过程模式为纯旁白正文），原剧本中的（）舞台提示与动作/场景描述行一律删除，不得新增任何（）内容；台词与旁白一律纯中文口语，严禁夹杂英文单词或字母（品牌名、型号等专有名词除外）。
${process ? '' : CAST_CONSISTENCY_REQ}
只输出 JSON 对象，格式 {"problems":[{"issue":"问题","reason":"原因","suggestion":"优化建议"}],"optimizedScript":"优化后的完整剧本正文","changes":["原版与优化版的主要差异"],"majorChanges":["重大剧情修改（无则空数组）"],"opinion":"导演最终审核意见"}，${JSON_SAFE}不要其他文字。
原剧本：\n${doc.script.text}`;
  },
  /* 第五步分镜·阶段一全局规划：只定每个镜头的「台词行号区间 + 时长 + 叙事重点」，不生成台词与画面。
   * 台词由系统按行号从剧本原文取，AI 无法改写/漏句/重复，构造上保证全文覆盖、节奏全局一致；
   * 输出仅 n 个小对象，重推理模型也不会耗尽输出预算。 */
  planPrompt(doc, opts) {
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const lines = opts.lines, n = opts.n, t = opts.t;
    const b = doc.basics;
    const stageReq = process ? ',"stage":"material|process|product"' : '';
    const stageRule = process ? '\n5. 本视频为过程展示模式（无人出镜，允许手部操作特写）：每镜必须给 stage（material=原材料 / process=制作过程 / product=成品展示），镜头顺序覆盖原材料→制作过程→成品全流程，结尾必须是成品展示。' : '';
    return `你现在是一名资深影视导演。请把下面这个${knowledge ? '科普' : '带货'}短视频剧本全局规划成 ${n} 个「镜头」（每个镜头=一次视频生成产出的连续片段）。本步只做全局规划：给每个镜头分配它覆盖的台词行号区间、时长与叙事重点，【不要输出任何台词文本或画面描述】——台词由系统按行号从剧本原文取，画面由后续步骤逐镜细化。
【基本信息】总时长约 ${t} 秒；画幅 ${b.ratio}；视觉风格 ${Core.stylePrompt(b.style)}；${knowledge ? '主题 ' + (b.topic || '待定') : '产品 ' + (b.productName || (doc.product && doc.product.name) || '待定')}。
【硬规则】
1. 恰好输出 ${n} 个对象（no 从 1 到 ${n} 递增）。剧本共 ${lines.length} 行台词（行号 1–${lines.length}），每个镜头用 from/to 给出它覆盖的闭区间行号，每镜至少 1 行。
2. 行号必须顺序首尾相接、恰好覆盖每一行一次：第 1 镜 from=1，其后每镜 from=上一镜 to+1，最后一镜 to=${lines.length}；不得跳行、重复或乱序。
3. duration 为整数秒，单镜 ${Core.SHOT_DUR_MIN}–${Core.shotDurMax(doc)} 秒（单镜硬上限，不得超过），各镜 duration 之和接近 ${t} 秒；按剧情轻重与台词字数分配（开场钩子镜短促有力，冲突/反转/卖点长段可更长），不要机械均分。
4. focus 为该镜叙事重点（≤20 字，如「开场质疑制造冲突」「现场验证反转」），供后续逐镜细化作导演意图。${stageRule}
只输出 JSON 数组，格式 [{"no":1,"duration":12,"from":1,"to":5,"focus":"叙事重点"${stageReq}}]，${JSON_SAFE}不要其他文字。
【剧本（带行号）】\n${lines.map((l, i) => (i + 1) + '. ' + l).join('\n')}`;
  },
  /* 第五步分镜·阶段二逐镜细化：只把本镜分到的台词行拆成分镜段并给导演字段，不输出台词。
   * 台词同样由系统按「本镜行号区间」从原文取；每次调用只处理一个镜头，输出小不易截断；
   * prevTail/nextHead 注入相邻镜头的边界行，保证切点不切在半句台词或未完成动作中段。 */
  shotSegmentsPrompt(doc, shot, opts) {
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const lines = opts.lines;
    const k = lines.length;
    const maxSegs = Math.max(1, Math.min(opts.segMax, k, Math.round(Number(shot.duration) || 1)));
    const sceneDesc = process ? '画面描述（工艺动作/手部操作/动作起点与过程/前中背景与道具，无人出镜）' : '画面描述（人物位置/动作起点与过程/表情/前中背景与道具）';
    const bridge = [];
    if (opts.prevTail) bridge.push('上一镜最后一句（本镜开场须承接其末态，不重复起手）：' + opts.prevTail);
    if (opts.nextHead) bridge.push('下一镜第一句（本镜落幅须为其铺垫，不切在半句/未完成动作中段）：' + opts.nextHead);
    /* 剧本设定附录（场景/音效/结尾设计）作导演参考；台词与剧情事实仍以台词行为准，不得据此新增台词 */
    const brief = doc.script && doc.script.brief;
    const briefParts = [];
    if (brief) {
      if (Array.isArray(brief.scenes) && brief.scenes.length) briefParts.push('场景设定：' + brief.scenes.join('；'));
      if (Array.isArray(brief.sound) && brief.sound.length) briefParts.push('音效氛围参考：' + brief.sound.join('；'));
      if (brief.endingHook && !opts.nextHead) briefParts.push('结尾设计（落实到本镜落幅）：' + brief.endingHook);
    }
    return `你是分镜师。镜头 ${shot.id}（时长 ${shot.duration} 秒${opts.focus ? '，叙事重点：' + opts.focus : ''}）负责全片中的以下 ${k} 句台词，请把它按叙事节拍拆成分镜编排段并给出导演字段。【不要输出任何台词文本】——台词由系统按行号原文填入，你只决定每段覆盖哪些行。
【硬规则】
1. 输出 1–${maxSegs} 段（项目上限每镜 ${opts.segMax} 段，内容简单可 1 段）。每段用 from/to 给出本镜行号（1–${k}）的闭区间，每段至少 1 行；各段顺序首尾相接、恰好覆盖每一行一次（首段 from=1，末段 to=${k}）。
2. 不要输出 start/end 与 dialogue：段时长由系统按台词字数占比自动铺（共 ${shot.duration} 秒），台词由系统按行号原文填入。
3. 每段字段严格控字：scene ≤ 48 字（${sceneDesc}）、shotSize 用「中文全名（缩写）」、camera ≤ 40 字（机位与运镜：中文名称（英文）+起幅→路径→落幅）、lighting ≤ 22 字（真实光源/方向/色温/硬柔，灯位随场景固定）、transition ≤ 22 字（上一段末态→本段开场的承接与切点）、emotion 从 愤怒/哭泣委屈/惊恐慌张/冷笑不屑/疲惫绝望/激昂热血 中选 1 个最贴合的（平静给空字符串）、ambient ≤ 18 字（贴合场景的环境音，可空）。
4. 每段要有叙事目的：先定观众此刻要看懂什么再选景别机位，不按说话人逐句正反打；重要情绪给特写；固定与运动并重；复杂动作用同段内连续动作序列表达；段间用镜头内运镜/人物调度/焦点转移衔接，除非场景转换必要不硬切。${process ? '无人出镜（允许手部操作特写，禁止完整人脸）。' : ''}
${bridge.length ? '【首尾承接】\n' + bridge.join('\n') + '\n' : ''}${briefParts.length ? '【剧本设定附录（导演参考，不得新增台词或改变事实）】\n' + briefParts.join('\n') + '\n' : ''}${CINE_TERMS}
视觉风格：${Core.stylePrompt(doc.basics.style)}；画幅 ${doc.basics.ratio}${knowledge ? '；科普主体画面须与讲解内容一致' : ''}。
只输出 JSON 数组，格式 [{"from":1,"to":2,"scene":"画面描述","shotSize":"中景（MS）","camera":"机位与运镜","lighting":"光影","transition":"承接","emotion":"","ambient":""}]，${JSON_SAFE}不要其他文字。
【本镜台词（带行号）】\n${lines.map((l, i) => (i + 1) + '. ' + l).join('\n')}`;
  },
  /* 模块四：电影级导演分镜生成（导演 / 摄影指导 / 分镜师 skill）
   * 景别 / 机位运镜 / 光影 / 转场存入镜头导演字段，向第六步提示词与导出清单传递 */
  splitPrompt(doc, opts) {
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const chars = (doc.characters || []).filter(c => c.name);
    /* 角色清单以剧本说话人为准（台词归属的唯一事实来源）：档案脱节时若只按旧档案列清单，
     * AI 会被「只能从清单中选」逼着把新剧本台词套到旧角色上，台词与角色全错。
     * 外形优先取建档档案，缺档说话人用剧本附录 desc 兜底；无说话人标注（纯旁白/旧格式）才退回档案清单。 */
    const spkNames = Core.scriptSpeakerNames(doc);
    const briefChars = (doc.script && doc.script.brief && Array.isArray(doc.script.brief.characters)) ? doc.script.brief.characters : [];
    const rosterNames = spkNames.length ? spkNames : chars.map(c => c.name);
    const roster = rosterNames.map((nm, i) => {
      const c = chars.find(x => x.name === nm);
      const bc = briefChars.find(x => x && x.name === nm);
      const look = c && c.profile && c.profile.appearance ? c.profile.appearance.slice(0, 40) : (bc && bc.desc ? String(bc.desc).slice(0, 40) : '');
      return `${i + 1}. ${nm}${look ? '（' + look + '）' : ''}`;
    }).join('；');
    const charReq = process
      ? '本视频为过程展示模式，无人出镜（允许手部操作特写，禁止完整人脸）：characters 一律给空数组 []，所有 dialogue 均为旁白。每个镜头必须给出 stage：从 material（原材料）/ process（制作过程）/ product（成品展示）中选 1 个；镜头顺序必须覆盖原材料→制作过程→成品的全流程，开场钩子可用原材料反差，结尾必须是成品展示。'
      : roster
        ? `角色清单（按顺序，即剧本全部说话人，不得增删角色）：${roster}。每个镜头必须给出 characters（本镜出场角色名数组，只能从清单中选，单人镜头不要拉入其他角色，${knowledge ? '科普主体/演示画面空镜' : '纯产品空镜'}给空数组）。脚本中若用 角色A/角色B/角色C 标注说话人，按清单顺序对应到真实角色名。台词必须逐句保留「真实角色名：」标注：多人对白不得合并成无归属的一段台词或删掉说话人名字，单人口播也带上角色名标注（说话人只以台词标注为准）。scene 里写明出场角色的性别、年龄段与外形要点，台词照抄剧本不增删。`
        : '';
    const t = Number(doc.basics.durationTarget) || 30;
    const r = Core.shotCountRange();
    const n = Core.clamp(Math.round(Number(doc.basics.shotCount) || r.def), r.min, r.max);
    const segMax = Core.segMax(doc);
    /* 分批生成：一次只让 AI 输出若干镜头（按全片顺序对应 S01/S02…），
     * 避免「镜头数 × 每镜段数」大时单次 JSON 超上游 max_tokens 截断 */
    const batch = opts && Array.isArray(opts.batch) && opts.batch.length ? opts.batch : null;
    const batchHead = batch
      ? `全片共 ${n} 个镜头、总时长约 ${t} 秒；本批只输出 ${batch.length} 个镜头，依次为全片第 ${batch.map(b => b.no).join('、')} 号（S${String(batch[0].no).padStart(2, '0')} 起按顺序对应），其余镜头由后续批次生成，绝不要输出本批以外的镜头。本批建议时长：${batch.map(b => 'S' + String(b.no).padStart(2, '0') + ' 约 ' + b.dur + ' 秒').join('；')}，可按该镜叙事需要在 ${Core.SHOT_DUR_MIN}-${Core.SHOT_DUR_MAX} 秒内微调；镜头数少时单镜可以很长（如 30 秒、60 秒），靠镜内多分几段分镜编排把内容讲完整，严禁为缩短单镜而压缩总时长或删减剧情。`
      : `目标镜头数：${n} 个（用户设定，必须严格输出 ${n} 个镜头，不多不少）。每个镜头时长在 ${Core.SHOT_DUR_MIN}-${Core.SHOT_DUR_MAX} 秒内由你按文案叙事需要分配，各镜头 duration 之和应接近 ${t} 秒；镜头数少时单镜可以很长（如 30 秒、60 秒），靠镜内多分几段分镜编排把内容讲完整，严禁为缩短单镜而压缩总时长或删减剧情。`;
    const countReq = `${batchHead}这里「镜头」=最终单独调用一次视频模型生成的连续视频片段。每个镜头内部再按文案拆成若干「分镜编排」分段（segments）：**每个镜头最多 ${segMax} 段、最少 ${Core.SEG_MIN} 段，具体几段由你按该镜内容节拍自己定**，内容简单可 1 段，长镜头按节拍分到上限 ${segMax} 段为止、绝不超过 ${segMax} 段；各段带相对本镜头的时间轴 start/end（秒），从 0 起连续覆盖到镜头时长、不留缝不重叠；分段是同一连续视频内的调度节拍，用镜头内运镜/人物调度/焦点转移衔接，除非场景转换必要不硬切。段内 1–2 秒逐拍画面节拍由后续单独步骤细化，本步不要输出 beats 字段。`;
    const compactReq = `【输出精简红线（防止超 token 截断）】只输出镜头与段级信息，不要输出 beats 字段、不要输出解释文字。每段字段严格控字：scene ≤ 48 字（写该段最关键的动作与画面，后续会再细拆 1–2 秒逐拍）、camera ≤ 40 字、lighting ≤ 22 字、transition ≤ 22 字、ambient ≤ 18 字、shotSize 用「中文全名（缩写）」固定写法；dialogue 照抄剧本原文不增删。`;
    const actionReq = '复杂动作用同一镜头内连续动作序列表达（起点→过程→结束），分镜编排按叙事节拍切分时间轴而非为拆而拆';
    const contReq = process ? '注意工艺动作的连续性、手部与工具/道具的空间关系' : '注意人物视线方向与轴线关系、走位和动作连续性';
    const sceneDesc = process ? '画面描述（含工艺动作/手部操作/动作起点与过程/前中背景与道具，无人出镜）' : '画面描述（含人物位置/动作起点与过程/表情/前中背景与道具）';
    const stageField = process ? ',"stage":"material|process|product"' : '';
    /* 剧本设定附录（AI 文案剧本留存的场景/动作/音效/结尾设计）注入为导演参考：
     * 只作画面与声音设计依据，台词与剧情事实仍以口播正文为准；无附录时不注入 */
    const brief = doc.script && doc.script.brief;
    const briefParts = [];
    if (brief) {
      if (Array.isArray(brief.scenes) && brief.scenes.length) briefParts.push('场景设定：' + brief.scenes.join('；'));
      if (Array.isArray(brief.actions) && brief.actions.length) briefParts.push('关键动作：' + brief.actions.join('；'));
      if (Array.isArray(brief.sound) && brief.sound.length) briefParts.push('音效氛围参考：' + brief.sound.join('；'));
      if (brief.endingHook) briefParts.push('结尾设计：' + brief.endingHook);
    }
    const appendixReq = briefParts.length
      ? '\n【剧本设定附录（导演参考）】' + briefParts.join('\n') + '\n附录使用规则：场景设定落实到各分镜的场景/光影/道具；关键动作融入对应分镜的 scene 画面描述；音效氛围参考写入 ambient 并辅助 emotion 与情绪转折卡点（配乐仍由系统统一注入，不要单独写音乐字段）；结尾设计落实到最后一个镜头的落幅画面。台词、剧情因果与结果一律以口播正文为准，严禁因附录新增台词、剧情或改变事实。'
      : '';
    return `你现在是一名专业影视导演、摄影指导和分镜师。请把以下${knowledge ? '科普' : '带货'}短视频剧本转换成两层导演分镜脚本：${batch ? `按全片分镜顺序，只输出本批对应的 ${batch.length} 个镜头（每个镜头=一次视频生成产出的连续片段）` : '先按用户设定的镜头数把剧本分成若干「镜头」（每个镜头=一次视频生成产出的连续片段，时长由你按文案分配）'}，再在每个镜头内按文案节拍拆成若干「分镜编排」分段（数量由你按内容定），用摄影机语言讲述故事，而不是简单把文字切成镜头。
总时长约 ${t} 秒，画幅 ${doc.basics.ratio}，视觉风格 ${Core.stylePrompt(doc.basics.style)}。${countReq}
${CINE_TERMS}
【分镜设计要求】每段分镜编排必须有叙事目的，先定观众此刻要看懂什么（哪项动作/证据/关系变化）再选景别机位，不按说话人逐句正反打；景别要有变化，重要情绪给特写，重要动作保证空间关系清晰；固定与运动并重：固定镜头须写明观察对象与观看目的，运动镜头写明起幅→运动→落幅，不要把所有运动缩水成一个慢推，不为凑技法加无意义晃动环绕；${actionReq}；${contReq}。
【时长预算（先算后拆）】台词时长=可发音字数（不含标点）÷语速：标准3.5-6字/秒，慢速重音（宣言/强情绪）<3.5，快速争吵>6但连续不超过3秒；另加句读停顿（逗号顿号每处0.1-0.3秒、句号问号叹号每处0.3-0.6秒）与必要情绪余韵，同一停顿不重复计。必须依次发生的动作/对白顺序相加；确能同时发生的动作、对白与运镜取最长轨不叠加。每段分镜时长（end-start）≥ 该段台词+停顿+必要动作时间，镜头 duration 等于其下各段时长之和，不为凑时长快放台词。
【首尾承接】段间与镜头间严禁切在半句台词或未完成动作（起手/接触/受力）中段；每段 transition 写明上一段末态（人物位置/朝向/持物/动作阶段/持续声音）如何接入本段开场，下一段不重复起手、不复位位置、不重说台词；切点落在信息足够辨认或动作需承接的具体时刻。
${charReq}${appendixReq}
【声音设计要求】每段有台词的分镜给出 emotion：从 愤怒/哭泣委屈/惊恐慌张/冷笑不屑/疲惫绝望/激昂热血 中选 1 个最贴合剧情的核心情绪，平静台词给空字符串，不要堆砌多个情绪；ambient 给贴合该段画面场景的环境音描述（如：厨房轻微烹饪与器物声、街道远处车流与风声、室内生活底噪），可留空由系统按画面自动匹配；画面动作与物体交互的同步音效由系统在【声音设计】统一要求，无需单独字段；情绪配乐由系统按体裁/情绪/对白密度自动注入【声音设计】（全片统一音色、纯器乐、对白避让），你只需在 scene/transition 标明情绪转折与反转爆点以便卡点，不要单独写音乐字段。
【分段数量红线】每个镜头的 segments 数组长度必须在 ${Core.SEG_MIN}-${segMax} 之间，绝不超过 ${segMax} 段；长镜头宁可每段时长长一些，也不要多分超出上限的段。
${compactReq}
只输出 JSON 数组，格式 [{"duration":镜头总秒数,"characters":["出场角色名"]${stageField},"segments":[{"start":0,"end":10,"dialogue":"口播台词","scene":"${sceneDesc}","shotSize":"景别中文全名（英文缩写），如：中景（MS）","camera":"机位与运镜：中文名称（英文）+起幅→路径→落幅","lighting":"光影（真实光源/方向/色温/硬柔，灯位固定；须与场景室内/户外一致，户外用日光/天光/树影，严禁窗光/室内灯）","transition":"上一段末态→本段开场的承接与切点","emotion":"台词情绪","ambient":"环境音描述"}]}]，不要其他文字。剧本：\n${doc.script.text}`;
  },
  /* 两阶段拆分的第二阶段：按「分镜段」逐段生成画面节拍（一次调用只细化一个段，一行 = 一个画面节拍，输出极小不易截断）。
   * 每拍 1–2 秒、不能超过 2 秒；拍数由该段内容节奏决定（不再按段时长套固定公式）；
   * 台词按拍归属，段级 dialogue 为各拍汇总；start/end 由系统按 1–2 秒自动铺（Core.retimeBeats）。 */
  beatsPrompt(doc, shot, seg) {
    const g = seg || (shot && Array.isArray(shot.segments) ? shot.segments[0] : null) || {};
    const span = Math.max(1, (Number(g.end) || 0) - (Number(g.start) || 0));
    const minN = Math.max(1, Math.ceil(span / Core.BEAT_DUR_MAX));
    const info = { id: g.id, start: g.start, end: g.end, dialogue: String(g.dialogue || '').trim(), scene: String(g.scene || '').trim(), shotSize: String(g.shotSize || '').trim(), camera: String(g.camera || '').trim(), lighting: String(g.lighting || '').trim() };
    /* 换人密集段（轮次>秒数）：不再强求每拍≥1 秒，直接一轮一拍生成快拍（最短 0.5 秒）；
     * 轮次连 0.5 秒都装不下时才允许相邻两轮同拍（物理极限兜底） */
    const turns = Core.beatTurns(info.dialogue).length;
    const cap = Core.beatCap(span, turns);
    const splitRule = turns > span
      ? (turns <= cap
        ? `本段说话人换人 ${turns} 轮、多于 ${span} 秒：改用快拍——一行代表一个画面节拍，严格一轮一拍共 ${turns} 拍，每拍约 ${(span / turns).toFixed(1)} 秒（允许不足 1 秒，最短 0.5 秒）；各拍首尾相接铺满整段 ${span} 秒，不留缝不重叠；换人即换拍、一拍仅一位说话人。只需按顺序列出各拍，不要输出 start/end（系统自动铺时间轴）。`
        : `本段说话人换人 ${turns} 轮、极密集：一行代表一个画面节拍，拆 ${cap} 拍（每拍约 ${(span / cap).toFixed(1)} 秒，最短 0.5 秒）；各拍首尾相接铺满整段 ${span} 秒，不留缝不重叠；优先一轮一拍，实在装不下时仅允许相邻两轮同拍、禁止跨轮混拍。只需按顺序列出各拍，不要输出 start/end（系统自动铺时间轴）。`)
      : `按本段内容节奏拆分画面节拍：一行代表一个画面节拍，每拍 1–2 秒、【不能超过 2 秒】；各拍首尾相接铺满整段 ${span} 秒，不留缝不重叠。拍数由本段的动作变化/台词推进/说话人切换决定：最少 ${minN} 拍、最多 ${span} 拍（每拍≥1 秒）；说话人切换必须另起新拍（换人即换拍，宁可拆成 1 秒也不混人）。只需按顺序列出各拍，不要输出 start/end（系统自动按 1–2 秒铺时间轴）。`;
    return `你是分镜师。请把镜头 ${shot.id} 的分镜段 ${g.id}（${g.start}–${g.end} 秒，共 ${span} 秒）细化为画面节拍。
【硬规则】
1. ${splitRule}
2. 每拍画面字段写 4 项：scene（该拍时间窗内的具体画面：主体动作起点→过程→落点，≤30 字，禁止笼统复述整段）、shotSize（景别中文全名+英文缩写，如：特写（CU））、camera（机位与运镜：中文名称（英文）+起幅→路径→落幅，固定镜头写观察对象与目的，≤25 字）、key（该段选 1 拍标 true 作为第七步分镜图定格关键帧，其余 false）。
3. 台词按拍归属（dialogue 字段）：【一拍仅一位说话人】同一拍 dialogue 严禁出现两位说话人的台词，说话人切换必须另起新拍（换人即换拍），宁可拆短拍也不混人（极密集段按规则 1 的例外执行）。把段级台词按时间顺序分配到各拍——该拍时间窗内要说的话写进该拍 dialogue，说话人标注「角色名：」原样保留；一句台词跨多拍时按说话进度拆到各拍，每拍开头都带上该说话人标注；无台词的拍 dialogue 给空字符串 ""。整段台词必须全部分配完，不重复、不遗漏、不改写；旁白同样按拍归属，旁白与角色台词也不得同拍。光影沿用段级，无需每拍重复写。
4. 拍间动作/视线/机位/道具位置连续承接，不硬切、不复位起手；景别机位按叙事有动机地变化，不整段一个景别到底，也不为凑技法每拍乱换。
5. 只输出 JSON 数组，每个元素代表一个画面节拍、独占一行，格式 [{"scene":"该拍画面","shotSize":"特写（CU）","camera":"机位与运镜","key":true,"dialogue":"该拍台词（无则空字符串）"}]，${JSON_SAFE}回复第一个字符必须是 [、最后一个字符必须是 ]，不要其他文字。
分镜段信息：\n${JSON.stringify(info)}`;
  },
  characterPrompt(doc, char, hasRefs) {
    const c = char || (doc.characters && doc.characters[0]) || doc.character;
    const base = `${Core.stylePrompt(doc.basics.style)}风格角色定妆图，全身正面：${c.profile.appearance || (Core.isKnowledge(doc) ? '亲和专业的科普讲解人' : '活泼亲切的带货主播')}。气质：${c.profile.personality || '活泼亲切'}。纯色背景，角色完整清晰，无文字水印。`;
    return hasRefs
      ? base + '\n【参考图约束】随附参考图为该角色的真实形象：严格保留其五官、脸型、发型、发色、肤色与整体气质，只按上文风格与视角重绘为干净背景的定妆图，不得更换人物身份、不得改变其显著外貌特征。'
      : base;
  },
  /* AI 产品图提示词：融入项目选题 / 卖点 / 文案摘录 / 视觉风格
   * 有参考图 → 严格保留产品外观只优化光影构图；无参考图 → 按名称 + 卖点设计
   * 多张时按 index 变换构图；商品过程模式支持阶段图：material 原材料 / process 制作过程 / product 成品 */
  productImagePrompt(doc, { hasRefs = false, index = 0, total = 1, stage = 'product' } = {}) {
    const b = doc.basics;
    const name = doc.product.name || b.productName || '';
    const style = b.style || '写实';
    const realistic = style === '写实';
    const st = stage === 'material' || stage === 'process' ? stage : 'product';
    const variants = st === 'material'
      ? ['原材料全貌平铺', '原材料质感特写', '原材料源头场景', '挑选 / 对比细节']
      : st === 'process'
        ? ['关键工艺操作特写', '制作流程全景', '手工 / 机器加工细节', '质检 / 打磨特写']
        : ['正面主视觉全貌', '45 度侧面质感细节', '使用场景特写', '包装与配件组合'];
    const variant = variants[Math.min(index, variants.length - 1)];
    const ctx = [];
    if (b.topic) ctx.push('题材：' + b.topic);
    if (b.audience) ctx.push('目标用户：' + b.audience);
    if (b.sellingPoints) ctx.push('核心卖点：' + b.sellingPoints);
    if (doc.idea && doc.idea.title) ctx.push('已选选题：' + doc.idea.title);
    const scriptHint = String(doc.script.text || '').replace(/\s+/g, ' ').slice(0, 150);
    if (scriptHint) ctx.push('文案摘录（用于理解工艺与使用场景）：' + scriptHint);
    const task = st === 'material'
      ? `请为过程展示带货视频生成一张「原材料」阶段图${total > 1 ? `（第 ${index + 1}/${total} 张，本张构图：${variant}）` : ''}：展示制作产品「${name || '未命名产品'}」所用的原材料 / 原料 / 零部件。`
      : st === 'process'
        ? `请为过程展示带货视频生成一张「制作过程」阶段图${total > 1 ? `（第 ${index + 1}/${total} 张，本张构图：${variant}）` : ''}：展示产品「${name || '未命名产品'}」的关键制作 / 加工工艺画面。`
        : `请为带货短视频项目生成一张高质量产品图${total > 1 ? `（第 ${index + 1}/${total} 张，本张构图：${variant}）` : ''}。`;
    const refReq = st === 'material'
      ? (hasRefs
        ? '参考图是成品外观：请根据产品的结构与材质推断合理可信的原材料 / 原料 / 零部件，原材料必须与成品有清晰的逻辑对应关系；本张不要直接生成成品。'
        : '无成品参考图：根据产品名称与卖点推断合理可信的原材料 / 原料 / 零部件，突出与卖点相关的材质细节，不要虚构品牌 Logo。')
      : st === 'process'
        ? (hasRefs
          ? '参考图是成品外观：请展示通向该成品的制作 / 加工过程，画面中出现的半成品或成品，其形状、包装、配色、Logo 必须与参考图一致，不得改变产品设计。'
          : '无成品参考图：根据产品名称与卖点设计合理可信的制作 / 加工过程画面，工艺动作符合真实生产逻辑。')
        : (hasRefs
          ? '参考图中是该产品真实外观：严格保留产品形状、包装、配色、Logo 与材质细节，不得改变产品设计，只优化光影、构图与背景。'
          : '无产品参考图：根据产品名称与卖点设计合理可信的产品外观与包装，突出卖点相关的结构细节，不要虚构品牌 Logo。');
    const peopleReq = st === 'product'
      ? '产品是画面绝对主体，完整清晰，适合作为后续分镜视频的产品一致性参考；禁止出现文字、水印、二维码与无关杂物。'
      : '画面无人出镜（允许手部与工具操作特写，禁止完整人脸）；主体完整清晰，适合作为后续分镜视频的阶段一致性参考；禁止出现文字、水印、二维码与无关杂物。';
    return [
      '你是一名顶级商业产品摄影师和 AI 产品视觉设计师。' + task,
      st === 'product' ? `产品名称：${name || '未命名产品'}。` : `产品名称：${name || '未命名产品'}；当前阶段：${st === 'material' ? '原材料' : '制作过程'}。`,
      ctx.length ? '【项目上下文】' + ctx.join('；') + '。' : '',
      `视觉风格：${Core.stylePrompt(style)}${realistic ? '' : '，遵循该风格的设计语言'}。`,
      realistic ? '布光与背景：柔和棚拍光或真实场景光，干净背景带少量场景氛围。' : '',
      refReq,
      peopleReq
    ].filter(Boolean).join('\n');
  },
  /* 专业三视图设定图模板（影视角色资产规范）：正面/侧面/背面并列，作为角色视觉参考基准
   * 非写实风格自动适配措辞，避免与非人类 / 萌系角色冲突；空字段不发送占位符 */
  characterSheetPrompt(doc, char, hasRefs) {
    const c = char || (doc.characters && doc.characters[0]) || doc.character;
    const p = (c && c.profile) || {};
    const style = doc.basics.style || '写实';
    const realistic = style === '写实';
    const idx = (doc.characters || []).findIndex(x => c && x.id === c.id);
    const charId = 'CHAR_' + String((idx >= 0 ? idx : 0) + 1).padStart(3, '0');
    const info = [
      '人物 ID：' + charId,
      '人物姓名：' + ((c && c.name) || '未命名角色'),
      '人物外貌：' + (p.appearance || (Core.isKnowledge(doc) ? '亲和专业的科普讲解人' : '活泼亲切的带货主播')),
      '人物气质：' + (p.personality || '活泼亲切')
    ];
    /* 结构化造型细节（身份/年龄/身高体型/发型/面部特征/服装/鞋子及配饰）拆成标准字段行；自由文本仍走补充行 */
    if (p.details) {
      const LABELS = { '身份': '人物身份', '年龄': '年龄', '身高体型': '身高体型', '发型': '发型', '面部特征': '面部特征', '服装': '服装', '鞋子及配饰': '鞋子及配饰', '配饰': '鞋子及配饰', '鞋子': '鞋子及配饰' };
      const rest = [];
      String(p.details).split(/[；;]/).map(s => s.trim()).filter(Boolean).forEach(s => {
        const m = s.match(/^([^：:]{1,6})[:：]\s*(.+)$/);
        const key = m && LABELS[m[1].trim()];
        if (key) info.push(key + '：' + m[2].trim());
        else rest.push(s);
      });
      if (rest.length) info.push('造型细节补充：' + rest.join('；'));
    }
    info.push('视觉风格：' + Core.stylePrompt(style));
    const visualReq = [
      realistic ? '采用真实人体比例。' : '身体比例协调准确，严格遵循角色设定（允许非人类角色）。',
      '五官结构清晰自然。', '面部细节真实。', '服装材质真实。', '头发纹理清晰。',
      '身体结构准确。', '手部结构正常。', '服装褶皱符合真实物理规律。',
      '保持人物年龄特征。', '保持人物固定的视觉识别特征。',
      '身高与体型严格沿用资料中的具体数值（含厘米值），三个视图同一比例，不临时更改。',
      '三视图脸型、骨相、五官、发际线与肤色完全一致，仅机位角度不同。'
    ];
    const neg = ['人物身份不一致', '三个视图面部不同', '发型变化', '服装变化', '身高比例变化', '年龄变化', '五官畸形', '多余肢体', '手指错误', '脚部错误', '身体截断', '多人混入', '背景杂乱'];
    if (realistic) neg.push('卡通化', '过度磨皮');
    neg.push('文字', '水印', 'Logo');
    const styleStd = realistic
      ? '电影级写实人物设计，真实皮肤质感，真实服装材质，精细面部结构，专业影视角色造型设定图，高清细节。'
      : Core.stylePrompt(style) + '角色概念设计，材质与光影精细，面部结构清晰，专业影视角色造型设定图，高清细节。';
    return [
      '一、角色设定',
      '你是一名国际电影工业级角色概念设计师、影视人物造型师和 AI 角色一致性设计专家。根据我提供的人物资产资料，为该人物制作专业的影视角色标准资产设定图。',
      '二、人物基础信息',
      info.join('\n'),
      ...(hasRefs ? ['【参考图约束（最高优先级）】随附的参考图为该人物的真实形象：三个视图的五官、脸型、骨相、发型、发色、肤色、年龄感、身材比例与气质必须与参考图保持同一人，只做机位角度转换（正面/侧面/背面），不得更换人物身份、不得美化或改变其显著外貌特征；当文字设定与参考图冲突时，以参考图为准。'] : []),
      '三、生成任务',
      '生成一张专业影视角色三视图设定图。画面包含同一个人物的三个完整视角：1.正面全身站立视图。2.侧面全身站立视图。3.背面全身站立视图。三个视图必须严格保持同一个人物的身份、面部、发型、身材比例、服装、鞋子及配饰一致。',
      '四、角色视觉要求',
      visualReq.map(t => '- ' + t).join('\n'),
      '五、画面构图',
      '- 人物完整展示，从头顶到脚底。\n- 三个视图并列排列。\n- 人物处于自然站立状态。\n- 双手自然下垂。\n- 不遮挡身体重要结构。\n- 使用干净的中性灰背景。\n- 柔和均匀的影视棚拍光线，三个视图同一光源：同一光向、同一色温、同一曝光，只改变机位，不逐视图换光。\n- 不使用夸张透视。\n- 不使用复杂环境。\n- 适合作为后续 AI 视频角色参考图。',
      '六、风格标准',
      styleStd,
      '七、负面约束',
      '禁止出现：' + neg.join('、') + '。',
      '八、输出要求',
      '输出高清、清晰、结构完整的人物标准三视图资产图。该图片将作为 ' + charId + ' 后续所有 AI 视频镜头的人物视觉参考基准。不得自行改变人物原始设定。'
    ].join('\n');
  },
  /* 光影与场景环境一致性：户外场景（门口/街边/摊位/绿化/树影/阳光等）的光影描述里若混入
   * 室内光源词（窗光/窗边/室内灯），出图模型会照「窗光」把户外戏画成室内家居。
   * 仅把室内光源词替换为户外自然光，保留方向/色温/硬柔；室内场景不受影响。 */
  lightForScene(light, sceneText) {
    const l = String(light || '').trim();
    if (!l) return '';
    const outdoor = /户外|室外|门口|街头|街边|路边|地摊|摊位|摆摊|小区|绿化|树荫|树下|树叶|阳光|天空|广场|公园|田野|山间|院子|庭院/.test(String(sceneText || ''));
    if (!outdoor || !/窗光|窗边|室内|台灯|吊灯|顶灯|日光灯/.test(l)) return l;
    return l.replace(/窗边自然光|窗边光|窗光/g, '户外自然光').replace(/窗边/g, '户外').replace(/室内/g, '户外');
  },
  /* 单段分镜图提示词（页面7按分镜编排逐段出图）：把该段的画面/景别/运镜起幅/光影转成一张静态构图参考图。
   * 只描述"这一段的定格画面"，不写整镜头连续叙事；带角色定妆图/产品主参考一致性约束（hasRefs 表示随图已下发）。
   * 无编排段时由调用方传镜头级字段伪装的单段，退化为兼容旧镜头的一张图。 */
  segmentStoryboardPrompt(doc, shot, seg, needProduct, refPlan = null) {
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const g = seg || {};
    const style = Core.stylePrompt(doc.basics.style);
    /* 分镜图按段出图：本段只按该段画面/台词推断真正入画的角色，不把镜头全部角色塞进每一张图 */
    const cast = process ? [] : Core.segCast(doc, shot, g);
    const names = process ? [] : (cast || []).map(c => c.name || '角色').filter(Boolean);
    const pname = doc.product.name || doc.basics.productName || '';
    const beats = Core.beatsOf(g);
    const beat = Core.keyBeat(g);
    const scene = String((beat && beat.scene) || g.scene || '').trim();
    /* 关键拍画面常是人物/产品局部特写，会丢掉段级环境（摊位/木桌/桌布/道具），导致「摆摊」等场景特征不入画。
     * 把段级 scene 作为「本段所处环境/道具」补回，要求画面体现该环境，景别仍按关键拍取景。 */
    const segEnv = (beat && beat.scene && g.scene && String(beat.scene).trim() !== String(g.scene).trim()) ? String(g.scene).trim() : '';
    const dlg = String(g.dialogue || '').trim();
    const beatSize = String((beat && beat.shotSize) || g.shotSize || '').trim();
    const beatCam = String((beat && beat.camera) || g.camera || '').trim();
    const beatLight = this.lightForScene((beat && beat.lighting) || g.lighting, [g.scene, beat && beat.scene, shot.scene].join(' '));
    /* 景别→取景硬约束：把抽象景别翻成"主体占画面多少"，防止模型无视景别一律画成中景半身摆拍 */
    const framingOf = sz => {
      const s = String(sz || '');
      if (/大特写|极特写|ECU/i.test(s)) return '大特写：主体极局部（如眼睛/指尖/包装标签）占满整个画面，背景完全虚化，严禁出现完整人物或大半身';
      if (/近景|MCU|medium close/i.test(s)) return '近景：以人物头部与肩部为主（胸部以上），背景适度虚化，不出现全身';
      if (/特写|CU|close-?up/i.test(s)) return '特写：主体局部（面部/手部/产品局部）充满画面，背景大幅虚化，严禁画成全身或大半身人像';
      if (/中全景|MLS/i.test(s)) return '中全景：人物膝盖以上，保留较多环境空间';
      if (/全景|FS|full/i.test(s)) return '全景：人物全身完整入画，并展现其所处环境空间';
      if (/远景|LS|wide|大远景/i.test(s)) return '远景：以环境空间为主，人物在画面中占比较小';
      if (/中景|MS|medium/i.test(s)) return '中景：人物腰部以上，保留部分环境';
      return '';
    };
    const framing = framingOf(beatSize);
    /* 本段在镜头内的序号 + 可见情绪 + 台词要点：让每帧画面具体、彼此不同、随剧情推进 */
    const segsArr = Array.isArray(shot.segments) ? shot.segments : [];
    const segIdx = segsArr.findIndex(x => x && x.id === g.id);
    const emoVisible = g.emotion ? '，人物表情与姿态体现「' + String(g.emotion).trim() + '」情绪' : '';
    const dlgBrief = dlg ? dlg.replace(/\s+/g, ' ').slice(0, 50) : '';
    /* 剧情上下文：分镜图不能只看本段画面，否则与总文案脱节（环境/道具/人物状态画错）。
     * 注入全片一句话剧情 + 场景设定 + 本镜剧情定位 + 叙事承接，让模型先懂"这一刻在故事里是什么、在哪发生"，
     * 再画下方关键拍的单一瞬间；明确剧情只用于定环境/道具/情绪，禁止把多段情节塞进一张图。 */
    const brief = (doc.script && doc.script.brief) || {};
    const idea = doc.idea || {};
    const logline = String(brief.logline || brief.theme || idea.highlight || idea.title || '').trim();
    const scenes = Array.isArray(brief.scenes) ? brief.scenes.map(x => String(x || '').trim()).filter(Boolean) : [];
    const shotList = Array.isArray(doc.shots) ? doc.shots : [];
    const sidx = shotList.findIndex(x => x.id === shot.id);
    const shotCtx = String(shot.dialogue || shot.scene || '').trim();
    const ctx = [];
    if (logline) ctx.push('全片剧情：' + logline.slice(0, 80) + '。');
    if (scenes.length) ctx.push('可用场景（环境一致性参考）：' + scenes.join('；').slice(0, 120) + '。同一镜头内空间/光线连续一致，机位/景别/人物姿态/动作瞬间/道具位置随剧情推进变化但不跳换地点；不同镜头之间才可切换场景。');
    if (shotCtx) ctx.push('本镜头（第 ' + (sidx >= 0 ? sidx + 1 : 1) + '/' + (shotList.length || 1) + ' 镜）剧情背景：' + shotCtx.slice(0, 90) + '。');
    if (g.transition) ctx.push('叙事承接：' + String(g.transition).slice(0, 60) + '。');
    if (ctx.length) ctx.push('以上剧情仅用于确定环境/道具/人物状态与情绪，本图只画下方关键拍的单一瞬间，严禁把多段情节或多个场景画进同一张图。');
    const dir = [];
    if (beatSize) dir.push('景别：' + beatSize);
    if (beatCam) dir.push('运镜起幅构图：' + beatCam);
    if (beatLight) dir.push('光影：' + beatLight);
    if (g.emotion) dir.push('人物情绪（化为可见表情与姿态）：' + g.emotion);
    const lines = [
      `${style}风格视频分镜构图参考图（单张静态画面，非连续叙事）：`,
      ...ctx,
      beat ? `定格时刻：本段 ${g.start}–${g.end} 秒的关键拍 ${beat.start}–${beat.end} 秒（第 ${beats.indexOf(beat) + 1}/${beats.length} 拍），只画这一拍的瞬间构图。` : '',
      `本段剧情定格画面：${scene || dlg || shot.scene || shot.dialogue || '主体清晰、构图稳重的场景'}${emoVisible}。` + (segEnv ? `本段所处环境与道具（画面须体现该环境，景别仍按上方关键拍）：${segEnv}。` : '') + (dlgBrief ? `此刻台词要点（决定人物口型/表情/互动，画面不出现文字）：${dlgBrief}。` : '')
    ].filter(Boolean);
    if (framing) lines.push('【构图硬约束】' + framing + '。本图必须严格按此景别取景，画出动作进行中的瞬间（手部位置/视线方向/物体状态与画面描述一致），严禁退化成千篇一律的中景半身摆拍肖像。');
    lines.push('【剧情演进】这是全片第 ' + (sidx >= 0 ? sidx + 1 : 1) + ' 镜第 ' + (segIdx >= 0 ? segIdx + 1 : 1) + ' 段的定格画面，必须呈现本段独有的剧情瞬间：人物姿态/表情/视线/道具位置须体现相对上一段的推进变化（见叙事承接，同一镜头内地点/光线不变），与同镜头其它分镜图构图明显不同，严禁复用同一构图或画成静态摆拍。');
    if (dir.length) lines.push('镜头语言：' + dir.join('；') + '。');
    /* 多角色分镜图最容易把两人画成同一张脸：必须把随附定妆图按 shotCast 顺序逐一绑定到角色名，
     * 并显式要求两人外貌明显不同。视频阶段只以分镜图为视觉参考，这里一旦合并，成片必然同脸。 */
    /* 传入实际下发清单（已按图片配置上限裁剪）时，「第 N 张＝角色」只认真正下发的定妆图，避免编号与实际文件错位 */
    const hasProductRef = refPlan ? refPlan.some(it => it && it.kind === 'product') : needProduct;
    const refCast = refPlan
      ? cast.filter(c => Core.charPick(c) && refPlan.some(it => it && it.kind === 'character' && (it.role === (c.name || '') || it.url === Core.charPick(c))))
      : cast.filter(c => Core.charPick(c));
    if (refCast.length) {
      const map = refCast.map((c, i) => '第 ' + (i + 1) + ' 张＝角色「' + (c.name || '角色') + '」').join('；');
      lines.push('随附的角色定妆参考图按以下顺序一一对应：' + map + '。');
    }
    if (names.length > 1) {
      const detail = cast.filter(c => c.name && c.profile && c.profile.appearance)
        .map(c => '「' + c.name + '」：' + String(c.profile.appearance).slice(0, 46)).join('；');
      lines.push('出镜角色：' + names.join('、') + '（共 ' + names.length + ' 个不同的人）。' + (detail ? '外貌区分：' + detail + '。' : '')
        + (refCast.length
          ? '每人严格与上面对应序号的定妆参考图保持同一人（五官、年龄、发型、发色、服装各自一致）；'
          : '各人严格按角色档案外貌描述分别画出（五官、年龄、发型、发色、服装各自一致）；')
        + '角色之间必须外貌明显不同，严禁画成同一张脸、双胞胎或互换形象，严禁只画其中一人或用同一套五官/服装重复出镜。');
    } else if (names.length === 1) {
      /* 该角色无定妆图时绝不引用「第 1 张参考图」——此时第 1 张可能是产品图/阶段图，会被误当人像基准 */
      lines.push('出镜角色仅「' + names[0] + '」一人，'
        + (refCast.length
          ? '形象与随附第 1 张角色定妆参考图保持同一人（五官、年龄、发型、服装一致）'
          : '该角色尚未上传公网定妆图，请严格按角色档案外貌描述画出（五官、年龄、发型、服装一致）')
        + '；本段其他角色不要入画，画面中不要出现与「' + names[0] + '」长相相同的人。');
    }
    const missing = cast.filter(c => !Core.charPick(c) && (c.name || '角色')).map(c => c.name || '角色');
    if (missing.length && names.length !== 1) lines.push('本镜角色「' + missing.join('、') + '」尚未上传公网定妆图，请按角色档案外貌描述画出，并与已出镜角色明显区分；建议回第 3 步补齐定妆图。');
    if (process) lines.push('本镜无人出镜（允许手部与工具操作特写），画面主体为' + (Core.stageLabel(shot.stage) || '产品/工艺') + '画面。');
    if (needProduct && !knowledge && pname) lines.push('产品「' + pname + '」外观、包装、配色与' + (hasProductRef ? '产品参考图' : '产品档案描述') + '一致，产品中文字样清晰可辨。');
    /* 特写主体不靠关键词猜题材：交给关键拍画面描述决定（人物面部/手部/神情，或产品局部如标签/包装/材质细节）。
     * 旧逻辑只要「特写 + 本段提到产品」就断言产品充满画面，人物特写时与构图硬约束打架，
     * 模型两头不讨好退化成半身摆拍。改为中性指令：主体以画面描述为准、产品不强行抢主体，适配任意题材文案。 */
    if (needProduct) lines.push(/特写|CU|close-?up/i.test(beatSize)
      ? '本段为特写镜头：特写主体以关键拍画面描述为准（人物面部/手部/神情，或产品局部如标签/包装/材质细节），主体充满画面、背景大幅虚化；产品按画面描述自然出镜，不强行抢占主体。'
      : '产品按本段画面需要自然出镜即可，不强行作为画面主体，人物/动作才是本段视觉重点。');
    else lines.push('本段为纯人物/场景画面，画面中不要出现任何产品实物、容器、包装或商品元素。');
    if (knowledge) lines.push('科普演示画面与讲解内容一致，不出现商品推销元素。');
    if (refCast.length || hasProductRef) lines.push('参考图仅用于锁定人物五官长相与产品外观包装，严禁复制参考图的构图、景别、机位、背景、姿势与光影；本图必须按本段景别与关键拍动作瞬间重新构图。');
    lines.push('画面为上述关键拍的定格瞬间：严格服从本段景别与动作（是动作进行中的定格，不是摆拍肖像），主体清晰、干净不杂乱，除产品包装自带标签外无额外文字、水印、Logo。');
    return lines.join('\n');
  },
  /* AI 选角推荐（选角导演 + 角色概念设计师 skill）：基于已选选题 + 剧本人物设定 + 口播人数推荐角色阵容
   * 推荐数量与剧本说话人数一致（按剧本自动识别，不限 3 人）；按剧本说话人顺序映射，姓名与剧本一致；外貌按视觉风格适配 */
  characterRecommendPrompt(doc, excludeNames) {
    const b = doc.basics;
    const knowledge = Core.isKnowledge(doc);
    const style = b.style || '写实';
    const realistic = style === '写实';
    const people = Core.scriptPeople(doc);
    const idea = doc.idea;
    const brief = doc.script.brief;
    const parts = [];
    if (idea) parts.push(`已选选题「${idea.title}」：核心看点 ${idea.highlight || '—'}；开场钩子 ${idea.hook || '—'}；主要冲突 ${idea.conflict || '—'}；结尾回报 ${idea.ending || '—'}。`);
    if (brief) {
      if (brief.logline) parts.push('故事简介：' + brief.logline);
      if (Array.isArray(brief.characters) && brief.characters.length) parts.push('剧本人物设定（含主角/配角标注，主角优先保证形象辨识度与出镜比重）：' + brief.characters.map(c => `${c.name}${c.role ? '【' + c.role + '】' : ''}（${c.desc || ''}）`).join('；'));
      if (Array.isArray(brief.scenes) && brief.scenes.length) parts.push('场景设定：' + brief.scenes.join('；'));
    }
    const context = parts.length ? parts.join('\n') : '（未提供选题与人物设定，请根据产品、卖点与题材合理设计）';
    const mapReq = people > 1
      ? `剧本已用真实姓名标注说话人，请按剧本说话人出场顺序输出对应角色，姓名必须与剧本一致（剧本人物设定已给出姓名时严格沿用，不得改名）；若剧本仍用 角色A/角色B 等旧字母标注，按 A/B/C… 字母顺序对应并取真实姓名（男性取男性化名字、女性取女性化名字，符合年龄身份）。`
      : `剧本为单人口播，只推荐 1 个出镜${knowledge ? '科普讲解人' : '主播'}角色，姓名与剧本一致。`;
    const styleReq = realistic
      ? '真人写实电影风格，真实人体比例，普通真实人物，避免夸张造型与奇装异服。'
      : Core.stylePrompt(style) + '角色设定，严格遵循该风格的设计语言（允许非人类角色），视觉识别特征鲜明。';
    const exclude = (Array.isArray(excludeNames) ? excludeNames : []).map(s => String(s || '').trim()).filter(Boolean);
    const excludeReq = exclude.length
      ? '\n8. 已有候选角色：' + exclude.join('、') + '。本批必须推荐全新角色，姓名严禁与已有候选重复；并在身份定位、年龄段、气质路线、造型风格上与已有候选明显差异化，提供不同路线的选角方案供挑选。'
      : '';
    /* 音色不再把全量清单拼进提示词（库可达 500 个，会撑爆上下文并诱发错配/截断）：
     * 改为让 AI 显式输出角色 gender/age，voiceType 留空，由本地「硬筛+软排+全局去重+小清单 AI 精排」自动匹配 */
    const voiceReq = '\n7. 每个角色必须显式输出 gender（只能是"男"或"女"）与 age（年龄或年龄段，如"28岁"/"中年"/"60岁左右"，须与 details 中「年龄：…岁」一致），供系统按性别+年龄自动匹配音色库。voiceType 一律留空（由系统自动匹配，不要自己挑音色）。voice 为 40-80 字音色明细（年龄段/音质/语速/语气/呼吸感），必须与角色年龄、性别、身份、性格匹配；多角色之间音色气质必须明显区分（性别/年龄/音质），避免同框串音。';
    const infoLine = knowledge
      ? `科普主题：${b.topic || '待定'}；核心知识点：${b.sellingPoints || '未提供'}；目标用户：${b.audience || '大众科普受众'}；账号定位：${b.positioning || '垂直科普知识账号'}`
      : `产品：${b.productName || doc.product.name || '待定'}；卖点：${b.sellingPoints || '未提供'}；题材：${b.topic || '带货短视频'}；目标用户：${b.audience || '大众带货受众'}；账号定位：${b.positioning || '垂直带货账号'}`;
    return `你是一名资深影视选角导演和 AI 角色概念设计师。请根据以下${knowledge ? '科普' : '带货'}短视频的选题与剧本，推荐最适合出镜的角色阵容，供后续生成三视图定妆图与 AI 视频使用。
【项目信息】${infoLine}；时长：${b.durationTarget || 30} 秒；视觉风格：${Core.stylePrompt(style)}。
【剧情上下文】\n${context}
【推荐要求】
1. 推荐 ${people} 个角色。${mapReq}每个候选必须带 slot 字段：对应剧本说话人出场顺序的字母（第1位=A、第2位=B，依此类推），单人口播固定 "A"；同一批内每个角色位各一个候选。
2. 外貌必须具体、可视化、可稳定生成三视图：年龄段、发型发色、五官脸型、身高体型。details 必须按固定 7 项输出，中文分号分隔，顺序固定：身份：…；年龄：…岁；身高体型：…cm体型；发型：…；面部特征：…；服装：…；鞋子及配饰：…。每项 8-18 字抓重点（具体颜色/款式/材质），合计≤120 字，不写长篇小作文。details 是单个字符串值：7 项全部写在同一对英文双引号内，项名后只用中文冒号，字符串内严禁出现英文双引号或 "键":"值" 结构。示例：身份：美妆店店长；年龄：26岁；身高体型：165cm匀称；发型：棕色齐耳短发；面部特征：圆脸杏眼、肤色白皙；服装：亮黄色卫衣+白色T恤；鞋子及配饰：白色板鞋、圆框眼镜。
3. ${styleReq}
4. 多个角色之间外形差异明显（发型、服装颜色区分），避免同框混淆；性格气质与台词风格匹配。
5. 每个角色说明推荐理由：为什么适合该选题、目标用户与${knowledge ? '科普讲解的可信度、专业感与亲和力' : '带货转化'}。
6. 避免广告法极限词与医疗功效宣称。${voiceReq}${excludeReq}
只输出紧凑单行 JSON 数组（不要缩进换行、不要代码块标记），${people} 个元素，格式 [{"name":"角色姓名","slot":"A","gender":"男","age":"28岁","role":"身份定位","appearance":"外貌描述","personality":"性格气质","details":"身份：…；年龄：…岁；身高体型：…；发型：…；面部特征：…；服装：…；鞋子及配饰：…","voiceType":"","voice":"音色明细提示词","reason":"推荐理由"}]。字段字数上限：name≤8字、gender≤2字、age≤8字、role≤15字、appearance≤80字、personality≤20字、details≤120字、voice≤80字、reason≤40字；voiceType 必须留空。不要其他文字。
剧本正文：\n${(doc.script.text || '（暂无剧本正文，按选题与项目信息设计）').slice(0, 2000)}`;
  },
  /* 音色小清单 AI 精排：本地已按性别+年龄硬筛、气质软排、全局去重给出每角色 top 候选，
   * 这里只让 AI 在极小清单里精选 1 个（按名称），避免把 500 个音色全塞进上下文。
   * matches 为 Core.matchVoicesForRecos 结果，仅取有候选的角色参与精排。 */
  voiceRerankPrompt(matches) {
    const rows = (Array.isArray(matches) ? matches : []).filter(m => m && m.reco && (m.candidates || []).length);
    const blocks = rows.map((m, i) => {
      const r = m.reco;
      const persona = [r.gender || m.gender, r.age || m.ageText, r.role, r.personality].map(s => String(s || '').trim()).filter(Boolean).join('，');
      const voiceWant = String(r.voice || '').trim().slice(0, 80);
      const opts = m.candidates.map((c, j) => {
        const v = c.voice;
        const hint = [v.gender, v.age, v.role, v.intro].map(s => String(s || '').trim()).filter(Boolean).join('，');
        const sum = hint.length > 40 ? hint.slice(0, 40) + '…' : hint;
        return `  ${j + 1}. ${v.name}${sum ? '（' + sum + '）' : ''}`;
      }).join('\n');
      return `角色${i + 1}「${r.name}」：${persona}。期望声线：${voiceWant || '—'}\n候选音色（只能从中选一个名称）：\n${opts}`;
    }).join('\n\n');
    return `你是影视配音选角导演。下面每个角色已由系统按性别、年龄硬性筛过，并给出气质最贴近的少量候选音色。请为每个角色从其候选清单中精选最贴合其身份、性格与期望声线的 1 个音色，只填候选中的音色名称（原样照抄，含「3.0」等后缀）。不同角色尽量选不同音色，避免同框串音。\n\n${blocks}\n\n只输出紧凑单行 JSON 数组，每个角色一个元素，格式 [{"name":"角色姓名","voiceType":"候选中的音色名称","reason":"≤20字理由"}]。name 必须与上面角色姓名一致，voiceType 必须是该角色候选清单里的名称。不要其他文字。`;
  },
  /* 第六步：单段视频叙事提示词（与第五步分镜编排段 / 第七步分镜图一一对应）
   * 口播/旁白台词按 1–2 秒画面节拍逐拍归属（段级 dialogue 为各拍汇总）；每拍写时间轴、画面描述、该拍台词、景别、机位/运镜、光影；
   * 由第六步逐段编辑，聚合时作为【分镜序列】注入 shotVideoPrompt；台词只随逐拍下发，段级行只点名说话人。 */
  segmentVideoPrompt(doc, shot, seg, idx) {
    const g = seg || {};
    const cast = Core.shotCast(doc, shot);
    const charVoice = !Core.isProcess(doc) && (doc.characters || []).length > 0;
    const dlg = String(g.dialogue || '').trim();
    const beats = Core.beatsOf(g);
    const lines = Core.parseDialogue(doc, dlg);
    const marked = lines.filter(x => x.who);
    const speakers = [...new Set(marked.map(x => x.who))];
    const multiSpeaker = speakers.length > 1;
    /* 段级说话人：本段台词明确标了「角色名：」时只归属该角色；未标注才退到
     * 唯一出场角色 / 镜头主说话人，避免写出「台词由『妈妈』说出：女儿：真香！」这类自相矛盾提示词。 */
    const segSpeakerNm = speakers.length === 1 ? speakers[0]
      : cast.length === 1 ? String(cast[0].name || '角色').trim()
        : Core.speakerName(doc, shot);
    /* 台词只按 1–2 秒节拍逐拍下发：段级行只点名说话人，不写整段正文，避免与逐拍台词重复 */
    let speak;
    if (!dlg) speak = '无口播';
    else if (!charVoice) speak = '旁白台词按下方画面节拍逐拍给出';
    else if (multiSpeaker) speak = '本段多人轮流对白：' + speakers.join('、') + '，台词按下方画面节拍逐拍给出（切换说话人时声线同步切换，非当前说话人只做聆听与反应、不张嘴）';
    else speak = '台词由「' + segSpeakerNm + '」' + (cast.length ? '说出' : '画外说出（本镜不出镜）') + '，按下方画面节拍逐拍给出';
    const dir = [];
    if (g.shotSize) dir.push('段总览景别：' + g.shotSize);
    if (g.camera) dir.push('段总览运镜：' + g.camera);
    if (g.lighting) dir.push('光影：' + this.lightForScene(g.lighting, [g.scene, shot.scene].join(' ')));
    const dirTxt = dir.length ? dir.join('；') : '中景平视，镜头稳定';
    const emo = g.emotion ? '；台词情绪：' + g.emotion : '';
    const amb = g.ambient ? '；环境音：' + g.ambient + '（音量低于人声）' : '';
    const trans = g.transition ? '；承接：' + g.transition : '';
    /* 段级出镜角色（与第 7 步分镜图 segCast / @图片N 说明同一口径）：
     * 之前【分镜序列】只给整镜角色名单，模型在「只画了妈妈」的单人段容易补出女儿或把两人合并成同脸。
     * 写进「段台词：」行，长度保护的各级别都不删台词行。 */
    const segCast = Core.isProcess(doc) ? [] : Core.segCast(doc, shot, g);
    const castLine = Core.isProcess(doc) ? ''
      : (segCast.length ? '；本段仅出镜：' + segCast.map(c => c.name || '角色').join('、') + '，其他角色不要入画'
        : '；本段无人出镜');
    /* 逐拍台词：「角色名：」标注随拍下发，模型按时间窗知道哪一秒谁说什么；无台词的拍不写 */
    const beatDlg = b => {
      const d = String(b.dialogue || '').trim();
      if (!d) return '';
      if (!charVoice) return '｜旁白：' + d;
      return Core.parseDialogue(doc, d).map(x => '｜「' + (x.who || segSpeakerNm) + '」台词：' + x.text).join('');
    };
    const beatLines = beats.map(b => {
      const parts = [];
      if (b.shotSize) parts.push('景别：' + b.shotSize);
      if (b.camera) parts.push('机位/运镜：' + b.camera);
      if (b.lighting) parts.push('光影：' + this.lightForScene(b.lighting, [b.scene, g.scene, shot.scene].join(' ')));
      return `· ${b.start}–${b.end}秒：${String(b.scene || '').trim() || '—'}` + beatDlg(b) + (parts.length ? '｜' + parts.join('；') : '') + (b.key ? '（关键帧）' : '');
    }).join('\n');
    const fastBeat = beats.some(b => (Number(b.end) || 0) - (Number(b.start) || 0) < 1);
    const beatDurTxt = fastBeat ? '换人密集快拍，每拍可不足 1 秒，时长按时间标记' : '每拍 1–2 秒';
    return `第${(Number(idx) || 0) + 1}段（${g.start}–${g.end}秒，共 ${beats.length} 个画面节拍）：${String(g.scene || '').trim() || '—'}。${dirTxt}。\n段台词：${speak}${castLine}${emo}${amb}${trans}。\n画面节拍（${beatDurTxt}，台词按拍归属，连续推进不硬切）：\n${beatLines}`;
  },
  /* 聚合视图：按段提示词组装为完整镜头提示词（视频生成仍 1 镜头 1 条）。无段或段为空时回退到模板自动生成。 */
  assembleShotPrompt(doc, shot, useAtRefs) {
    const segs = Array.isArray(shot.segments) ? shot.segments.filter(g => g) : [];
    if (!segs.length) return this.shotVideoPrompt(doc, shot, useAtRefs);
    const texts = Array.isArray(shot.prompt && shot.prompt.segs) ? shot.prompt.segs.map(x => x && String(x.text || '').trim()) : [];
    return this.shotVideoPrompt(doc, shot, useAtRefs, texts);
  },
  /* 模块五：AI 视频生成提示词转换（顶级 AI 视频提示词架构师 skill）
   * 视频阶段参考图唯一口径 Core.videoRefPlan：只带本镜分镜图（分镜图已含角色长相 / 产品外观），@图片N 与实际下发严格一致；
   * 不再重复下发角色定妆图 / 产品主参考；超模型图片上限时按「含角色出镜优先」自动裁剪
   * 导演分镜字段（景别/运镜/光影/转场）自动融入；一镜一核心动作；含负面约束；商品过程模式无人出镜（允许手部操作）
   * overrideSegTexts: 第六步按段编辑后的段提示词数组；传入时【分镜序列】用它注入（空段仍回退模板），保证用户编辑生效。 */
  shotVideoPrompt(doc, shot, useAtRefs, overrideSegTexts) {
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const cast = Core.shotCast(doc, shot);
    /* 用全部出场角色名（不只限已上传定妆图的）：否则第二个角色缺定妆图时会被提示词完全漏掉，
     * 成片容易把两个角色画成同一个 */
    const namedCast = cast.filter(c => c && String(c.name || '').trim());
    const names = namedCast.map(c => String(c.name).trim());
    const n = names.length;
    const pname = doc.product.name || doc.basics.productName;
    let prefix = '';
    if (useAtRefs) {
      prefix = Core.videoRefPlan(doc, shot, Core.videoRefLimit(doc, shot)).map((it, i) => '@图片' + (i + 1) + ' 是' + it.label).join('，') + '。\n';
    }
    const stageName = process ? Core.stageLabel(shot.stage) : '';
    const noFront = namedCast.filter(c => !Core.charPick(c)).map(c => '「' + c.name + '」' + (c.profile && c.profile.appearance ? '（' + String(c.profile.appearance).slice(0, 40) + '）' : '（按角色档案外貌）'));
    const charDesc = process
      ? '本镜无人出镜（允许手部操作特写），画面主体为' + (stageName ? stageName + '画面' : '产品/工艺画面')
      : n > 1
        ? names.map(nm => `角色「${nm}」的五官、年龄、发型、服装各自与分镜构图参考中对应人物保持一致`).join('；')
          + '；' + names.join('、') + '是外貌明显不同的多个人，严禁画成同一张脸/双胞胎或共用同一套五官服装'
          + (noFront.length ? '；其中 ' + noFront.join('、') + ' 未上传定妆图，按档案描述与其他角色明显区分' : '')
        : n === 1
          ? `角色「${names[0]}」形象、五官、发型、服装与分镜构图参考中的人物保持一致`
            + (noFront.length ? '（未上传定妆图，按角色档案外貌描述）' : '')
          : `本镜无角色出镜（${knowledge ? '科普主体/演示空镜画面' : '产品/空镜画面'}）`;
    const castReq = n > 1 ? `本镜仅出场角色：${names.join('、')}（${n} 个不同的人，各自的年龄/脸型/发型/服装按角色档案与分镜构图参考严格区分，不得合并成同一人），其他角色不要入画。` : n === 1 ? `本镜仅角色「${names[0]}」出镜。` : '';
    const segs = Array.isArray(shot.segments) ? shot.segments.filter(g => g) : [];
    const speakerNm = Core.speakerName(doc, shot);
    const charVoice = !process && (doc.characters || []).length > 0;
    /* 有分镜编排→按时间轴汇总成一条连续片段提示词；无→退化为单镜头（兼容旧数据） */
    let contentSection, dirSection, transLine;
    if (segs.length) {
      const segLines = segs.map((g, i) => {
        // 第六步按段编辑的文本优先（空段回退模板自动生成的 1–2 秒逐拍叙事）
        const ov = Array.isArray(overrideSegTexts) ? String(overrideSegTexts[i] || '').trim() : '';
        return ov || this.segmentVideoPrompt(doc, shot, g, i);
      }).join('\n');
      const beatTotal = segs.reduce((a, g) => a + Core.beatsOf(g).length, 0);
      /* 有分镜编排时，整镜角色名单只作身份约束，实际谁入画以逐段标注为准 */
      const segCastHint = n > 1 ? '各段只出现【分镜序列】里该段标注的出镜人物，未在该段标注的人物不要入画；' : '';
      contentSection = `【分镜序列】本镜头是一段连续生成的视频（一镜到底内的多段调度），共 ${segs.length} 段分镜编排${beatTotal ? `、${beatTotal} 个 1–2 秒画面节拍` : ''}，按以下时间轴连续推进；段内按 1–2 秒逐拍执行画面描述、景别与机位/运镜，拍间与段间用镜头内运镜/人物调度/焦点转移自然衔接，除非必要不硬切、不重置机位与灯位：\n${segLines}\n${castReq}${segCastHint}情绪写成可见动作（眼神落点/呼吸起伏/停顿/姿态变化/物件交互），不用抽象心理描写。`;
      dirSection = '【镜头设计】术语用中文名称（英文）+具体执行；逐拍写明景别、机位与运镜起幅、运动路径与速度、落幅，固定镜头写明主体与观察目的；1–2 秒节拍之间动作连续、不复位起手。整段保持人物/产品/空间/光线连续一致，动作有起点、方向、过程与结束状态。';
      transLine = '结尾画面保持稳定构图，为下一镜头预留衔接状态。';
    } else {
      const dlgLines = Core.parseDialogue(doc, shot.dialogue);
      const dlgMarked = dlgLines.filter(x => x.who);
      const dlgMulti = dlgMarked.length > 1;
      const dlgSpeakerNm = dlgMarked.length === 1 ? dlgMarked[0].who : speakerNm;
      const dlgPure = dlgLines.map(x => x.text).join('\n');
      const speakReq = shot.dialogue
        ? (charVoice
          ? (dlgMulti
            ? '多人轮流对白：' + dlgLines.map(x => x.who ? '「' + x.who + '」说：' + x.text : x.text).join('；')
              + '。各角色按各自年龄与声线分别开口，切换说话人时声线同步切换，非当前说话人只做聆听与反应、不张嘴。'
            : `口播台词由「${dlgSpeakerNm}」${cast.length ? '说出' : '画外说出（本镜不出镜）'}：${dlgPure}。`)
          : `旁白口播：${dlgPure}。`)
        : '本镜无口播。';
      const dir = [];
      if (shot.shotSize) dir.push('景别：' + shot.shotSize);
      if (shot.camera) dir.push('机位与运镜：' + shot.camera);
      if (shot.lighting) dir.push('光影：' + shot.lighting);
      const dirLine = dir.length ? dir.join('；') + '。' : '景别与运镜：中景平视，镜头稳定，缓慢推近主体。';
      contentSection = `【画面内容】${shot.scene || dlgPure}。${speakReq}${castReq}情绪写成可见动作（眼神落点/呼吸起伏/停顿/姿态变化/物件交互），不用抽象心理描写。`;
      dirSection = `【镜头设计】${dirLine}术语用中文名称（英文）+具体执行；运镜写明起幅、运动路径与速度、落幅，固定镜头写明主体与观察目的。一个镜头只表达一个核心动作，动作有起点、方向、过程与结束状态。`;
      transLine = shot.transition ? '转场衔接：' + shot.transition + '，结尾画面为下一镜头预留衔接状态。' : '结尾画面保持稳定构图，为下一镜头预留衔接状态。';
    }
    const consLine = process
      ? charDesc + '，成品「' + pname + '」外观、包装与分镜构图参考中的产品保持一致。'
      : knowledge
        ? charDesc + '，科普演示对象与讲解内容一致，不出现商品推销画面。'
        : charDesc + '，产品「' + pname + '」外观、包装与分镜构图参考中的产品保持一致。';
    const negHead = process
      ? '负面约束：禁止完整人物出镜与人脸特写（手部操作除外）；禁止产品外观/包装/配色/Logo漂移；禁止手部畸形、多余手指、动作瞬移断裂、穿模、物体无故消失；'
      : '负面约束：禁止人物变脸、五官漂移、年龄/发型/服装变化' + (n > 1 ? '；禁止同镜多角色合并为同一张脸、变成双胞胎或互换角色形象' : '') + '；禁止肢体畸形、多余手指、动作瞬移断裂、穿模、物体无故消失；';
    const neg = negHead + '禁止背景闪烁、空间结构变化、道具位置无故改变、光线方向突变；禁止无意义镜头抖动、突然变焦、无目的环绕；' + (process ? '手部/工具与物体接触合理' : '人物与物体接触合理') + '，运动符合重力与惯性。音频负面约束：禁止' + VOICE_NEG + '。';
    const chars = Core.speechChars(shot.dialogue, doc);
    const paceLine = chars ? `本镜台词共 ${chars} 字，须在固定 ${shot.duration} 秒、按画面时间标记完整说完：台词原文与说话人不得删改、不跳句，语速可随情绪加快，动作与落幅安排在台词之外的时间，不让台词拖出本镜时长。` : '';
    const sidx = doc.shots.findIndex(x => x.id === shot.id);
    const prev = sidx > 0 ? doc.shots[sidx - 1] : null;
    const prevLine = prev ? '开场承接上一镜末态（位置/朝向/持物/动作阶段/持续声音），不重复已完成动作、不复位；' : '';
    const voice = Core.shotVoicePrompt(doc, shot);
    const soundLine = voice
      ? '【声音设计】' + voice
      : '【声音设计】本镜无口播：' + SFX_BASE + '；' + Core.shotMusicPrompt(doc, shot) + '；环境音（' + Core.ambientFor(shot) + '）真实持续、清晰可辨；音量层次：配乐＞动作音效＞环境音，无人声。';
    const bindLine = Core.voiceBindingLine(doc, shot);
    return `${prefix}${Core.stylePrompt(doc.basics.style)}风格${process ? '过程展示带货' : knowledge ? '科普流量' : '带货'}短视频镜头，时长 ${shot.duration} 秒，画幅 ${doc.basics.ratio}。
${contentSection}${paceLine}
${process ? '【产品与过程一致性】' : knowledge ? '【人物与科普画面一致性】' : '【人物与产品一致性】'}${consLine}
${dirSection}
【起始与结束】${prevLine}${process ? '起始画面主体位置与状态明确' : '起始画面人物位置与姿势明确'}；${transLine}
${soundLine}${bindLine ? '\n' + bindLine : ''}
【画面质感】光源位置/方向/色温随空间固定，切换机位不重置灯位与影子，低照度写明真实光源与可见范围、不凭空补光；材质细节真实，景深自然，底部留出字幕安全区，画面无文字水印。
${neg}`;
  },
  /* 模块五：单镜头提示词 AI 优化（架构师角色，保留 @图片N/@音频N 引用与一致性锚点；商品过程模式禁止加入人物） */
  promptOptimizePrompt(doc, shot, base) {
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const pname = doc.product.name || doc.basics.productName;
    /* 用全部出场角色名（不只限已上传定妆图的），否则第二角色缺定妆图时优化提示词会漏掉他、也不加防同脸约束 */
    const castNames = Core.shotCast(doc, shot).filter(c => c && String(c.name || '').trim()).map(c => String(c.name).trim());
    const allNames = castNames.length ? castNames : (doc.characters || []).map(c => String(c.name || '').trim()).filter(Boolean);
    const charNames = (allNames.length ? allNames : [(doc.character && doc.character.name) || '主播']).map(n => '「' + n + '」').join('、');
    const idx = doc.shots.findIndex(x => x.id === shot.id);
    const next = doc.shots[idx + 1];
    const contReq = next ? '结尾为下一镜头（' + String(next.scene || next.dialogue || '').slice(0, 30) + '）预留衔接状态。' : '结尾画面保持稳定，便于收尾。';
    const actionDesc = process ? '起始画面/工艺动作（手部操作）起点方向过程与结束' : '起始画面/人物动作起点方向过程与结束';
    const keepReq = process
      ? `保留产品名「${pname}」与 @图片N / @音频N 引用标记（如有），保留字幕安全区与无水印要求；本镜无人出镜（允许手部操作特写），不要加入人物角色与人脸特写。`
      : knowledge
        ? `保留角色名 ${charNames}，保留 @图片N / @音频N 引用标记（如有），保留字幕安全区与无水印要求；不要加入商品推销、带货话术与品牌植入。`
        : `保留角色名 ${charNames}与产品名「${pname}」，保留 @图片N / @音频N 引用标记（如有），保留字幕安全区与无水印要求。`;
    const multiChar = !process && castNames.length > 1;
    const negReq = process
      ? '加入负面约束：禁止完整人物出镜与人脸特写（手部操作除外）、产品外观/包装/配色/Logo漂移、手部畸形/多余手指/动作瞬移断裂/穿模、背景闪烁/空间结构变化/道具位置无故改变/光线突变、无意义抖动/突然变焦/无目的环绕；运动符合物理逻辑。'
      : '加入负面约束：禁止人物变脸/五官漂移/年龄发型服装变化' + (multiChar ? '/同镜多角色合并成同一张脸或双胞胎' : '') + '、肢体畸形/多余手指/动作瞬移断裂/穿模、背景闪烁/空间结构变化/道具位置无故改变/光线突变、无意义抖动/突然变焦/无目的环绕；运动符合物理逻辑。';
    const chars = Core.speechChars(shot.dialogue, doc);
    const lockLine = `【时长与台词锁定】本镜时长固定 ${shot.duration} 秒，台词原文与说话人不得增删改写；${chars ? `台词 ${chars} 字（不含标点）按≤6字/秒含句读停顿至少需 ${(chars / 6).toFixed(1)} 秒，动作与运镜安排在剩余时间内，不为凑时长快放台词；` : ''}不引入新剧情、新角色、新道具。`;
    return `你是顶级AI视频提示词架构师和电影级视觉设计师。请把以下${knowledge ? '科普' : '带货'}镜头提示词优化为可直接用于AI视频生成模型的专业提示词。
${CINE_TERMS}
${CINE_RULES}
要求：画面具体（${actionDesc}/运镜景别机位/光影色彩材质景深/结束画面）；一个镜头只表达一个核心动作，复杂动作建议拆分；不用抽象情绪代替具体动作；${contReq}
${lockLine}
${keepReq}
保留【声音设计】段原文（音色/情绪/环境音/动作音效/配乐/音量层次/负面词），不要改写或删除其中的配音、音效与配乐提示词；保留【声线绑定】行与【分镜序列】各段的「本段仅出镜：…」标注原文，不得删改、合并或新增出镜角色与说话人。
${negReq}
中文输出，直接给提示词正文不要解释。

${base}`;
  },
  /* 第六步：单段视频叙事提示词 AI 优化（只优化这一段，保持"第N段（x–y秒）"结构、台词原文与说话人不变） */
  segmentPromptOptimizePrompt(doc, shot, seg, idx, base) {
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const g = seg || {};
    const dlg = String(g.dialogue || '').trim();
    const chars = Core.speechChars(dlg, doc);
    const dur = (Number(g.end) || 0) - (Number(g.start) || 0);
    const lockLine = dlg
      ? `台词原文与说话人不得增删改写；台词 ${chars} 字须在本段 ${dur} 秒内按拍点时间标记完整说完，语速可随情绪加快，动作与运镜安排在台词之外的时间，不让台词拖出段时间轴。`
      : `本段无口播，动作与运镜在 ${dur} 秒内完成，节奏稳。`;
    const beats = Core.beatsOf(g);
    const beatLineReq = `本段已拆成 ${beats.length} 个画面节拍（${beats.map(b => b.start + '–' + b.end + '秒').join('、')}），必须逐拍保留「· x–y秒：」时间标记、画面描述、该拍台词、景别、机位/运镜与光影，逐拍细化动作起点→过程→落幅与拍间承接；严禁把多个节拍合并成一句整段画面描述。`;
    const dlgLock = '台词已按拍归属：逐拍保留「｜「角色名」台词：…」/「｜旁白：…」的台词原文与说话人标注，不得增删改写、合并或挪拍；段级「段台词：」行只点名说话人，不要回填整段台词。';
    return `你是顶级AI视频提示词架构师。请优化以下短视频"单段"叙事提示词，使其更适合AI视频生成。
要求：
1. 严格保留开头"第${Number(idx || 0) + 1}段（${g.start}–${g.end}秒"的段号与时间轴标记，以及每条「· x–y秒：」的拍点时间轴，不要改动时间数字。
2. ${lockLine}
3. ${beatLineReq}${dlgLock}画面具体：主体、动作起点方向过程与结束状态、景别、机位/运镜（起幅/路径/落幅）、光影、材质；情绪写成可见动作，不用抽象心理描写。
4. 拍间与段间用镜头内运镜/人物调度/焦点转移自然衔接，不硬切、不重置机位灯位；结尾为下一段预留衔接状态；段内已有的情绪、环境音与配乐标注保留不改写；「段台词：」行里的「本段仅出镜：…」标注必须原样保留，不得删改、合并或新增出镜角色。
5. ${process ? '本镜无人出镜允许手部操作特写，禁止人脸特写与产品外观/配色/Logo漂移。' : knowledge ? '不加入商品推销与品牌植入，科普演示画面与讲解一致。' : '保持人物五官/发型/服装一致，产品外观与参考图一致。'}
6. 中文输出，直接给这一段提示词正文，不要解释、不要额外标题；保留原有逐拍「· x–y秒：」行。

${base}`;
  },
  /* 第七步：抖音运营优化（标题 / 封面 / 发布文案 / 评论互动 / 系列方向） */
  operationPrompt(doc) {
    const b = doc.basics;
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const ideaLine = doc.idea ? '已选选题：' + doc.idea.title + '（看点：' + (doc.idea.highlight || '—') + '）。' : '';
    const shotLine = doc.shots.length ? '共 ' + doc.shots.length + ' 个镜头，总时长约 ' + doc.shots.reduce((a, s) => a + Number(s.duration || 0), 0) + ' 秒。' : '';
    const modeLine = '；视频模式：' + Core.modeLabel(doc) + (process ? '（无人出镜，原材料→制作过程→成品全流程展示，纯旁白）' : knowledge ? '（角色出镜讲科普，不卖货，目标完播互动涨粉）' : '');
    const seriesReq = process ? '系列方向可延续本产品的工艺揭秘 / 源头溯源 / 质检对比路线' : knowledge ? '系列方向可延续本讲解人设与本主题的系列知识点（误区纠正 / 冷知识 / 原理拆解）' : '系列方向可延续本视频人设与冲突';
    const infoLine = knowledge
      ? `科普主题：${b.topic || '待定'}；目标用户：${b.audience || '大众科普受众'}；账号定位：${b.positioning || '垂直科普知识账号'}`
      : `产品：${b.productName || doc.product.name || '待定'}；目标用户：${b.audience || '大众带货受众'}；账号定位：${b.positioning || '垂直带货账号'}`;
    return `你是资深抖音运营操盘手。请为以下${knowledge ? '科普' : '带货'}短视频设计发布运营方案，符合抖音观看与互动习惯。
【视频信息】${infoLine}；平台：${b.platform}；风格：${Core.stylePrompt(b.style)}；时长：${b.durationTarget} 秒${modeLine}。${ideaLine}${shotLine}
剧本梗概：${(doc.script.text || '').slice(0, 300)}
要求：标题≤20字、有钩子不标题党${knowledge ? '、不夸大知识结论' : ''}；封面文案≤12字、大字报式一眼可读；发布文案口语化、含3-5个相关话题标签；评论互动问题能引发站队或分享经历${knowledge ? '（如「你还知道哪些类似误区」）' : ''}；${seriesReq}。
只输出 JSON 对象，格式 {"title":"视频标题","coverText":"封面文案","postText":"发布文案（含话题标签）","commentQuestion":"评论区置顶互动问题","seriesIdeas":["后续系列方向1","方向2","方向3"]}，不要其他文字。`;
  },
  /* 第八步：质量审核（导演 / AI视频生成 / 抖音运营三视角，问题必须带修改方案；商品过程模式审查产品与阶段一致性） */
  auditPrompt(doc) {
    const process = Core.isProcess(doc);
    const knowledge = Core.isKnowledge(doc);
    const shotsSummary = doc.shots.map(s => `${s.id}（${s.duration}s${process ? '，阶段：' + (Core.stageLabel(s.stage) || '成品展示') : ''}）台词：${(s.dialogue || '无').slice(0, 30)}；画面：${(s.scene || '无').slice(0, 40)}；景别：${s.shotSize || '未填'}；运镜：${s.camera || '未填'}；转场：${s.transition || '未填'}；提示词${s.prompt.status === 'confirmed' ? '已确认' : '未确认'}；视频${s.video.status === 'success' ? '已生成' : '未生成'}；评审${s.review.result}`).join('\n');
    const opLine = doc.operation ? '运营方案：标题「' + doc.operation.title + '」，封面「' + doc.operation.coverText + '」。' : '运营方案：尚未生成。';
    const modeLine = '；视频模式：' + Core.modeLabel(doc) + (process ? '（无人出镜，允许手部操作，纯旁白）' : knowledge ? '（角色出镜讲科普，不卖货）' : '');
    const aiView = process ? '单镜头动作复杂度/产品与阶段一致性风险（成品外观漂移、工艺画面与阶段不符、违规真人出镜）/提示词可执行性/时长与语速匹配/运镜起幅落幅可执行性/光源灯位连续性' : knowledge ? '单镜头动作复杂度/人物一致性风险/科普演示画面与讲解内容一致性/提示词可执行性/时长与语速匹配/运镜起幅落幅可执行性/光源灯位连续性' : '单镜头动作复杂度/人物一致性风险/提示词可执行性/时长与语速匹配/运镜起幅落幅可执行性/光源灯位连续性';
    const infoLine = knowledge ? '科普主题：' + (doc.basics.topic || '待定') : '产品：' + (doc.basics.productName || doc.product.name || '待定');
    const dirExtra = process ? '/原材料→制作过程→成品链路完整性' : knowledge ? '/知识点准确性与讲解逻辑（不编造事实数据）' : '';
    return `你是短视频质量审核专家。请从导演、AI视频生成、抖音运营三个角度分别检查以下项目，发现问题必须给出具体修改方案。
【项目信息】${infoLine}；时长目标 ${doc.basics.durationTarget} 秒；风格 ${Core.stylePrompt(doc.basics.style)}；合规扫描：${doc.script.compliance.result}${modeLine}。
【剧本】${(doc.script.text || '').slice(0, 400)}
【分镜与生成状态】
${shotsSummary || '暂无镜头'}
【运营】${opLine}
检查要点：导演角度（故事逻辑/节奏/镜头语言/情绪高潮/轴线与连续性${dirExtra}）；AI生成角度（${aiView}）；运营角度（标题封面吸引力/完播与互动设计/系列化潜力${knowledge ? '/知识获得感与关注转化' : ''}）。
只输出 JSON 对象，格式 {"director":[{"issue":"问题","fix":"修改方案"}],"ai":[{"issue":"问题","fix":"修改方案"}],"operation":[{"issue":"问题","fix":"修改方案"}],"summary":"总体结论与优先处理项"}，不要其他文字。`;
  }
};
