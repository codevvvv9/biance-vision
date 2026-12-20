# DuckStrat × PakePlus Android

本目录提供 PakePlus-Android 的通知补丁、无秘密配置示例与 DuckStrat 图标。APK 顶层加载 `https://duckstrat.com/dashboard`，不打包本地 `dist`，从而沿用现有 Cookie、`/api`、WebSocket 和 SSE 的同源链路。因此**网页功能改动只需正常发版线上，App 无需重打**；只有原生桥接、图标、应用配置或版本号变化时才需要出新 APK。

## 能力边界

- Android 13+ 在用户点击通知铃铛后请求 `POST_NOTIFICATIONS`；更早版本只检查系统通知开关。通知 channel（id `price_alerts`，v0.1.3 起显示名「预警通知」）启动即创建，权限状态同时检查运行时权限、应用总开关和 channel importance。
- 是否请求过/曾获得权限由原生 SharedPreferences 持久化，WebView 重启后仍可直接区分 default/denied/granted。Web 请求 ID 支持旧 WebView 回退，30 秒无回调会清理并收敛为 denied。
- 价格预警通过 `window.JsBridge.showNotification(id, title, body, symbol)` 转为 Android 系统通知，点击进入 `/alerts?symbol=...`。
- 结构预警走 `window.JsBridge.showNotificationForPath(id, title, body, path)`（v0.1.3 起），点击直达 `/alerts?tab=structure&event=<事件 ID>`。原生只接受白名单内的站内路径（价格预警、结构预警列表、单条命中），其余路径不发通知、不跳转。网页先判断该方法是否存在，旧版 App 自动回退到交易对深链（落在价格预警页），所以**网页可以先于 APK 发版**。
- Web 与原生通知不会同时发送；预警按 `AlertEntry.id` 去重，断线/恢复可见时通过历史补拉补偿。
- 本地通知只覆盖 App 前台及退到后台但进程仍存活的场景。进程被杀后，只有另行配置现有 Webhook（Server酱/企业微信/飞书/自定义服务）才能继续收到进程外提醒；本补丁不包含 FCM、厂商推送或常驻服务。
- 旧价格预警的规则、历史和 Webhook 保持既有共享语义；`/api/alerts/structure` 的结构预警规则、命中历史和通知配置按账号隔离。APK 化本身不改变两种预警各自的权限边界。
- 服务端现有 GeoIP/Origin 策略保持不变。目标网络必须先能正常访问并登录 `https://duckstrat.com`；APK 不是绕过地区限制的手段。

## 上游与分支

- 上游：`Sjj1024/PakePlus-Android`
- 基准 tree/commit：`5d1e3011b0ab428ffc0490acff1b460fa3b5018e`
- 用户 fork：`codevvvv9/PakePlus-Android`
- 独立构建分支：`duckstrat-alerts`（不覆盖 fork 的 `main`）
- 当前已发布：`DuckStrat v0.1.4`，分支提交 `fa46416`；v0.1.3 对应 `ca4b74d`，v0.1.2 对应 `75487a5`
- v0.1.4 与 v0.1.3 的原生代码逐字相同，只把版本号与 `versionCode` 递增一位，用于对齐网页 v0.29.0（摆动尺度与进阶信号由网站提供，App 无需新原生能力）

## 补丁

| 文件 | 内容 | 引入版本 |
| --- | --- | --- |
| `patches/0001-native-alert-notifications.patch` | 原生通知桥接、权限请求与持久化、channel、工作流改为 release 构建 + 版本化 tag、图标、打包配置 | v0.1.0 – v0.1.2 |
| `patches/0002-structure-alert-notification-link.patch` | 结构预警按站内路径深链（白名单校验 + 点击校验）、渠道更名、`versionCode` 随版本号递增、版本 0.1.3 → 0.1.4 | v0.1.3 – v0.1.4 |

补丁按顺序叠加：0001 以基准提交为底，0002 以 0001 之后的状态为底。两个补丁重放后的文件树与构建分支 HEAD 逐字一致。

## 重放补丁

```bash
git clone https://github.com/codevvvv9/PakePlus-Android.git
cd PakePlus-Android
git checkout 5d1e3011b0ab428ffc0490acff1b460fa3b5018e
git apply /path/to/biance-vision/deploy/pakeplus/patches/0001-native-alert-notifications.patch
git apply /path/to/biance-vision/deploy/pakeplus/patches/0002-structure-alert-notification-link.patch
pnpm install
pnpm pp:worker
./gradlew testDebugUnitTest assembleRelease --no-daemon
```

构建产物为 `app/build/outputs/apk/release/app-release.apk`。

## 云端发版流程

本机没有 Gradle / Android SDK，出包走 fork 的 GitHub Actions（工作流 `build.yml`，手动触发）。流程沿用 v0.1.x 的做法，先红后绿：

```bash
# 1. 在构建分支上先提交测试（引用尚未实现的方法），推送后触发一次构建，
#    确认它只因「Unresolved reference」在 Run Native Unit Tests 步骤失败（红）
git switch duckstrat-alerts
# ...改测试...
git commit -m "test: cover <主题>" && git push origin duckstrat-alerts
gh workflow run build.yml --repo codevvvv9/PakePlus-Android --ref duckstrat-alerts
gh run list --repo codevvvv9/PakePlus-Android --branch duckstrat-alerts --limit 1
gh run watch <run-id> --repo codevvvv9/PakePlus-Android --exit-status --interval 15

# 2. 提交实现：同时把 scripts/ppconfig.json 的 android.version 升一位，再推送并触发构建（绿）
#    工作流会跑 Kotlin 单测、打 release 包，并创建 Release：tag = DuckStrat-v<version>
# 3. 校验资产并下载核对 hash
gh release view DuckStrat-v<version> --repo codevvvv9/PakePlus-Android --json assets
gh release download DuckStrat-v<version> --repo codevvvv9/PakePlus-Android --dir <新建的空目录>
shasum -a 256 <目录>/DuckStrat-v<version>.apk

# 4. 回写本仓库：生成本版补丁，并在干净上游检出上依次 git apply --check
git diff --binary <上一版提交>..HEAD > .../patches/000N-<主题>.patch
```

同步更新 `ppconfig.example.json`（与 fork 的 `scripts/ppconfig.json` 逐字一致）、本文件的补丁表与已发布版本，以及 `docs/references/mobile-android-qa.md` 的构建记录。

## 配置说明

`ppconfig.example.json` 固定以下行为：

- `webUrl=https://duckstrat.com/dashboard`
- `safeArea=all`、非全屏、release 关闭 debug
- `clearCache=false`，保留登录 Cookie/localStorage
- `screenOn=false`，不阻止手机休眠
- 默认关闭左右滑手势，避免与 K 线拖动冲突；保留系统返回键
- 应用 ID 为 `com.duckstrat.alerts`，图标由项目原创 SVG 生成
- `version` 每次发版递增。v0.1.3 起 `ppworker.cjs` 由版本号换算 `versionCode`（`主*1000000 + 次*1000 + 修订`，0.1.3 → 1003，0.1.4 → 1004），Android 才会把新包当作升级安装；v0.1.0 – v0.1.2 的 `versionCode` 均为模板默认的 1。

## 签名与安全

- PakePlus fork 默认公开，不得提交 GitHub Token、账号、Webhook 完整 URL、私有证书或其他秘密。
- 上游模板包含调试性质的内置签名配置。它只能用于个人/内部测试；任何正式分发都必须换成用户自己的签名密钥，并将密钥放在本地安全存储或 GitHub Actions Secrets 中。
- 不要把生成的 keystore、密码或 base64 密钥写回本目录。
- Web 端通知适配代码必须先部署到 `https://duckstrat.com`，原生补丁才会被实际预警页面调用。

## 真机验收

至少使用一台 Android 13+ 真机：

1. 安装 release APK，验证登录、REST、WS、SSE、SPA 深链和横竖屏。
2. 点击铃铛允许权限；触发受控预警，确认前台通知和后台存活通知。
3. 触发受控结构预警，点击通知应直接进入该条命中详情；价格预警通知仍进入价格预警页。
4. 从上一版覆盖安装当前版本（当前为 v0.1.3 → v0.1.4），确认无需卸载即可升级且登录态保留。
5. 拒绝权限后再点击铃铛，确认可进入系统通知设置；返回后状态正确刷新。
6. 分别冷启动/热启动点击通知，确认进入对应 `/alerts?symbol=...` 或命中详情，不重复补发历史通知。
7. 断网再恢复，确认同一预警只通知一次。
8. 主动杀掉进程，记录真实行为；需要此时仍收到提醒时验证独立 Webhook，而不是把本地通知描述成远程推送。

实际构建与真机结果记录在 `docs/references/mobile-android-qa.md`，未执行的项目不得标为通过。
