# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------
# Java BFF（Backend For Frontend）—— Spring Boot 3.3.6 / Java 17
# 单 jar 交付：frontend-maven-plugin 在 package 阶段把 agency-web (React SPA)
# 用受管 Node 20 构建进 target/classes/static，最终打进同一个可执行 jar。
# 构建上下文必须是仓库根目录：
#   docker build -f java-web/Dockerfile -t spro-java-bff:latest .
# ---------------------------------------------------------------------------

# ---------- 阶段 1：Maven 构建（含受管 Node 编译 SPA） ----------
FROM maven:3.9-eclipse-temurin-17 AS build
WORKDIR /build

# 先只复制 pom，利用层缓存预下载 Maven 依赖
COPY java-web/pom.xml ./
# 国内网络直连 Maven Central 易截断，构建走阿里云镜像
COPY deploy/maven-settings.xml /root/.m2/settings.xml

# frontend-maven-plugin 需要 agency-web 源码；先复制清单让依赖解析稳定
COPY java-web/agency-web/package.json java-web/agency-web/package-lock.json ./agency-web/

# 复制 Java 源码与前端源码
COPY java-web/src ./src
COPY java-web/agency-web ./agency-web

# package：mvn 会依次执行 install-node-and-npm -> npm ci -> npm run build -> spring-boot:repackage
# TZ=UTC 与 surefire 配置一致，避免时间相关用例/序列化偏差
RUN TZ=UTC mvn -B -q -DskipTests package

# ---------- 阶段 2：运行时镜像（仅 JRE + jar） ----------
FROM eclipse-temurin:17-jre-jammy AS runtime
ENV TZ=UTC \
    SERVER_PORT=8080 \
    JAVA_OPTS=""
WORKDIR /app

COPY --from=build /build/target/admin-web-*.jar /app/app.jar

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --start-period=40s --retries=5 \
  CMD wget -q --spider http://127.0.0.1:8080/api/ping 2>/dev/null || exit 1

# 环境变量由 compose 注入：NODE_BASE_URL / REDIS_HOST / INTERNAL_API_SECRET 等
# application.yml 已用 ${VAR:default} 占位，容器网络内用服务名覆盖默认值
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar /app/app.jar"]
