# DuckStrat × PakePlus Android

本目录提供 PakePlus-Android 的通知补丁、无秘密配置示例与 DuckStrat 图标。APK 顶层加载 `https://duckstrat.com/dashboard`，不打包本地 `dist`，从而沿用现有 Cookie、`/api`、WebSocket 和 SSE 的同源链路。

## 能力边界

- Android 13+ 在用户点击通知铃铛后请求 `POST_NOTIFICATIONS`；更早版本只检查系统通知开关。`price_alerts` channel 启动即创建，权限状态同时检查运行时权限、应用总开关和 channel importance。
- 是否请求过/曾获得权限由原生 SharedPreferences 持久化，WebView 重启后仍可直接区分 default/denied/granted。Web 请求 ID 支持旧 WebView 回退，30 秒无回调会清理并收敛为 denied。
- 价格预警通过 `window.JsBridge` 转为 Android 系统通知，点击通知进入 `/alerts?symbol=...`。
- Web 与原生通知不会同时发送；预警按 `AlertEntry.id` 去重，断线/恢复可见时通过历史补拉补偿。
- 本地通知只覆盖 App 前台及退到后台但进程仍存活的场景。进程被杀后，只有另行配置现有 Webhook（Server酱/企业微信/飞书/自定义服务）才能继续收到进程外提醒；本补丁不包含 FCM、厂商推送或常驻服务。
- 旧价格预警的规则、历史和 Webhook 保持既有共享语义；`/api/alerts/structure` 的结构预警规则、命中历史和通知配置按账号隔离。APK 化本身不改变两种预警各自的权限边界。
- 服务端现有 GeoIP/Origin 策略保持不变。目标网络必须先能正常访问并登录 `https://duckstrat.com`；APK 不是绕过地区限制的手段。

## 上游与分支

- 上游：`Sjj1024/PakePlus-Android`
- 基准 tree/commit：`5d1e3011b0ab428ffc0490acff1b460fa3b5018e`
- 用户 fork：`codevvvv9/PakePlus-Android`
- 独立构建分支：`duckstrat-alerts`（不覆盖 fork 的 `main`）

## 重放补丁

```bash
git clone https://github.com/codevvvv9/PakePlus-Android.git
cd PakePlus-Android
git checkout 5d1e3011b0ab428ffc0490acff1b460fa3b5018e
git apply /path/to/biance-vision/deploy/pakeplus/patches/0001-native-alert-notifications.patch
cp /path/to/biance-vision/deploy/pakeplus/duckstrat-app-icon.png ./duckstrat-app-icon.png
cp /path/to/biance-vision/deploy/pakeplus/ppconfig.example.json ./scripts/ppconfig.json
pnpm install
pnpm pp:worker
./gradlew testDebugUnitTest assembleRelease --no-daemon
```

构建产物为 `app/build/outputs/apk/release/app-release.apk`。GitHub Actions 工作流还会按应用名和版本重命名并创建 Release。

## 配置说明

`ppconfig.example.json` 固定以下行为：

- `webUrl=https://duckstrat.com/dashboard`
- `safeArea=all`、非全屏、release 关闭 debug
- `clearCache=false`，保留登录 Cookie/localStorage
- `screenOn=false`，不阻止手机休眠
- 默认关闭左右滑手势，避免与 K 线拖动冲突；保留系统返回键
- 应用 ID 为 `com.duckstrat.alerts`，图标由项目原创 SVG 生成

## 签名与安全

- PakePlus fork 默认公开，不得提交 GitHub Token、账号、Webhook 完整 URL、私有证书或其他秘密。
- 上游模板包含调试性质的内置签名配置。它只能用于个人/内部测试；任何正式分发都必须换成用户自己的签名密钥，并将密钥放在本地安全存储或 GitHub Actions Secrets 中。
- 不要把生成的 keystore、密码或 base64 密钥写回本目录。
- Web 端通知适配代码必须先部署到 `https://duckstrat.com`，原生补丁才会被实际预警页面调用。

## 真机验收

至少使用一台 Android 13+ 真机：

1. 安装 release APK，验证登录、REST、WS、SSE、SPA 深链和横竖屏。
2. 点击铃铛允许权限；触发受控预警，确认前台通知和后台存活通知。
3. 拒绝权限后再点击铃铛，确认可进入系统通知设置；返回后状态正确刷新。
4. 分别冷启动/热启动点击通知，确认进入对应 `/alerts?symbol=...`，不重复补发历史通知。
5. 断网再恢复，确认同一预警只通知一次。
6. 主动杀掉进程，记录真实行为；需要此时仍收到提醒时验证独立 Webhook，而不是把本地通知描述成远程推送。

实际构建与真机结果记录在 `docs/references/mobile-android-qa.md`，未执行的项目不得标为通过。
