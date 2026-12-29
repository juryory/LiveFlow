# LiveFlow

## NUC9 服务器版（Linux x86-64）

服务器版使用云端语音识别，保留 AI 智能打点、文案生成和网页字幕精校。无需 Whisper、CUDA 或 Premiere。下文涉及本地识别、工程导出和视频拆条的内容仅适用于桌面版。

1. 在已安装 Docker Compose 和 BuildKit 的主机上执行 `docker compose up -d --build`。镜像会下载并校验 DeepFilterNet 0.5.6，在构建时用一秒测试音频验证降噪。数据保存在命名卷 `liveflow-data` 中，更新时请保留该卷。
2. 在主机执行 `curl -fsS http://127.0.0.1:3000/health` 检查服务。使用 `docker compose exec liveflow cat /var/lib/liveflow/data/initial-admin-password.txt` 读取首次设置密码，登录系统设置后修改密码。
3. 默认仅监听主机回环地址。推荐通过带认证的 HTTPS 反向代理访问整个应用，按实际代理层数设置 `LIVEFLOW_TRUST_PROXY`。如仅在可信隔离局域网直连，可在根目录 `.env` 设置 `LIVEFLOW_BIND_IP` 为 NUC9 的内网地址，按需设置 `LIVEFLOW_PORT`，再执行 `docker compose up -d`。设置密码只保护设置，工作区和素材由访问者共享，请勿直接暴露公网。
   - **云盘免登录**。服务器版默认允许通过内网 IP（10.x、172.16–31.x、192.168.x）或本机地址直接访问云盘。能直连的内网设备均可查看、上传、分享和删除文件。系统设置仍需密码。请仅在可信网络启用，禁止公网端口转发。
   - 在根目录 `.env` 设置 `LIVEFLOW_DRIVE_LAN_ORIGIN=off` 可恢复云盘登录。使用内网主机名或需限定唯一入口时，填写完整地址，例如 `LIVEFLOW_DRIVE_LAN_ORIGIN=http://nas.local:3100`。修改后运行 `docker compose up -d`。配置可信代理后不再自动识别内网入口，带转发头的请求仍须登录。
4. 配置腾讯云 COS、语音识别及文本模型。阿里云识别也需要 COS。新建「直播工作流 · 基础节点版」，默认腾讯云识别，长图默认关闭。若需要降噪，在「转码为音频」和「语音识别」之间插入「音频降噪」，镜像默认使用 DeepFilterNet，单片并发。
5. 在「语音识别」节点完成后点击「字幕精校」，双击时间轴字幕条改字，点击「完成精修」保存 SRT。下游结果会标记为待更新，按需重新运行。在选片工作台可下载入选打点 TXT，手动勾选后仅下载已选条目，时间码按 50 fps 显示。

[智能打点开发计划与优先级](ROADMAP.md)

**同时运行多个打点任务**

1. 在画布点击「运行工作流」。系统保存当前节点、参数、连线和所引用的素材，原画布可继续编辑。任务通过硬链接复用本地素材，需使用支持硬链接的文件系统。
2. 选中原片节点，在右侧「替换素材」中选择同类素材或上传并替换。保存新的参数后再次运行。每次提交都会生成独立任务，即使输入相同也会重新执行并可能产生模型费用。
3. 「任务中心」按提交时间从新到旧排列。可查看进度、停止、取消排队或打开任务查看成果。点击「返回原画布」继续编辑。确认「删除任务」会清理该任务的本地素材、成果和记录，保留原画布、其他任务和云盘文件。只需清理个别成果时可在「文件」中选择对应任务的文件。
4. 每个服务实例最多同时执行 3 个独立任务，排队任务按提交顺序启动。服务重启后，未完成的运行和排队任务标记为失败，需手动重新提交。单节点执行和「从此节点运行」仍在当前画布执行，运行期间锁定该画布。

LiveFlow 面向直播和口播节目。一份原片只需识别一次，图文与智能选片分支可以并行运行。选片工作台供人工查看原片和复制入出点，精剪交给 Premiere Pro，字幕精校使用 PR 内的 LiveFlow 字幕助手。

本文对应 `package.json` 的 **1.0.13 工作区**。目标读者包括首次使用者、维护者和从零重建产品的 AI。外部模型、账号、原视频、授权包装素材与桌面运行库需要另行提供。相同素材经过不同模型不一定选出相同片段，复刻验收以数据、时间轴、操作和交付物为准。

| 目的 | 从这里开始 |
| --- | --- |
| 已有完整代码，想跑起来 | [启动与自检](#启动与自检) |
| 没有原实现，要重新开发 | [复刻顺序](#复刻顺序) → [数据与接口](#数据与接口) → [验收清单](#验收清单) |
| 想把整场直播拆成短视频 | [智能剪辑配方](#智能剪辑配方) → [剪辑与交付](#剪辑与交付) |
| 迁移到其他电脑 | [配置与发行](#配置与发行) |

## 局域网访问

1. 在主机的「系统设置 → 局域网访问」选择连接办公网络的网卡，默认端口为 3010。点击「开启局域网访问」，开关立即生效。
2. 将访问地址和访问码分别告知可信同事。对方在同一 IPv4 子网的浏览器输入地址和访问码即可。无需安装模型，上传和运行都在主机上完成。请保持主机在线。
3. 共享者拥有全部项目读写、下载、删除和运行权限，包括可能计费的服务。系统设置和 COS 管理接口仅保留在主机。不要同时修改同一项目。选片草稿仍保存在各自的浏览器中。
4. 远程用户可从左下角退出。登录有效期 12 小时。主机关闭共享会断开所有远程连接，已提交的任务继续执行。重启应用默认关闭共享，再次开启会更换访问码。

仅在可信内网使用。HTTP 没有传输加密，不要做公网端口映射。若无法连接，检查网卡、子网和 Windows 防火墙的专用网络权限。不要关闭防火墙。

## 启动与自检

### 先区分入口

| 入口 | 命令 | 使用场景 |
| --- | --- | --- |
| [画布开发服务](app/canvas-server.js) | `npm run canvas:server` | 本机开发和下面的 API 示例，默认 `127.0.0.1:3000` |
| [前端热更新](web/vite.config.js) | `npm run canvas:dev` | 另开终端，访问 `http://127.0.0.1:5173/canvas/`，代理目标默认 3000 |
| [Windows 桌面端](desktop/main.cjs) | `npm run desktop:dev` | Electron 启动本机服务，回环地址、动态端口 |
| [独立服务器](app/cloud-server.js) | `npm run server:start` | 云版共享工作区，默认使用 `server-data/` |
| [旧版任务系统](app/server.js) | `npm start`、`npm run dev` | 维护旧页面和旧任务。`npm run workflow` 执行旧脚本流程 |

先检查 `app/canvas/`、`app/routes/canvas.js`、`shared/`、`web/src/canvas/`、根目录和 `web/` 的锁文件是否齐全。完整交付还需要 `script/roughcut*.py`、`desktop/`、`premiere/`、`agent/`、`assets/`、构建配置和选用的工作流 JSON。**交接前检查 `git status --short` 和 `git ls-files`**，本地存在的文件可能尚未进版本库。不要把数据库、密钥、私人素材和整个 `output/` 当成源码打包。

### 最短启动路径

使用 Node.js 24 和 npm 11 可复现本工作区的测试环境。根包声明 Node ≥18，但后端有 CommonJS 同步加载 `.mjs` 的调用，优先采用实测版本。以下命令从仓库根目录执行。纯文本自检无需 FFmpeg、Python、GPU、腾讯云或模型密钥。

```powershell
node --version
npm --version
npm ci
npm --prefix web ci
npm run canvas:build
npm run canvas:server
```

浏览器打开 [画布](http://127.0.0.1:3000/canvas/)。另一个终端访问 [健康检查](http://127.0.0.1:3000/health) 和 [节点目录](http://127.0.0.1:3000/api/canvas/catalog)。前端构建输出在 `web/dist/`。开发服务通过 `CANVAS_PORT` 改端口，修改后同步调整 Vite 代理。不要让不同服务同时写同一个工作区。

### 一次可执行的离线验收

把下面的代码保存成 `smoke.cjs`，在本机开发服务启动后运行 `node smoke.cjs`。它会新建一个可在画布中检查的项目，不会修改已有项目。可用 `LF_URL` 指定开发服务地址。要隔离测试数据，在启动服务前将 `LIVEFLOW_HOME` 指向一个新的空目录。

```js
const base = (process.env.LF_URL || 'http://127.0.0.1:3000') + '/api/canvas';
async function api(path, body) {
  const r = await fetch(base + path, body === undefined ? {} : {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)
  });
  if (!r.ok) throw Error(r.status + ' ' + await r.text());
  return r.json();
}
const node = (id, scriptKey, x, parameters) =>
  ({id, kind:'script', position:{x,y:100}, data:{scriptKey,parameters}});
const edge = (source,target) =>
  ({id:source+'-'+target, source,target,sourceHandle:'output',targetHandle:'input'});
async function main() {
  const workflow = {format:'liveflow-workflow', version:1, name:'离线自检', graph:{
    nodes:[
      node('src','text_input',0,{text:'第一段内容。\n\n第二段内容。',outputFormat:'txt'}),
      node('split','split_document',320,{parts:2}),
      node('first','collection_item',640,{index:1,outputFormat:'txt'})
    ],
    edges:[edge('src','split'),edge('split','first')]
  }};
  const project = await api('/projects/import',workflow);
  const path = '/projects/' + project.id;
  await api(path+'/run',{});
  for (let i=0;i<100;i++) {
    const p = await api(path);
    if (p.run.status === 'completed') {
      const a = p.runtime.first.outputs[0];
      const {content} = await api(path+'/assets/'+a.id+'/text');
      if (!p.runtime.split.outputs[0].collection || !content.includes('第一段') ||
          content.includes('第二段')) throw Error('拆分或集合取项失败');
      console.log('PASS',p.id,content);
      return;
    }
    if (['failed','cancelled','review'].includes(p.run.status)) throw Error(p.run.error || p.run.status);
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  throw Error('20 秒内未完成，请查看运行记录');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
```

## 复刻顺序

如果只拿到本文，建议按以下里程碑交付。每一步先跑通右栏，再接下一层。模型、存储和媒体转码均通过适配器注入，先用固定返回值覆盖错误和恢复分支。

| 顺序 | 要实现的部分 | 可独立验证的结果 |
| --- | --- | --- |
| 1 | Express 4、Node 文件存储、按项目读写 JSON、脚本注册表、图校验与调度 | 上面的离线自检通过，重启能重新打开结果 |
| 2 | React 19、Vite 6、`@xyflow/react` 12、Lucide、画布编辑、分片上传、文件管理 | 拖入视频，刷新后位置、连线与文件不丢失 |
| 3 | 多输出端口、集合与清单、版本、来源追踪、并行分支、局部重跑、取消、审核 | 从中间节点重试不会重复计费执行已完成的上游 |
| 4 | FFmpeg、ASR、字幕文件、模型源与任务绑定、文章链路 | 同一份识别结果同时供字幕、文章和拆条使用 |
| 5 | 海选、评审、逐条精剪、人工审核、50 fps 时间轴编译 | 不联网，用带说话人和词时间的固定样本得到确定的剪辑计划 |
| 6 | Python 媒体处理、XML/SRT、ZIP64、Premiere CEP 面板、COS | 解压到另一目录能重连媒体，画面、声音和字幕同步 |
| 7 | Electron、设置保护、离线运行库、服务器部署 | 用独立测试账户验证首次安装和升级，生产配置不进入发布包 |

### 界面与交互

- **画布**。顶部提供项目切换、新建、复制、删除、工作流导入导出和运行入口。画布支持拖入本地文件、添加脚本、移动、缩放、框选、连接和删除。使用节点 ID 和端口 ID 保存连线。节点尺寸或端口布局改变后更新连接点测量。刷新、缩放和重新打开都要能看到已保存的线。
- **节点检查器**。选中节点后显示输入要求、参数、模型、附件、结果和运行按钮。「文件存放位置」默认折叠，按输出端口选择根目录或过程文件、是否上传 COS。画布没有常驻素材库侧栏，视频上传有独立进度和取消入口。
- **运行反馈**。节点显示状态与进度，底部运行记录显示时间、节点、已处理数量和失败原因。区分上传、转码、云端等待、模型生成、审核和导出。允许用户停在审核，不自动发布。
- **文件**。默认跨工作流显示素材文件夹，保留平铺、工作流筛选、类型筛选、检索、预览、删除和下载。跨项目打开文件时，所有写操作使用文件所属项目 ID。
- **设置**。服务配置、模型源、任务绑定、本机工具、热词、访问密码与加密配置各自独立。界面以服务端返回的能力和权限为准。

前端从 [CanvasApp.jsx](web/src/canvas/CanvasApp.jsx)、[useProject.js](web/src/canvas/useProject.js)、[Inspector.jsx](web/src/canvas/Inspector.jsx) 读起。后端先看 [路由](app/routes/canvas.js)、[调度](app/canvas/service.js)、[执行适配器](app/canvas/adapters.js)。共用规则放在 `shared/`，尤其要让审核预览与正式导出调用同一个时间轴编译函数。

## 数据与接口

### 存储边界

`LIVEFLOW_HOME` 指定工作区。本机开发默认是仓库根目录，桌面默认是 Electron `userData/workspace`。项目、文件和设置分开保存。

```text
<home>/
  data/liveflow.db                         设置表，sql.js 读写
  data/canvas/projects/<projectId>.json    一项目一份图、运行状态和资产索引
  data/tools/                              本机工具与模型
  upload/canvas/<projectId>/
    assets/                                初次上传和另存版本
    runs/<runId>/<nodeId>/                 每次执行独立目录
  logs/                                    日志
  workspace.key                            桌面版受保护的本机密钥
```

[CanvasStore](app/canvas/store.js) 保存时递增 `revision`，更新 `updatedAt`，写临时文件后重命名。客户端编辑带当前版本号，发现 409 应重新读取并协调本地编辑。运行中从项目锁持有的内存对象读状态。相对路径只在所属项目目录下解析，拒绝越界、非法 ID、链接逃逸和不安全的归档路径。

| 对象 | 最少要保存的字段和语义 |
| --- | --- |
| Project | `id,name,revision,createdAt,updatedAt,graph,assets,runtime,run`，按需保存 `template,artifactVersions` |
| Graph | `nodes[],edges[]`。媒体节点 `kind=media`、`data.assetId`。脚本节点 `kind=script`、`data.scriptKey,parameters,label`。两者均有 `id,position{x,y}` |
| Edge | `id,source,target,sourceHandle,targetHandle`，缺省端口为 `output → input`。保存命名端口，避免多路输出接错 |
| Asset | `id,name,type,format,collection,size,createdAt,relativePath`。链接另有 `url`。生成物记录 `runId,producerNodeId,producerNode,outputPort,inputAssetIds,sourceAssetIds` 和输入、原始来源快照 |
| Runtime | 按节点 ID 索引，含 `status,outputs[],progress,error` 和可选 `reviewPending`。输出按 `outputPort` 查，声明主输出时才可依赖主端口 |
| Run | 执行批次 ID、状态、日志、错误。区分 `running / review / completed / failed / cancelled`，图修改可使旧结果变为 `stale` |

**可移植工作流**采用自检里的 `{format:"liveflow-workflow",version:1,name,graph}`。导出保留脚本节点、参数、提示词、脚本之间的边。移除媒体节点及相关边、附件 ID、执行记录和结果。有附件的节点标记 `attachmentMissing`。导入先完整验证再新建项目，重新挂接素材和附件，核对本机路径及模型绑定。提示词本身可能含私有信息，分享前检查。[实现](shared/workflow-transfer.mjs)

### HTTP 合约

接口前缀 `/api/canvas`。下表用 `P` 代替 `/projects/:id`。返回对象和校验以 [canvas.js](app/routes/canvas.js) 为准。前端从服务端目录读取模板、节点、端口、参数约束、上传限制，避免抄一份常量长期漂移。

| HTTP | 路径 | 请求和结果 |
| --- | --- | --- |
| GET | `/catalog`、`/projects`、`/projects?include=files` | 节点能力、项目摘要、跨项目文件和文件夹摘要 |
| POST | `/projects`、`/projects/import` | 新建可传 `{name}` 或 `templateKey,templateOptions`。导入传整份工作流定义 |
| GET / PUT | `P` | 读取项目或提交 `{revision,name,graph}`。更新图时先验证，再标记受影响的后代 |
| POST / DELETE | `P/duplicate`、`P` | 复制项目或删除项目。删除属于显式操作，单独校验版本和占用状态 |
| POST / GET | `P/uploads`、`P/uploads/:uploadId` | 以 `{name,size,lastModified}` 开始上传，查询服务端 `offset,chunkSize,status` |
| PUT | `P/uploads/:uploadId?offset=N` | 顺序发 `application/octet-stream`。默认 8 MiB 一片，单文件上限 32 GiB。中断后按服务端偏移续传 |
| POST / DELETE | `P/uploads/:uploadId/complete`、`P/uploads/:uploadId` | 完成前核对总长度，再正式登记资产。取消时撤销上传会话 |
| POST | `P/run` | `{}` 全图，`{targetNodeId}` 运行到此节点，`{startNodeId}` 从此节点运行。返回 202，继续 GET 项目直到审核或终态 |
| POST | `P/cancel` | 请求取消，停止继续派发，终止可取消的子进程，等待在途工作退出 |
| POST | `P/cut-review/:nodeId` | `{revision,assetId,date,rows}` 提交保留的选题。服务端重新编译，通过后继续 |
| GET | `P/assets/:assetId/content`、`P/assets/:assetId/text` | 二进制预览或读取文本，集合成员需校验相对路径 |
| PUT | `P/assets/:assetId/text` | `{content}` 编辑受支持的文本 |
| GET | `P/archive.zip`、`P/assets/:assetId/archive.zip` | 全项目或单项。项目包可用 `folderId` 限定，再加 `versionGroupId` 或 `directory=process` |
| DELETE | `P/assets/:assetId`、`P/file-folders` | 带版本号删除指定资产或按 `folderId` 删除。先核对跨目录共享项 |
| 子路由 | `/settings`、`/cos` | 见 [设置](app/canvas/settings-router.js) 和 [云文件](app/canvas/cos-router.js) 的授权与参数 |

### 图校验和调度

1. [注册表](shared/canvas-catalog.json) 定义节点类型、端口、格式、集合和计费属性。[参数](app/canvas/parameters.js) 与 [通用参数](app/canvas/universal-parameters.js) 负责校验和默认值。每张画布最多 200 个节点、500 条边。ID 由 1–100 个字母、数字、下划线或连字符构成，排除原型保留名。拒绝重复 ID、重复边、自环、环路、无效坐标、缺失素材和未注册脚本。
2. 连线同时匹配 `type`、`format`、`collection`。输出格式可能由参数决定。普通输入只接一路，标有 `multiple` 的端口可接多路。`prompt`、`context`、`attachments` 各自独立。集合要先取项才能接单文档输入。
3. [生成计划](app/canvas/graph.js)。全图运行取全部脚本，运行到节点取祖先闭包，从节点运行取该节点和后代。局部计划自动补齐接入的 `text_input`，其余计划外父节点必须已有可用的指定端口成果。缺失时提示具体节点，避免无意重跑云识别和模型。
4. 同一项目加运行锁，先检查输入、模型、工具和云端依赖。调度器维护待执行集合与运行中映射，**最多 4 个图节点并行**。所有计划内父节点完成即可启动，任一节点完成即补位。分叉处同时启动就绪分支，汇合点等待全部依赖。节点内部的模型并发另算。
5. 为每个节点创建独立工作目录和任务 ID。适配器接收 `{key,parameters,input,inputs,attachments,workDir,taskId}`，返回单个文件描述或 `{outputs:[…]}`，每项声明 `path,type,format,collection,outputPort`。登记结果、实际输入、原始来源及进度后再解锁后继。
6. 等待选题审核时，节点可为 `completed` 且 `reviewPending=true`，其后代暂缓，其他分支仍可完成。提交时同时核对项目版本和结果资产 ID。失败停止新派发，标记未执行的相关后代为 `blocked`，等待已开始工作退出后释放锁。
7. 改参数或改接输入会使对应节点及其后代过期。移动节点、调整文件存放位置和上传选择应保留计算结果。重跑写新版本，历史文件仍可查。不要用“同名最新文件”替代该次实际输入。

### 全部 43 种脚本节点

**首次运行**　新建直播基础工作流，拖入原片并确认素材连到「转码为音频」，在系统设置中配置识别服务和模型，点击「运行工作流」。已有上游成果时，可从指定节点运行。只想修改文章时，从对应文章节点开始，避免再次识别。旧流程里的兼容节点仍可运行。

**画布操作**　「音频与字幕」「总结与文章」「智能选片」「HTML 长图」只负责定位分支。点击「适应画布」旁的「导出图片」保存整张 PNG，包含视野外的节点和连线，默认 2 倍分辨率。超大画布限制在单边 16,000 像素和总计 4,800 万像素以内。图片会显示节点上的可见内容，分享前请检查。需要可再次导入的文件时用「导出工作流」。

**模型预算**　[公共默认值](shared/model-defaults.json) 为上下文 1,000,000 Token、最大输出 312,000 Token、并发 20。输出按上限预留，实际用量随回复变化。模型源的较低限制及剩余空间仍会约束请求。旧项目已保存的节点参数优先。会话历史的字符数、单个节点内的并发请求数、同时执行的图节点数分别控制。转码和降噪有各自的资源限制。

#### 输入与生成

| 节点及注册键 | 输入、执行与产物 | 设计原因与使用建议 |
| --- | --- | --- |
| 文字输入 `text_input` | 手写文字、提示词或 Markdown，生成可连接和复用的文档。 | 把指令和素材分开，同一提示词可连接多个任务。 |
| LLM 文本处理 `llm` | 连接提示词、任务材料、参考附件和可选会话上下文，生成文本与可继续传递的会话。 | 同一份总结可配不同提示词，分别生成两版文章。 |
| 多模态理解 `vlm` | 按模型已配置的图片、音频和视频理解能力读取素材，输出文本与会话。媒体生成使用独立生成节点。 | 只有画面或声音会影响判断时才需要额外的媒体输入。 |
| 集合遍历 · LLM `iterate_llm` | 一个节点遍历多段材料，支持独立并发或按序传递上下文，按原序保存每段成果。 | 独立分段可同时生成，依赖前文时改为顺序模式，防止段落错序。 |
| 多轮迭代 · LLM `refine_llm` | 围绕同一材料进行有限轮次修改，遇到停止标记提前结束，保留每轮内容和最终会话。 | 需要自查或改稿时限制轮数，避免反复调用。 |
| HTML 长图排版 `html_layout` | 使用可编辑提示词、文章和参考网页样式生成单文件HTML长图，再连接网页转长图输出PNG。 | 先确认文字与版式，再决定是否生成长图。 |
| 图片生成 `generate_image` | 选择已有图片模型，按图片描述生成图片。可连接文档补充材料，不限定为文章封面。 | 复用描述与参考材料，避免每次重新填写。 |

#### 音视频、文档与集合

| 节点及注册键 | 输入、执行与产物 | 设计原因与使用建议 |
| --- | --- | --- |
| 转码为音频 `transcode` | 提取视频或音频的音轨，可配置格式、采样率、声道、滤波、响度和分片并发。 | 识别只需要音轨，单声道可减少上传量。 |
| 语音识别 `asr` | 选择腾讯云、阿里云或本地 Whisper，输出字幕、文字稿和带时间戳的结构化转写。 | 一次转写同时供文章与选片使用，时间戳能定位原片。 |
| 音频降噪 `denoise` | 为已导入的音频生成独立的降噪音频。 | 保留原声用于比对，避免过度降噪影响识别。 |
| 拆分字幕 `split_srt` | 按设置中的时长与重叠区间拆分 SRT，输出可继续加工的文档集合。 | 直播模板按 20 分钟切分，相邻段重叠 1 分钟，减少跨段遗漏。仅用于图文分支。 |
| 拆分文档 `split_document` | 按指定份数均分文档，尽量沿段落边界切分，保留固定分段顺序供批量处理。 | 没有时间戳的长文也可以分批处理。 |
| 分组合并 `group_documents` | 按内部序号合并相邻文档，0为全部。保留有序集合，可对字幕重叠区域去重。 | 合并总结时填 0，保留集合类型，便于后续继续遍历。 |
| 取出集合项 `collection_item` | 按内部序号取出集合中的一份文档，显式转换为单文件。 | 文章节点需要单份正文。合并全部总结后取第 1 项。 |
| 文档解析 `parse_document` | 提取 HTML、JSON、CSV、DOCX、XLSX 或普通文档中的文字，供模型和其他节点使用。 | 先选择表格列和行数，减少无关材料。 |
| 文章转网页 `render_html` | 将 Markdown 或 TXT 文章渲染成可预览的 HTML 网页，无需模型。 | 固定样式无需调用模型，便于反复预览。 |
| 网页转长图 `long_image` | 用已配置的本地 Chrome 将 HTML 网页渲染为 PNG 长图。 | 确认网页后再截图，避免反复渲染。 |
| 短视频逐字稿 `short_subtitle` | 将 SRT 字幕软切为适合短视频阅读的短行，保留时间戳。 | 短行方便阅读，保留原时间轴便于对照。 |

#### 旧版图文与批处理

| 节点及注册键 | 输入、执行与产物 | 设计原因与使用建议 |
| --- | --- | --- |
| 批量 LLM `batch_llm` | 用同一提示词和附件并行处理文档集合，展示各段状态，并按原始段序保存结果。 | 保留旧版并发批处理行为，新工作流可用集合遍历。 |
| 合并文档 `merge_documents` | 按集合记录的分段序号合并文本，完成顺序不会改变最终内容顺序。 | 恢复单篇正文，避免按任务完成时间拼接。 |
| 两两合并字幕 `merge_srt` | 将相邻分段字幕合并并按时间戳去重，保留字幕集合。 | 去除相邻分片重叠字幕，保留分组供后续处理。 |
| 完整文字稿 `full_transcript` | 把字幕集合中的文字稿汇总为一个 TXT 文档。 | 方便全文检索或交给编辑审稿。 |
| 分段总结 `summary_parts` | 读取字幕集合，使用已配置的总结模型提炼每段内容。 | 保留旧模板的分段提示词，减少长文遗漏。 |
| 合并总结 `summary_merge` | 将分段 Markdown 总结合并为完整总结。 | 为多篇文章提供共用的总结底稿。 |
| 公众号文章 1 `article` | 依据总结或文字材料，使用公众号文章 1 的模型与提示词生成文章。 | 独立保留第一套文风和模型配置。 |
| 公众号文章 2 `article2` | 使用公众号文章 2 的模型与提示词，生成另一种文章表达。 | 同一材料可以比较不同表达方式。 |
| 生图文章 `image_article` | 使用现有生图文章提示词，将文字材料整理为生图文章。 | 为后续配图整理适合图像表达的文字。 |
| 文章配图 `cover` | 依据连接的文章生成封面或配图。 | 文章定稿后再生成封面，避免重复生图。 |
| 生图文章配图 `image_cover` | 使用专用生图文章配图提示词和尺寸设置生成图片。 | 独立控制生图文章的比例与提示词。 |
| 生成时间轴 `timeline` | 对字幕集合生成分段时间轴并合并为 Markdown。 | 帮助编辑按时间查找话题。 |
| 短视频打点 `clips` | 识别字幕中的精彩片段，合并为 Markdown 打点清单。 | 适用于只需要文字版打点清单的旧项目。 |
| 生成长图网页 `html_article` | 使用 HTML 长图模型和参考风格，把文章生成长图排版网页。 | 沿用旧版网页参考样式，便于复用历史项目。 |

#### 选片与剪辑

| 节点及注册键 | 输入、执行与产物 | 设计原因与使用建议 |
| --- | --- | --- |
| 口播识别 `cut_speech` | 本地 Large-v2 识别并检测停顿 | 本地处理提供词时间和停顿信息，供旧版剪辑计算切点。 |
| 观点提取与完整度评级 `cut_units` | 整场字幕 → S 至 E 评级、观点库及目录 | 按发言的完整性筛选，避免固定分段截断观点。说话人编号仅作线索。 |
| 智能海选 `cut_scan` | 观点库 → 全场候选（兼容旧分段字幕） | 先扩大候选范围，保留不同主题和时效的观点。 |
| 全局评审 `cut_rank` | 全场候选 → 入选片段 | 全场比较、去重和排序，避免重复推荐同一观点。 |
| 观点边界复核 `cut_bounds` | 复核原片开头与收尾，保留连续发言和所有停顿 | 保留段内话口和停顿，减少不自然的跳切。 |
| 选片工作台 `cut_board` | 预览原片、查看未入选原因并复制 50 fps 入出点 | 生成清单即完成。人工浏览、修改和复制时间码均不阻塞工作流。 |
| 智能粗剪与精剪 `cut_edit` | 入选片段 → 精剪结果 | 旧项目需要自动删减内容时使用。新模板只做边界复核。 |
| 智能选题 `cut_pick` | 从完整语句中筛选独立观点 | 供旧版口播识别流程选择候选，兼容本地筛选。 |
| 选题审核 `cut_review` | 核对标题、嘉宾与字幕后继续 | 旧流程在交付前需要人工确认，会暂停等待审核。 |
| 口播精剪 `cut_plan` | 删除停顿和冗余，计算净时长 | 用于旧版自动剪辑测算时长，允许保留原声节奏。 |
| PR 工程导出 `cut_export` | 默认仅打包原视频、字幕和分层 PR 序列，可选渲染成片 | 方便在 PR 中重连素材和调整序列，默认免去整片渲染。 |

**集合**用有序文件和 `manifest.json` 表示，保留内部序号、来源序号和可用的时间范围。`iterate_llm` 的 `independent` 模式默认并发 20，可设 1–20，结果按输入顺序写回。`sequence` 固定串行，按上下文限制传递历史。`group_documents` 用 `groupSize=0` 合并全部，结果仍是集合。`collection_item` 从 1 开始取项。通用文本节点可通过 `context` 端口传递 `{version:1,kind:"llm-context",messages:[…]}`。[迭代执行](app/canvas/universal-iteration.js) · [集合处理](app/canvas/universal-documents.js)

### 直播内容生产配方

内置模板键为 `live_universal`、`live_llm`、`live` 和 `live_cut`。新建直播基础工作流使用 [universal-template.js](app/canvas/universal-template.js)，17 个基础处理节点，默认附加 3 个长图节点。已建项目和导入文件按原图执行。节点库默认显示 20 个节点，高级节点和兼容节点可分别展开。

```text
原片 → transcode → asr（一次识别，默认腾讯云并区分说话人）
                    ├→ split_srt → iterate_llm → group_documents → collection_item
                    │                                                  ├→ llm 文章 1
                    │                                                  └→ llm 文章 2 → html_layout → long_image
                    └→ cut_units → cut_scan → cut_rank → cut_bounds → cut_board
```

选片分支使用完整 SRT 及同次识别的结构化转写，边界复核只调整首尾句的范围，不删除段内原话。选片清单写入后节点即完成，没有审核门槛。选片台可在其他分支运行时打开，勾选、修改入出点和复制 50 fps 时间码都不会提交工作流，只在当前浏览器按项目与清单版本保存草稿。旧版 `cut_review` 仍按旧规则等待审核。

通用模型输入区分提示词、正文、附件和历史上下文。文章输出 Markdown，排版产出 HTML，长图使用可执行的 Chrome 或 Chromium。对模型返回的 HTML 做隔离预览，文本资料只作为数据。财经内容保留日期、单位、否定词、前提和风险说明。项目中现有业务提示词在 [agent](agent/) 下。

## 兼容流程中的智能剪辑配方

以下配方用于旧版审核、自动剪辑和工程交付。日常直播选片推荐上面的基础工作流，到选片清单即结束。

### 从零搭建腾讯云单人版

可以直接导入 [腾讯云单独剪辑版](output/LiveFlow-智能短视频剪辑-腾讯云识别版.workflow.json)。也可以从 [直播基础工作流与海选评审精剪](output/LiveFlow-直播基础工作流-海选评审精剪.workflow.json) 开始，该文件的识别参数与单独版不同，使用腾讯云时按下表调整。内置 `live_cut` 走 `cut_speech → cut_pick → cut_review → cut_plan → cut_export` 五节点路线，不能据此推断已启用下表的分段海选。

没有模板文件时，用自检示例的 `node` 和 `edge` 构造下表。纵向分支只有提示词，其他节点从左到右接 `output → input`。导入后拖入横屏原片，连接媒体节点到 `transcode.input`。

| 节点 ID | scriptKey | 参数或特殊连接 |
| --- | --- | --- |
| live-transcode | transcode | `{"outputFormat":"mp3"}` |
| live-asr | asr | `{"provider":"tencent","engineModelType":"16k_zh_en_2.0","diarization":"yes","speakerCount":0}` |
| cut_units | cut_units | 从 live-asr.output 获取完整 SRT，自动关联同次结构化转写。默认沿用海选模型，可独立绑定 cutUnits。 |
| live-prompt-clips | text_input | `text` 使用下文选题标准。独立输入，仅连接 `cut_scan.prompt` |
| cut_scan | cut_scan | 主输入来自 cut_units。`{"concurrency":20,"window":1000000,"modelTask":"cutScan","singleSpeaker":"yes"}` |
| cut_rank | cut_rank | `{"count":10,"length":"mixed","window":1000000,"modelTask":"cutRank"}` |
| cut_edit | cut_edit | `{"concurrency":20,"window":1000000,"modelTask":"cutEdit","outputLimit":312000}` |
| cut_review | cut_review | 等待人工选择、试听、核对和修改 |
| cut_plan | cut_plan | 将审核结果转换成批次计划和时间表 |
| cut_export | cut_export | `{"delivery":"project","brand":"auto"}`，需要渲染成片时选 `full` |

**可直接使用的选题标准**

> 每条只保留一个人能独立成立的完整观点。开场明确对象和问题，中段给事实、论据或例子，末句有结论或适用条件。去掉主持人提问后仍须听得懂。拒绝依赖上下文的问答、多人争论和只有半句话的开头或结尾。兼顾当日行情、阶段判断、常青教学、反常识观点和情绪表达。保留发言原意、数字、日期、风险条件，禁止编造嘉宾、收益或结论。按剪后时长选 30–60 秒和超过 60 至 180 秒两档，宁缺毋滥。

### 识别、词时间与 PR 字幕助手

[通用识别](app/canvas/universal-asr.js) 支持腾讯云、阿里云 Paraformer 和本地 faster-whisper。两条云识别路线都会先将音频上传 COS 前缀下的 `_asr`，与节点产物的可选云同步分开。字幕、文字稿和结构化转写全部写入本地后，系统自动删除本次上传的中转音频。识别失败、提前取消或写入失败时保留音频。若 COS 删除失败，系统记录警告并保留识别结果。此功能不扫描或清理历史文件。本地识别通过 [Python 工作进程](script/canvas_asr.py) 读取本地模型。说话人区分还需要配置相应的 Pyannote 模型。

- 腾讯云请求使用单声道、`ResTextFormat=3`。`diarization=yes` 时传 `SpeakerDiarization=1`，`speakerCount=0` 自动判断。系统财经热词和节点词表合并，节点优先，大小写归一去重，最多 128 项。格式为 `词语|权重`，默认 5，允许 1–11 或 100。[热词实现](app/canvas/finance-hotwords.js)
- ASR 同时输出 `output.srt`、`output.txt`、`transcript.json`，对应端口 `output`、`text`、`transcript`。SRT 以句为单位，词时间保存在 JSON。JSON 使用原片绝对秒，字幕编辑器内部使用毫秒，PR 使用帧。
- 腾讯云词时间是句内毫秒偏移。加上句起点再除以 1000，标点可能复用前词时间，跳过纯标点时间并将标点附回相邻文字。保留编号 `0`。词与句文本无法可靠对齐时保留整句，禁止均分字符伪造词级识别时间。

```json
{
  "version": 1,
  "kind": "transcript",
  "provider": "tencent",
  "language": "zh",
  "segments": [{
    "index": 1, "start": 1.2, "end": 2.1, "text": "大家好。", "speaker": "0",
    "words": [
      {"start": 1.2, "end": 1.7, "text": "大家"},
      {"start": 1.7, "end": 2.1, "text": "好"}
    ]
  }]
}
```

LiveFlow 识别后直接运行下游，不再等待字幕精校。旧项目中的识别暂停标记会在打开服务时清除，保留原有结果，不会自动重跑任务。字幕可预览、下载和普通文本编辑。[字幕精校](web/src/canvas/PrEditor.jsx) 仅在 PR 字幕助手提供，复用[时间轴工具](web/src/canvas/subtitle-tools.mjs)，支持 17 字超长高亮、波形、逐词时间、分割合并和撤销。

### 三次模型调用的职责

这里的“三次”指三个处理阶段，每阶段可产生多次请求。代码集中在 [cut-stages.js](app/canvas/cut-stages.js)、[cut-words.js](app/canvas/cut-words.js) 和 [smart-cut.js](app/canvas/smart-cut.js)。所有示例编号均为示意。模型只返回数据，文件路径、媒体引用、时长和删段由程序计算。

**1. 观点提取与海选**。按实际 SRT 的 runId 和 producerNodeId 查找同批转写，保留全局句号、说话人、词时间和原视频关联。cut_units 分批阅读整场原话，输出观点库 JSON、含原文和插话位置的 Markdown 目录。S 独白、A 附和、B 插话后接回、C 打断前完整进入海选。D 未完成、E 闲聊和待复核仅保留在目录。cut_scan 在每个入选观点内部找独立片段，按全局句号校验边界，输出候选 JSON 与打点 Markdown。兼容旧分段 SRT 集合。

```json
[{"first":120,"last":146,"title":"如何理解量价背离","hook":"开头原话","summary":"核心论据与结论","reason":"可独立观看","kind":"理论教学","expiry":"常青"}]
```

**2. 全局评审**。只提交候选摘要和 ID。开头吸引力 20、完整性 25、观点价值 20、情绪传播力 15、结尾收束 15、独立观看 5。要求返回 `[{"id":7,"score":91}]`。拒绝未提交的 ID，分批压缩候选再比较。按分数降序，当两段交集超过较短片段的 45% 时舍弃后选者。`count` 为上限，范围 1–20。时效使用当日复盘、阶段观点、常青，类型与时效分开。

**3. 逐条精剪**。仅将入围片段附近的可对齐句子展开成词，重映射候选编号，精剪编号与海选编号不能混用。每条最多向前后各取 30 秒语境。文字行带原始编号，在候选首尾、说话人切换、明显停顿和每十个编号附近发送时间锚点，精确起止时间留在本地。要求每条返回一个元素的数组，无法独立成片返回 `[]`。

```json
[{"first":820,"last":973,"omit":[830,831],"corrections":[[852,"成交量"]],"breaks":[829,841,854],"title":"成交量下降","subtitle":"意味着什么","guest":""}]
```

首尾均包含。`omit` 指删掉对应原声和画面，`corrections` 仅改字幕，`breaks` 在词模式下列出每屏的末词编号，句模式下为 `[行号,句内字符位置]` 对。人名没有可靠依据就留空。校验编号、时间和文案后才生成审核行。

**控制上下文及重试**

- 默认 `window=1000000`。按 UTF-8 字节保守估算输入，预算为 `window - 预留输出 - 512 - 提示词字节数`。观点提取、海选和评审预留 `min(outputLimit 或 312000, floor(window/2))`。海选相邻子批最多重叠两分钟且不超过半批，遇上下文超限或 JSON 不完整可递归缩小，旧版最多四层，观点库海选最多一层。
- 精剪首次预留 `min(outputLimit,floor(window/2))`。`outputLimit` 默认 312000，可设 1024–1000000。OpenAI 兼容响应若 `finish_reason=length`，区分推理用量与正文，按 `min(outputLimit,window-512-提示词字节数-正文输入字节数)` 计算更高额度，有空间才重试一次。服务商实际支持的输出限制仍然有效。
- 解析时只接受最终正文 JSON 数组。不能把推理内容当剪辑指令。单条精剪持续截断或 JSON 损坏时记录条号，继续其他选题。全部失败时返回原因。认证错误、用户取消等按任务错误处理。[模型适配器](config/aiProviderAdapters.js) · [通用调用重试](app/canvas/ai-nodes.js)

### 单人输出的约束

1. 每条独立选择主讲人，不要求整场只有一个人。`singleSpeaker=yes` 强制使用说话人标记，`auto` 有编号才启用，`no` 允许对话。单独版明确设为 `yes`。
2. 按时间和文本对齐 ASR 与拆分字幕，容忍约 1 毫秒的转换误差。相同时间和文本归属相同编号可合并。归属冲突或局部无编号写为 `null`，禁止成为首尾或主讲人，自动剪掉并报告数量。整场无可用编号或字幕与识别记录不匹配才明确报错。
3. `turns = [[原句开始,原句结束,说话人],…]` 始终保留。海选首尾必须同人，其他人发言时长不能超过主讲人。精剪也要校验首尾。编译时按其他人**整句**范围剪掉音视频，避免仅删词间留下声音。
4. 审核可切换主讲人，排除行标色并禁用，切换后重新核对标题和人名条。如果主讲人的有效语音与另一人的时间范围相交，淘汰该片段或提示调整。说话人编号只标记发言归属，无法从混音中还原干净的独立声道。

## 剪辑与交付

### 用同一套算法预览和导出

[CutReview.jsx](web/src/canvas/CutReview.jsx) 展示候选、原片试听、录制日期、标题、时效、类型、主讲人、人名条、逐行保留开关和字幕修改。可切换全批的逐词或分句字幕，旧纠正稿与原始词表分别保存。审核页试听通过跳过删除区间近似预览，最终有效时间以 [cut-timing.mjs](shared/cut-timing.mjs) 编译结果为准。

```text
输入 doc  = {sourceId, sourceName, duration, lines, turns?, wordIds?, wordGroups?, cuts, rows, guests}
审核 row  = {id, start, end, speaker?, captionMode, title, subtitle, kind, expiry, guest, omit, edits, breaks}
输出 clip = {start, end, duration, drop, lines, speaker?, ...已校验的标题与分类}
```

1. 原片时刻用 `round(seconds × 50)` 转整数帧，区间统一左闭右开。首尾预留约 0.08 秒和 0.12 秒，不能侵入相邻语句。长于 0.65 秒的空隙两端各留 0.16 秒。
2. 合并停顿、手动删除、非主讲人、冲突归属等区间。排序、裁剪到选区、合并相交段，首尾删除直接收紧起止点。剩余内段为 `drop`。剪后时长为 `(endFrame-startFrame-删除帧数之和)/50`。
3. 逐词模式使用可用词边界，分句模式使用语义断点。`clip.lines` 仍存原片绝对秒。导出字幕时依据保留区间投影到从零开始的成片时间，只做一次映射。审核提交校验 1–20 条、真实日期、允许的人名和分类，每条剪后 30–180 秒。短档 30–60 秒，长档 60.02–180 秒。
4. `cut_plan` 生成 `plan,date,timings`，每行计划为 `[序号,嘉宾,时效,类型,标题,副标题,原片始,原片终,drop,用竖线拼接的字幕]`。`timings` 另存逐条精确时间，导出以审核后的内容为准。

**确定性算例**。选区 `[10,50)` 秒。手动删除 `[15,17)`，其他人插话 `[17,19)`，停顿删除 `[30,31)`。合并后仅扣 5 秒，得到 35 秒、1750 帧。原片 32 秒对应成片 17 秒。48 kHz 每帧对应 960 个采样点，每声道应有 1,680,000 个采样点。如果把插话起点提前到 16 秒，并且主讲人仍在说话，严格单人模式应返回多人同时发言的提示。

### Windows 媒体运行环境

| 需要的能力 | 依赖与限制 |
| --- | --- |
| 转码、探测、长图 | FFmpeg、FFprobe，长图另需 Chrome 或 Chromium。通过系统设置指定路径 |
| 本地识别 | Python 3.11 环境、[识别依赖](script/canvas-asr-requirements.txt)、本地 Whisper 模型。整合版采用 Large-v2。GPU 还需匹配的驱动和运行库，可用 CPU/int8 验证模型 |
| 当前 PR 导出 | Windows x64。`LIVEFLOW_CUT_RUNTIME` 指向包含 `python/python.exe`、NumPy、`ffmpeg.exe`、`ffprobe.exe`、`whisper-large-v2/` 的运行库根目录。**即便上游用了云识别，当前导出代码仍检查此目录** |
| 原片 | FFprobe 检查 1920×1080、50/1 fps、48 kHz 双声道。目标竖屏 1080×1920、50 fps。其他规格需先规范化，再用同一原片完成识别和剪辑 |
| 分层包装 | `LIVEFLOW_CUT_MATERIALS` 设为授权物料目录，或在导出节点填 `materialsDir`。检查 `台标1.png`、`头图改.jpg`、`风险提示.png`、`人名条/前缀-姓名.psd`。人名列表从全局物料目录读取。标题依赖 `C:/Windows/Fonts/SourceHanSansSC-Heavy.otf` |
| 成片渲染 | `delivery=full` 的当前脚本使用 `h264_nvenc`，需可用的 NVIDIA 编码环境。仅交付工程可选 `project`。`brand=auto` 缺少基础物料时退回净画面，`show` 强制校验，`plain` 使用净画面和字幕 |

[批处理脚本](script/roughcut_batch.py) 实现人声高通、频域降噪、动态归一、压缩和响度处理。当前 `loudnorm` 目标 `I=-15, TP=-3.3, LRA=5`，重采样至 48 kHz，在剪点做短淡入淡出。响度、峰值和每个字的瞬时音量是不同指标。默认项目模式仍制作音频和包装资产，不编码整批成片。

### Premiere Pro 二次精修

从 1.0.13 起，完整离线安装包会检测当前用户的 CEP 12 调试模式。已开启时跳过，未开启时询问，默认选「否」。选择「是」后会允许当前用户加载所有未签名的 CEP 12 扩展，请只使用可信扩展并重启 PR。拒绝或静默安装不改设置，之后仍可使用压缩包中的工具。

`cut_export` 输出 ZIP、`pr` 端口的 All.xml 和 `list` 端口的选题清单 CSV。完整模式再给出 `clips` 集合。便携包需要能容纳完整原片及各类衍生文件，发布前检查磁盘空间和原片分享权限。

```text
解压目录/
  LiveFlow.liveflow          助手读取的项目描述文件
  01.srt …                   各条成片时间轴字幕
  PR/
    Media/                   完整原视频
    All.xml、01.xml …         原声序列，含图片字幕
    All.edit.xml、01.edit.xml 供助手配合可编辑字幕使用
    Voice.xml                处理后人声版本
    01.srt、分层 PNG、WAV …    逐条素材
```

- [XML 生成](script/roughcut_premiere.py) 使用 Final Cut Pro 7 交换格式。V1 引用原片，音频轨保留对应剪点。V2–V8 依次放遮罩、台标、节目徽标、风险提示、人名条、标题和日期。V9 可放透明字幕图片。包装层可替换，PNG 内的文字已栅格化。
- Large-v2 完整安装包仅安装 LiveFlow 字幕助手，复用主程序的 Python、CUDA 和 Large-v2。Windows Premiere Pro 25.x 需已配置 CEP 12 调试环境。单独更新可运行 `node premiere/build-captions.cjs` 和 `premiere/install-captions.ps1`，重启 PR 后进入「窗口 → 扩展 → LiveFlow 字幕助手」。
- 选片工作台使用 50 fps 时间码，点击入点、出点分别复制。使用传统工程包时，可在 PR 手动导入 XML 并重连原片。
- 字幕助手支持识别单个原速音频片段，按片段在序列上的起点放置字幕。多段剪辑或应用增强语音后，请先导出整条对白 WAV，再通过助手识别。保存时在音频目录生成 SRT 和词级 JSON，重名时保留已有文件。

## 文件与版本

[来源记录](app/canvas/lineage.js) → [来源索引](shared/asset-lineage.mjs) → [版本命名](shared/artifact-names.mjs) → [目录投影](shared/file-organization.mjs) → [归档下载](app/canvas/archive-service.js)。文件管理和 ZIP 必须复用同一套目录规则。

- 初次上传以资产 ID 定位，文件夹 ID 为 `source:<assetId>`。显示名按北京时间的首次上传时刻生成，例如 `20261215_2019_A.MP4`。同名、同分钟的不同上传也不能按名字合并。修改时间只影响排序。
- 归档先查实际输入与原始来源，避免改接新视频后把旧提示词、旧成果移到新目录。多个确切源可以共享产物，来源不足时放「来源待确认」。独立生成内容可有独立目录。仅作参考的附件仍可在平铺列表中找到。
- 同一来源、同一处理分组反复运行时保留多个版本，区分当前成果和历史产物。`data.outputDirectories[port]` 取 `root` 或 `process`。转码、识别、提示词等中间结果通常在「过程文件」。目录是逻辑视图，重命名显示目录无需移动大文件。
- [COS 存储](app/canvas/cos-storage.js) 从设置读取 `COS_OUTPUT_PREFIX`，再按项目、来源等构建对象路径。`data.outputCos[port]` 单独控制该产物是否自动上传。文件页可手动上传，已同步项会跳过。云端管理受配置前缀和权限限制，上传产物、云识别暂存、浏览删除云文件是三种不同操作。
- 新上传的成果沿用文件管理中的素材文件夹、过程文件分类和带版本号的文件名。项目目录保留短标识；重名或没有权限检查重名时会另外建立副本目录。已上传文件及失败重试沿用原路径。
- 在「COS 云端文件」或已上传的单文件详情中点击「复制公网链接」，即可分享带签名的公网地址，默认有效期 7 天，可通过设置项 `COS_SHARE_EXPIRES_SEC`（或同名环境变量）在 60 秒到 30 天之间调整。持有链接的人可以直接读取该文件。受管工作区不开放这一操作。
- 清理前区分 `upload/` 中仍被项目和 PR 引用的文件、`output/` 中的配方与构建缓存、`release/` 中的安装产物。避免依靠文件年龄批量删除仍被引用的媒体。旧版清理脚本不作为画布运行的必需步骤。

## 配置与发行

### 模型和本机工具

1. 通过「系统设置」添加模型源、协议、服务地址、凭据和模型 ID，声明文本、图片等能力。按任务选择模型。OpenAI 兼容、Anthropic、Gemini 的请求和返回各由适配器处理。密钥只在服务端使用。
2. 拆条的观点提取任务绑定 `cutUnits`，未绑定时优先沿用智能海选。后续三个任务分别绑定 `cutScan`、`cutRank`、`cutEdit`。未显式绑定时检查 `smartCut → clips → summary`。节点可选择具体模型。先核对上下文容量与最大输出，再设置并发。模型和云识别调用可能计费。[任务绑定](config/ai.js)
3. 云识别需要 COS 存储桶、地域和访问凭据，阿里云还需对应识别配置。先在设置中验证配置。本机路径单独维护，迁移后检查 FFmpeg、Python、Whisper、Pyannote、Chrome 和降噪工具。工具目录和整合版剪辑运行库的发现逻辑不同。
4. 普通设置 JSON 可迁移服务参数、模型源、任务绑定和工具路径。导入时模型源列表与绑定会替换当前列表。先备份并核对目标设备。桌面版禁止明文密钥导出。不要将密钥写进节点提示词、可移植工作流、测试数据或日志。

### 受管桌面配置

管理员在自己的工作区验证云端和 AI 服务，在「加密配置」选择授权模型、有效期和 COS 管理权限。使用独立的至少 12 位口令导出 `LiveFlow.config`。在用户实际使用的 Windows 账户里由管理员导入，替换服务配置，保留本机路径和项目。普通用户只看到授权服务摘要。更新配置时先解锁管理界面。请另建测试账户验证，避免误把管理员工作区切换成受管模式。

[本地保险库](app/canvas/local-vault.js) 对配置包采用 scrypt 派生密钥及 AES-256-GCM 认证加密。桌面端用 Electron safeStorage 保护随机本机密钥，设置库将 [本机工具路径](app/canvas/local-paths.js) 单独保留。[受管策略](app/canvas/managed.js) 约束模型选择、配置展示和敏感信息输出。普通访问密码可在设置内修改，修改后需重新登录。

该设计不需要额外的密钥服务器。它保护常规界面和静态配置，不能保证在用户完全控制的电脑上永远无法提取密钥。项目、媒体、旧日志和旧导出文件没有整体加密。使用独立、最小权限的服务凭据，设置服务商侧额度和撤销机制。备份时保留完整工作区，不单独删除 `workspace.key`，跨机器迁移使用管理员配置包。

### 打包与部署

| 命令 | 产物与前提 |
| --- | --- |
| `npm run desktop:pack` | 构建前端并生成未安装目录，用于先测 Electron 启动 |
| `npm run desktop:build` | Windows x64 标准 NSIS 包，`release/LiveFlow-Setup-<版本>-x64.exe`，不附带整套大模型环境 |
| `npm run desktop:offline` | 先准备本地运行库，校验模型和 CUDA 文件，再生成 `release/large-v2/` 下的整合发行包 |
| `npm run server:start` | 先构建前端。用 `LIVEFLOW_HOME`、`LIVEFLOW_HOST`、`LIVEFLOW_PORT` 指定持久目录、监听地址和端口 |
| `docker compose up -d --build` | [Compose](compose.yml) 默认映射 `127.0.0.1:3000`，卷挂在 `/var/lib/liveflow`。[镜像](Dockerfile) 含 FFmpeg、Chromium、中文字体，不含 Windows 拆条运行库或本地 GPU 模型 |

**整合包构建前提**。[stage-runtime.py](desktop/stage-runtime.py) 从 `data/tools/` 读取 `python/cpython-3.11.16-windows-x86_64-none`、`asr-venv/Lib/site-packages`、`ffmpeg/6.1.1` 和 `stt/large-v2`。它依赖构建机已经具备的模型、Python 包、NVIDIA DLL 和 VC++ 运行库，校验模型哈希，并实际以 CPU/int8 加载。仅执行 npm 安装无法补齐这些大文件。

[package-runtime.py](desktop/package-runtime.py) 把模型权重及选中的 CUDA DLL 放在安装程序旁的 Runtime 目录，用 NSIS 安装时复制到应用资源。用户应先完整解压，保持安装程序和 Runtime 相邻。安装完成并验证内置环境后，可以清理安装包解压目录。保留应用安装目录内的运行库和用户工作区。升级需另测配置、模型、CUDA 与历史项目能否沿用，切勿把标准安装包视作自动保留离线环境的增量包。

服务器版首次设置密码文件位于 `<home>/data/initial-admin-password.txt`。服务是共享工作区，尚无用户间的租户隔离。外网部署应放在带认证的 HTTPS 反向代理之后，保留 Host，传递 X-Forwarded-Proto，并将 `LIVEFLOW_TRUST_PROXY` 设为实际可信代理层数。开发服务只供本机使用。

## 验收清单

从仓库根目录执行以下检查。前两项覆盖画布后端和前端构建，后两项独立检查识别工作进程以及 PR 面板代码。自动化测试不会代替真实的 GPU、云服务或 Premiere 导入验收。

```powershell
npm run canvas:test
npm run canvas:build
python script/canvas_asr.test.py
node premiere/test.cjs
```

| 场景 | 通过条件 |
| --- | --- |
| 新工作区 | 离线自检通过，刷新后可重新打开，旧 revision 不能覆盖新图 |
| 分支与恢复 | 两个就绪分支重叠执行，汇合等待两者。只跑下游能准备文字提示词，不重新调用已有 ASR |
| 文件管理 | A 原片重跑两次仍在首次上传目录。改接 B 后，A 的结果、旧提示词和版本 ZIP 不串到 B |
| 识别与精修 | 编号 0 保留，标点重复时间不生成空词。17 字限制只高亮超出部分。切分、前后合并、撤销、保存及恢复可用 |
| 多人对话 | 主持人提问和其他嘉宾插话在音视频与字幕同时移除。同一条“对。”出现两个编号只排除此段。整场没编号时严格模式明确报错 |
| 模型异常 | 超长海选可拆批，精剪截断调整预算，单条坏 JSON 不丢掉其他有效条目。取消时不再派发新调用 |
| 剪辑 | 上述 35 秒算例成立。审核改变起止、主讲人和删除范围后，服务端重算，超时长或过期提交被拒绝 |
| 便携交付 | 不渲染模式仍有完整原视频、音轨、SRT、XML、项目描述和清单。换路径解压后 PR 能重连，图片字幕和可编辑字幕不重复，尾部无额外静帧 |
| 配置与升级 | 普通用户能调用授权服务，看不到明文配置。本机路径可调。独立机器测试标准包和离线包，确认升级后可打开旧项目 |

### 故障定位

| 现象 | 首先检查 | 恢复入口 |
| --- | --- | --- |
| 提示上游无有效成果 | 依赖是否 stale、接线端口是否正确、原文件是否还在 | 从最早失效的处理节点运行 |
| 有句字幕但无词时间 | 同批 transcript 有没有 words，字幕是否被改写，审核选择是否为逐词 | 数据还在时从海选重建映射。只有云端未返回必要信息时才考虑重新识别 |
| 单人模式无法继续 | 整场编号是否可用，SRT 和 transcript 是否来自同批，是否存在未对齐的精修句 | 先检查原始 SRT 和拆分结果，再决定是否重跑识别 |
| 模型没返回正文 | 检查停止原因、输出额度、推理用量、服务协议及上下文。不要把隐藏推理作为正文 | 海选、评审成功后直接从逐条精剪重试 |
| PR 无声、无字幕或媒体离线 | 是否完整解压，XML 是否引用原片，是否选了 edit XML 却未创建字幕轨 | 重连媒体并用助手补建字幕，保留既有精修序列 |
| 安装后仍缺运行库 | 确认标准包或整合包、安装源 Runtime、应用资源、驱动、模型以及实际工具路径 | 分别验证 CPU 识别、GPU 识别和媒体导出 |

新增节点时同步修改节点目录、参数定义、执行适配器、端口兼容规则、结果来源和测试。新增跨端算法优先使用共享模块。发布前用未配置开发者环境的账户复跑上述流程，并记录实际验证的平台与未覆盖项。
