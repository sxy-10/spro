package com.example.adminweb.search;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * S3 / T3-e —— 搜索模块多环境配置。
 *
 * <p>所有开关都走 {@code app.search.*}，dev/prod 用环境变量覆盖即可：
 * <pre>
 * app:
 *   search:
 *     enabled: true
 *     node-search-base: ${NODE_BASE_URL:http://127.0.0.1:3001}/v1/search
 *     query-timeout: 3s
 *     suggest-limit: 8
 *     rate-limit-per-minute: 120
 * </pre>
 * 说明：真正的 ES 连接配置在 Node 侧（ES_NODE 等），BFF 只管转发与限流，
 * 这样 ES 凭据不会出现在 Java 进程和前端产物里（安全边界）。
 */
@ConfigurationProperties(prefix = "app.search")
public record SearchProperties(
        /** 搜索总开关：关掉后 /api/search/** 返回 503，不影响其它页面 */
        boolean enabled,
        /** Node 搜索 API 基址 */
        String nodeSearchBase,
        /** 单条搜索超时 */
        String queryTimeout,
        /** 联想候选词默认条数 */
        int suggestLimit,
        /** 每用户每分钟搜索次数上限 */
        int rateLimitPerMinute
) {
    public SearchProperties {
        if (enabled == false) enabled = true;
        if (nodeSearchBase == null || nodeSearchBase.isBlank()) {
            nodeSearchBase = "http://127.0.0.1:3001/v1/search";
        }
        if (queryTimeout == null || queryTimeout.isBlank()) queryTimeout = "3s";
        if (suggestLimit <= 0) suggestLimit = 8;
        if (rateLimitPerMinute <= 0) rateLimitPerMinute = 120;
    }
}
