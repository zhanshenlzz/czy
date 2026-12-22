# 侧载源 · 无服务器版（GitHub Pages + Issue + Actions）

一个**完全不占用服务器**的 iOS 侧载源（SideStore / AltStore）：
站点是 GitHub Pages 上的静态文件，投稿是 Issue 表单，审核是打标签，发布由 Actions 自动完成。

- 前台：应用列表、搜索、分类、详情、历史版本、复制源地址、深链唤起客户端
- 后台：GitHub 的 Issue / 标签 / 协作者权限，天然多角色分权
- 数据：`docs/data/apps.json`（唯一维护入口）→ 自动派生 `source.json` 与 `manifests/*.plist`
- 安装包：存进 GitHub Release（单文件上限 2GB），不占仓库体积

## 与服务器版的区别

| 能力 | 服务器版（Node） | 本版（纯 GitHub） |
| --- | --- | --- |
| 前台浏览/搜索/详情 | ✅ | ✅ |
| 投稿 | 网页表单 | Issue 表单 |
| 审核通过/拒绝 | 后台按钮 | 打 `approved` 标签 / 打 `reject/*` 或 `/reject` 后关闭（自动回评理由模板） |
| 多管理员分权 | 自建角色 | GitHub 协作者 + 分支保护 |
| 自动解析 IPA（Bundle ID / 版本 / 图标） | ✅ | ✅（Actions 里跑同一套解析器） |
| 自动写更新日志 | ✅ | ✅ |
| 下架 / 恢复 | 后台按钮 | Actions 一键工作流，拒绝时可自动触发 |
| 费用 | 需 VPS | 0（公开仓库） |
| 实时性 | 立即 | 提交后 30–60 秒 Pages 构建 |
| 单包上限 | 受磁盘限制 | 2GB（Release 资产上限） |

## 目录结构

```
.
├─ docs/                        # Pages 发布目录（分支 main + /docs）
│  ├─ index.html                # 前台
│  ├─ app.css / app.js / favicon.png
│  ├─ data/apps.json            # ★ 唯一需要手工维护的数据文件
│  ├─ data/removed.json         # 下架归档（首次下架时自动生成，可据此恢复）
│  ├─ source.json               # 由脚本生成（不要手改）
│  ├─ icons/                    # 应用图标，由流水线写入
│  └─ manifests/                # OTA manifest，由脚本生成
├─ scripts/
│  ├─ build-source.mjs          # apps.json → source.json + manifests
│  ├─ publish-release.mjs       # Issue → 下载解析 → Release → 写回清单
│  ├─ reject.mjs                # 拒绝投稿 → 按模板回评（可自动下架）
│  ├─ takedown.mjs              # 下架（整应用 / 单版本，可删 Release）
│  ├─ restore.mjs               # 从归档恢复
│  ├─ setup-labels.mjs          # 一次性创建全部标签
│  ├─ import-releases.mjs       # 灾备：从 Release 反向重建 apps.json
│  ├─ serve.mjs                 # 本地静态预览
│  └─ lib/{ipa.cjs,gh.mjs,source.mjs}
└─ .github/
   ├─ workflows/pages.yml       # 部署 Pages
   ├─ workflows/approve.yml     # 打 approved 标签 → 发布 → 再部署
   ├─ workflows/reject.yml      # 关闭投稿 / 发 /reject → 回评 + 按原因下架
   ├─ workflows/takedown.yml    # 手动下架（Actions 里填参数运行）
   ├─ workflows/restore.yml     # 手动恢复
   └─ ISSUE_TEMPLATE/submit-app.yml
```

## 五分钟上线

1. **建仓库**：新建一个**公开**仓库（私有仓库的 Pages 需付费计划），把本项目全部文件推上去，默认分支 `main`。
2. **开 Pages**：`Settings → Pages → Build and deployment → Source` 选 **GitHub Actions**。
3. **建标签**（可选但推荐）：本地执行 `GITHUB_TOKEN=xxx GITHUB_REPOSITORY=你的用户名/仓库名 npm run labels`，
   一次性创建 `approved` / `published` / `reject/*` 等 11 个标签；也可以在网页上手动加。
4. **改配置**：编辑 `docs/data/apps.json` 的 `source` 段：

   ```json
   "source": {
     "name": "你的源名字",
     "identifier": "com.yourdomain.sideload",
     "repository": "你的用户名/仓库名",
     "publicBase": "",
     "tintColor": "#0071e3"
   }
   ```

   `repository` 必填，投稿按钮和 Issue 链接都靠它。`publicBase` 留空时按 `https://<用户名>.github.io/<仓库>/` 自动推导。
5. **提交**：push 后 `pages` 工作流自动跑，几十秒后打开 `https://<用户名>.github.io/<仓库>/`。
6. **填源地址**：站点上的「源地址」就是 `https://<用户名>.github.io/<仓库>/source.json`，粘进 SideStore 即可。

> 用了自定义域名时，务必在 `Settings → Secrets and variables → Actions → Variables` 新建 `SOURCE_BASE_URL = https://你的域名/`，
> 否则提交进仓库的 `source.json` 里的图标/下载地址会是 `github.io` 域名（部署时会被自动纠正，但仓库版本会不一致）。

## 日常流程

### 1. 投稿

访问 `…/issues/new?template=submit-app.yml`（站点的「投稿」按钮就指向这里），填写：

| 字段 | 说明 |
| --- | --- |
| 应用名称 / Bundle ID / 版本号 | Bundle ID 必须与包内一致，否则自动拒绝 |
| 分类 | 下拉选项来自 `apps.json` 的 `categories`，没有合适分类需先让维护者添加 |
| 一句话简介 | 卡片和详情页展示 |
| 安装包直链 | 必须能直接下到 `.ipa` 文件（网盘页面链接不行） |
| 更新说明 | **留空则自动生成** |
| 开发者 / 图标直链 | 可留空，自动从 IPA 里取 |

### 2. 审核

- **通过**：给 Issue 打 `approved` 标签 → `publish` 工作流启动：

  | 步骤 | 产物 | 失败表现 |
  | --- | --- | --- |
  | 下载直链 | 临时 IPA | Issue 回评「下载失败 HTTP xxx」 |
  | 解析 Info.plist | Bundle ID / 版本 / 构建 / 最低系统 / 图标 | 回评「不是有效的 ZIP / IPA」 |
  | 校验一致性 | Bundle ID 必须与表单一致 | 回评「Bundle ID 不匹配」 |
  | 建 Release + 上传 | `tag = bundleId@version` | 回评「上传资产失败」 |
  | 写回清单 | `apps.json` / `source.json` / `icons/` / `manifests/` | 回评「数据校验失败」 |
  | 关闭 Issue | 打 `published` 并关闭 | 失败时打 `publish-failed`，Issue 保持开启 |

- **拒绝**：给 Issue 打一个 `reject/*` 标签，然后 `Close as not planned`。关闭时 `reject` 工作流会自动回评一份拒绝理由模板，并加上 `rejected` 标签。不会进 `apps.json`，站点上看不到，也不需要删任何文件。

  可选的原因标签（颜色均为红，语义写在标签描述里）：

  | 标签 | 结论 | 模板里的「需要你做的」 |
  | --- | --- | --- |
  | `reject/copyright` | 版权 / 授权存疑 | 补授权证明、说明证书归属 |
  | `reject/signature` | 签名无效 / 装不上 | 用有效证书重新签名后给新直链 |
  | `reject/malware` | 安全风险 | 说明并移除可疑行为，原包不重提 |
  | `reject/incomplete` | 信息不完整 / 直链不可用 | 换成能直接下到 IPA 的直链，字段对齐 |
  | `reject/duplicate` | 重复投稿 | 提升版本号后再投 |
  | `reject/policy` | 不符合收录范围 | 说明不收的原因，不建议重提 |

  不打标签直接关，也会回一份中性模板（「未标注具体原因」+ 自查清单），不会让投稿人一无所知。

### 2.1 用 `/reject` 命令手写理由

不想建标签时，直接在 Issue 里评论：

| 写法 | 效果 |
| --- | --- |
| `/reject` | 通用模板（未标注具体原因） |
| `/reject 版权` | 命中关键词，走「版权 / 授权存疑」模板 |
| `/reject 直链返回的是网页，下不到 ipa` | 句子够长就作为「具体原因」原文写入，同时按关键词归类 |

- 只有 `OWNER` / `MEMBER` / `COLLABORATOR` 发的 `/reject` 才会生效，普通用户刷指令会被忽略；
- 执行后自动补 `rejected` 标签并关闭 Issue；
- 同一 Issue 只回评一次（评论里带隐藏标记 `<!-- reject-template -->` 去重），重复关闭不会刷屏。

### 2.2 下架与恢复

**自动**：拒绝时会按原因决定是否下架，规则写在 `reject.mjs` 里：

| 拒绝原因 | 自动处置 |
| --- | --- |
| `reject/copyright` | **整应用下架**（所有版本一起下，历史版本也消失） |
| `reject/malware` | **整应用下架** |
| `reject/policy` | **整应用下架** |
| `reject/signature` | 只下架该投稿的版本号，其他版本保留 |
| `reject/incomplete` | 只下架该投稿的版本号 |
| `reject/duplicate` | 不下架（本来就在源里） |

投稿本身没发布过（`apps.json` 里没有这个 bundle）时，什么都不会发生，模板里也不会出现「已执行的处置」段落。

**手动**：仓库 `Actions → takedown → Run workflow`，填：

| 参数 | 说明 |
| --- | --- |
| `bundle` | 必填，要下架的 Bundle ID |
| `version` | 留空 = 整应用；填版本号 = 只下这一版 |
| `reason` | `takedown` / `copyright` / `malware` / `policy` / `author` / `manual` |
| `issue_number` | 填了就在该 Issue 回评下架说明并关闭 |
| `purge` | 勾上则连 Release 安装包一起删，**原下载链接立即失效** |

命令行等价写法：

```bash
node scripts/takedown.mjs --bundle com.x.app                    # 整应用
node scripts/takedown.mjs --bundle com.x.app --version 1.2.0    # 单版本
node scripts/takedown.mjs --bundle com.x.app --issue 12 --purge # 通知 + 删包
```

下架做了三件事：从 `apps.json` 移除 → 重建 `source.json`（同时清掉失效的 manifest）→ 把被删内容快照写进 `docs/data/removed.json`。

**恢复**：`Actions → restore` 填 bundle，或 `node scripts/restore.mjs --bundle com.x.app`。
取的是该应用最近一条未恢复的归档记录，整应用或单版本都会按原样放回。

> `purge` 是唯一的不可逆操作：删掉的 Release 只能重新上传。
> 版权/恶意软件投诉建议开 `purge`；只是「先撤下来看看」则不要开，留一份证据便于申诉。

### 3. 新版本 / 回滚

- 新版本：再提一个 Issue，走同样的流程；`versions[]` 会按时间倒序累加，前台「历史版本」自动列出。
- 回滚：删掉 `apps.json` 里对应版本的条目，`npm run build` 重新生成即可（Release 资产可以留着）。
- 下架整个应用：用 `takedown` 工作流（会同时归档，便于恢复），比手改 `apps.json` 更安全。
- 改文案/分类/开发者：直接改 `apps.json` 后 `npm run build` 提交。

### 4. 手动录入（不走 Issue）

在 `apps.json` 的 `apps[]` 里追加：

```json
{
  "bundleIdentifier": "com.example.app",
  "name": "示例",
  "developerName": "Example Studio",
  "category": "c_dev",
  "localizedDescription": "一句话简介",
  "icon": "icons/com.example.app.png",
  "versions": [
    {
      "version": "1.0.0",
      "build": "100",
      "date": "2026-12-22T10:00:00Z",
      "size": 1234567,
      "minOSVersion": "16.0",
      "downloadURL": "https://github.com/owner/repo/releases/download/com.example.app@1.0.0/example-1.0.0.ipa",
      "notes": "首次收录"
    }
  ]
}
```

然后 `npm run build`（会校验字段并生成 `source.json`、`manifests/`）。

### 4.1 更新公告（`news`）

客户端（SideStore / AltStore / BariStore）列表顶部的「公告」取自 `source.json` 的 `news` 数组，内容在 `apps.json` 顶层的 `news[]` 里维护：

```json
{
  "identifier": "czy-launch-2026-12-22",
  "title": "标题",
  "caption": "正文，纯文本或 Markdown",
  "date": "2026-12-22",
  "tintColor": "#0071e3",
  "url": "https://zhanshenlzz.github.io/czy/",
  "notify": false
}
```

约束：`date` 必须是 `YYYY-MM-DD`（带时间会校验失败）；`identifier` 全局唯一（重复会报错）；`notify: true` 会让客户端推送通知，默认 `false`；`tintColor` 写入 `source.json` 时会自动去掉 `#`（BariStore 官方源就是这种写法）。

## 自动更新日志规则

投稿者留空「更新说明」时按差异生成，并在前台打上 `自动生成` 标记：

| 情况 | 生成内容 |
| --- | --- |
| 首个版本 | `v1.0.0（构建 100）首次收录` / `安装包 8.4 MB · 最低 iOS 16.0` / `开发者 xxx` |
| 后续版本 | `版本 v1.0.0 → v1.1.0` / `构建号 100 → 110` / `安装包 8.4 MB → 9.1 MB（+720 KB，+8%）` / 最低系统或开发者变化 |

想手写就在表单里填「更新说明」，系统不会覆盖。

## 多管理员分权

GitHub 自带的权限体系直接对应：

| 需求 | 做法 | 效果 |
| --- | --- | --- |
| 只让某几个人能审核 | `Settings → Collaborators` 只给这几个人 `Write` | 只有他们能打标签/关闭 Issue |
| 只读协作者 | 给 `Read` | 能看代码，不能打标签，无法触发发布 |
| 谁审核的要有记录 | 看 Issue 时间线 | `labeled approved by @xxx` 就是审计日志 |
| 防止直接改 main | `Settings → Branches → 保护 main` | 清单只能通过 PR 或 bot 提交 |
| 限制谁能合并 | 开 `Require pull request reviews` | 双人复核 |

> 注意：启用分支保护后，`approve.yml` 用 `GITHUB_TOKEN` 的 push 可能被拦。
> 两种情况处理：① 允许 `sideload-bot` 绕过（Ruleset 里加 bypass）；② 改用个人访问令牌（PAT）作为 `secrets.PUBLISH_TOKEN`。

## 本地开发

```bash
npm run build -- --base http://localhost:8099/   # 生成 source.json / manifests
npm run dev                                      # http://localhost:8099/
npm run check                                    # 只校验数据
```

演练一次完整发布（不需要 token）：

```bash
DRY_RUN=1 GITHUB_REPOSITORY=demo/demo \
ISSUE_NUMBER=1 ISSUE_BODY_FILE=/tmp/issue.md \
SOURCE_BASE_URL=http://localhost:8099/ \
node scripts/publish-release.mjs
```

`ISSUE_BODY_FILE` 就是 Issue 正文（`### 字段名` + 内容），把「安装包直链」换成**本地路径**即可离线跑通解析与写库。

## 灾备

`apps.json` 被误删或写坏时，从 Release 反向重建：

```bash
GITHUB_TOKEN=xxx GITHUB_REPOSITORY=owner/repo node scripts/import-releases.mjs --dry   # 先看
GITHUB_TOKEN=xxx GITHUB_REPOSITORY=owner/repo node scripts/import-releases.mjs        # 再写
```

人工维护的简介、分类、图标会保留，只补版本记录。

## 已知边界

1. **单包 2GB**：Release 资产上限，超过需要外部直链（但那样资产就不受你控制）。
2. **Pages 有流量/体积软限制**：官方对站点体积与月带宽有上限，安装包走 Release 而不是 Pages，就是为了避开它。
3. **外部直链会失效**：投稿人给的第三方链接若过期，重跑流水线会失败——归档到 Release 后就不再依赖原链接。
4. **图标存在 `Assets.car` 里**：部分包无法自动提取，会退回默认图标，此时填「图标直链」。
   包里能直接取到 PNG 时，会自动把 Apple 私有 CgBI 图标转成标准 PNG（否则浏览器与 SideStore 都渲染不出来）。

4.1 **Release 资产名只支持 ASCII**：GitHub 会剥掉中文，纯中文应用名会退回 Bundle ID，例如 `com.phoenix.video-7.4.5.ipa`。
5. **网页直装依赖签名**：`itms-services` 只能装**签名有效**的包（企业签/超级签/自签描述文件），否则系统会报「无法安装」。SideStore 侧载场景不受此限。
6. **Pages 缓存**：`source.json` 有约 1–2 分钟 CDN 缓存，发布后客户端刷新可能稍晚看到新版。
7. **仓库不能太大**：不要把 IPA 提交进 Git，只放 Release。
8. **私有仓库**：Pages 需要付费计划，且 `approved` 标签流程对公众不可见。
9. **下架不等于删包**：不勾 `purge` 时 Release 资产仍在，知道精确链接的人还能下载到（只是不再被源索引）。真要断链必须 `purge`。

## 常见错误对照

| Issue 回评 | 原因 | 处理 |
| --- | --- | --- |
| `下载失败 HTTP 403/404` | 直链失效、需要登录、或指向网盘页面 | 换可公开下载的直链 |
| `不是有效的 ZIP / IPA` | 下到的是 HTML 错误页或被截断 | 检查直链是否返回真实文件 |
| `Bundle ID 不匹配：表单填 A，安装包实际 B` | 表单填错 | 改表单后重新打标签 |
| `分类「x」不存在` | 分类未在 `apps.json` 登记 | 先加分类，再重新打标签 |
| `版本 x 已发布且安装包大小一致` | 重复投稿 | 无需处理；确实是新包就提升版本号 |
| 流水线成功但站点没变 | Pages 构建失败或分支保护拦截 | 看 Actions 里的 `pages` 任务日志 |
| 下架后客户端还看得到 | 客户端缓存了旧 `source.json` | 下拉刷新源，或等 1–2 分钟 CDN 过期 |
| `takedown` 报「没有这个 bundle」 | Bundle ID 拼错，或该应用本来就没发布过 | 核对 `apps.json` 里的 `bundleIdentifier` |

## License

自用项目，未附带许可协议；第三方应用的分发权由投稿人与维护者自行确认。