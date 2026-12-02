package com.example.adminweb.search;

import com.example.adminweb.web.ApiResult;
import com.example.adminweb.web.Sessions;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * S3 / T3-d + T4 —— 搜索 API 的 BFF 门面。
 *
 * <p>浏览器只访问同源的 {@code /api/search/**}，由本控制器：
 * <ol>
 *   <li>做入参校验（keyword 长度、page/size 边界、sort 白名单）——防止把非法参数透传到 ES；</li>
 *   <li>做 BFF 层限流（{@link SearchRateLimiter}），Node 侧还有 Redis 限流双层保护；</li>
 *   <li>带上用户 Bearer token 转发到 Node，Node 的 requirePermission 做真正的鉴权与数据隔离；</li>
 *   <li>把 Node/ES 的异常翻译成前端可识别的包络错误码，便于搜索页展示"服务暂不可用 + 重试"。</li>
 * </ol>
 *
 * <p>红线：本类**不直接连 ES**，ES 凭据止于 Node 进程；也不改 P1 的 ConfigProvider / P2 的通用组件。
 */
@RestController
public class SearchController {

    private final SearchProxyClient proxy;
    private final SearchProperties properties;
    private final SearchRateLimiter limiter;

    public SearchController(SearchProxyClient proxy, SearchProperties properties, SearchRateLimiter limiter) {
        this.proxy = proxy;
        this.properties = properties;
        this.limiter = limiter;
    }

    /** GET /api/search/query —— 主搜索 */
    @GetMapping("/api/search/query")
    public ApiResult<JsonNode> query(
            @RequestParam(required = false, defaultValue = "") String keyword,
            @RequestParam(required = false, defaultValue = "1") int page,
            @RequestParam(required = false, defaultValue = "20") int size,
            @RequestParam(required = false) String kind,
            @RequestParam(required = false) String city,
            @RequestParam(required = false) String province,
            @RequestParam(required = false) String status,
            @RequestParam(name = "min_price", required = false) String minPrice,
            @RequestParam(name = "max_price", required = false) String maxPrice,
            @RequestParam(required = false, defaultValue = "relevance") String sort,
            @RequestParam(required = false, defaultValue = "false") boolean explain,
            @RequestParam(name = "agg_size", required = false) Integer aggSize,
            HttpServletRequest request) {
        ensureEnabled();
        checkLimit(request);
        validate(keyword, page, size, sort, minPrice, maxPrice);

        Map<String, String> query = new LinkedHashMap<>();
        query.put("keyword", keyword.trim());
        query.put("page", String.valueOf(page));
        query.put("size", String.valueOf(size));
        query.put("kind", kind);
        query.put("city", city);
        query.put("province", province);
        query.put("status", status);
        query.put("min_price", minPrice);
        query.put("max_price", maxPrice);
        query.put("sort", sort);
        query.put("explain", String.valueOf(explain));
        if (aggSize != null) query.put("agg_size", String.valueOf(aggSize));

        return ApiResult.ok(proxy.get("/query", query, Sessions.requireToken(request)));
    }

    /** GET /api/search/suggest —— 下拉联想 */
    @GetMapping("/api/search/suggest")
    public ApiResult<JsonNode> suggest(
            @RequestParam String prefix,
            @RequestParam(required = false) Integer limit,
            HttpServletRequest request) {
        ensureEnabled();
        checkLimit(request);
        if (prefix == null || prefix.isBlank() || prefix.length() > 50) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "联想前缀长度须为 1-50");
        }
        Map<String, String> query = new LinkedHashMap<>();
        query.put("prefix", prefix.trim());
        query.put("limit", String.valueOf(limit != null && limit > 0 ? Math.min(limit, 20) : properties.suggestLimit()));
        return ApiResult.ok(proxy.get("/suggest", query, Sessions.requireToken(request)));
    }

    /** GET /api/search/analytics —— 聚合分析 */
    @GetMapping("/api/search/analytics")
    public ApiResult<JsonNode> analytics(
            @RequestParam(required = false, defaultValue = "") String keyword,
            @RequestParam(required = false) String kind,
            @RequestParam(required = false) String city,
            @RequestParam(name = "agg_size", required = false) Integer aggSize,
            HttpServletRequest request) {
        ensureEnabled();
        checkLimit(request);
        Map<String, String> query = new LinkedHashMap<>();
        query.put("keyword", keyword == null ? "" : keyword.trim());
        query.put("kind", kind);
        query.put("city", city);
        if (aggSize != null) query.put("agg_size", String.valueOf(Math.min(Math.max(aggSize, 1), 50)));
        return ApiResult.ok(proxy.get("/analytics", query, Sessions.requireToken(request)));
    }

    /** GET /api/search/hot-words —— 热词榜 */
    @GetMapping("/api/search/hot-words")
    public ApiResult<JsonNode> hotWords(HttpServletRequest request) {
        ensureEnabled();
        return ApiResult.ok(proxy.get("/hot-words", Map.of(), Sessions.requireToken(request)));
    }

    /** GET /api/search/history —— 个人搜索历史 */
    @GetMapping("/api/search/history")
    public ApiResult<JsonNode> history(HttpServletRequest request) {
        ensureEnabled();
        return ApiResult.ok(proxy.get("/history", Map.of(), Sessions.requireToken(request)));
    }

    /** GET /api/search/status —— ES 健康 + 同步状态 */
    @GetMapping("/api/search/status")
    public ApiResult<JsonNode> status(HttpServletRequest request) {
        ensureEnabled();
        return ApiResult.ok(proxy.get("/status", Map.of(), Sessions.requireToken(request)));
    }

    /** POST /api/search/admin/rebuild —— 全量重建索引（需 route:line:update） */
    @PostMapping("/api/search/admin/rebuild")
    public ApiResult<JsonNode> rebuild(HttpServletRequest request) {
        ensureEnabled();
        return ApiResult.ok(proxy.post("/admin/sync/rebuild", Sessions.requireToken(request)));
    }

    /** POST /api/search/admin/replay —— 重放死信 */
    @PostMapping("/api/search/admin/replay")
    public ApiResult<JsonNode> replay(HttpServletRequest request) {
        ensureEnabled();
        return ApiResult.ok(proxy.post("/admin/sync/replay", Sessions.requireToken(request)));
    }

    /** GET /api/search/bigdata/query —— T6 百万数据压测入口 */
    @GetMapping("/api/search/bigdata/query")
    public ApiResult<JsonNode> bigdataQuery(
            @RequestParam String keyword,
            @RequestParam(required = false, defaultValue = "20") int size,
            HttpServletRequest request) {
        ensureEnabled();
        checkLimit(request);
        if (keyword == null || keyword.isBlank() || keyword.length() > 100) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "关键词长度须为 1-100");
        }
        Map<String, String> query = new LinkedHashMap<>();
        query.put("keyword", keyword.trim());
        query.put("size", String.valueOf(Math.min(Math.max(size, 1), 100)));
        return ApiResult.ok(proxy.get("/bigdata/query", query, Sessions.requireToken(request)));
    }

    private void ensureEnabled() {
        if (!properties.enabled()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "搜索功能已关闭");
        }
    }

    private void checkLimit(HttpServletRequest request) {
        String key = Sessions.requireToken(request);
        if (!limiter.allow(key, properties.rateLimitPerMinute())) {
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "搜索过于频繁，请稍后重试");
        }
    }

    private static void validate(String keyword, int page, int size, String sort, String minPrice, String maxPrice) {
        if (keyword != null && keyword.length() > 100) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "关键词最长 100 字符");
        }
        if (page < 1 || page > 10000) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "页码超出范围");
        if (size < 1 || size > 100) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "每页条数须为 1-100");
        if (!java.util.Set.of("relevance", "price_asc", "price_desc", "title_asc").contains(sort)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "排序字段不合法");
        }
        parseMoney(minPrice, "最低价");
        parseMoney(maxPrice, "最高价");
    }

    private static void parseMoney(String value, String label) {
        if (value == null || value.isBlank()) return;
        try {
            double parsed = Double.parseDouble(value);
            if (parsed < 0 || !Double.isFinite(parsed)) throw new NumberFormatException();
        } catch (NumberFormatException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, label + "不合法");
        }
    }

    /*
     * 异常翻译统一交给 web/GlobalExceptionHandler：
     *   NodeApiException        -> 原样透传 code/message（含 401/403 会话语义）
     *   NodeUnavailableException -> 50300「后端服务暂不可用，请稍后重试」
     *   ResponseStatusException  -> 10001 参数错误 / 20014 限流
     * 搜索页据此展示"无结果 / 服务暂不可用 + 重试"两种状态（T4 前端状态要求）。
     */
}
