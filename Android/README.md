# Android 客户端

此目录是基于现有 `frontend` React 客户端和 Capacitor 的 Android Studio 工程，不包含后端服务。最低 Android 7.0（API 24），包名 `com.travel.agent.app`。

## 打开和运行

1. 安装 Node.js、JDK 21、Android Studio，以及 Android SDK Platform 36 和对应 Build Tools。
2. 在仓库的 `frontend` 目录运行 `npm ci`。此工程依赖相邻的 `frontend` 和 `shared-auth`，请保留仓库目录结构。
3. 在 Android Studio 选择 Open，打开仓库根目录下的 `Android` 文件夹。等待 Gradle 同步，选择模拟器或连接手机运行 `app`。Gradle JDK 选择 21。
4. 单独启动项目后端及数据库等服务。模拟器默认访问 `http://10.0.2.2:3001`。

## 更新前端

前端源码修改后，在仓库根目录执行 `node Android/sync-web.cjs`，或在 `frontend` 目录执行 `npm run cap:sync`，再重新运行或构建。该命令只构建并同步网页资源；新增 Capacitor 原生插件时，还需调整 Android 工程的插件配置。本工程直接引用 `frontend/node_modules`。在 `frontend` 中执行 `npm run cap:open` 可打开根目录 Android 工程。

## 真机

在 `frontend/.env.local` 设置 `VITE_API_BASE_URL=http://电脑局域网IP:3001`，执行同步命令后重新安装。手机和电脑需互通，后端监听可访问的网卡并放通端口。后端 `CORS_ORIGINS` 包含 `https://localhost`。生产环境使用 HTTPS。

生成调试 APK：在 Android Studio 选择 Build > Build APK(s)，或在本目录执行 `gradlew.bat assembleDebug`。APK 位于 `app/build/outputs/apk/debug/`。

「探索」地图使用高德 Web 端 JS API。在 `frontend/.env.local` 配置 `VITE_AMAP_KEY` 和 `VITE_AMAP_SECURITY_CODE` 后重新构建并安装 APK。Gradle 会在打包时生成地图配置，普通的网页资源同步不会覆盖它。
