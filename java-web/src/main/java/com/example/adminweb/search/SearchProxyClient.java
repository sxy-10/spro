package com.example.adminweb.search;

import com.example.adminweb.api.NodeApiException;
import com.example.adminweb.api.NodeUnavailableException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;

/**
 * S3 / T3-d —— BFF 到 Node 搜索 API 的唯一出口。
 *
 * <p>与 {@code NodeApiClient} 同构，但分开是因为：
 * <ul>
 *   <li>搜索是"可选增强"：ES 挂了应快速 503，不能拖垮业务接口；</li>
 *   <li>搜索 GET 请求带大量 query 参数，这里统一用 URLEncoder 编码，避免中文/空格破坏 URI；</li>
 *   <li>带用户 Bearer token，让 Node 的 requirePermission 能鉴权（数据隔离在 Node 收口）。</li>
 * </ul>
 */
@Component
public class SearchProxyClient {

    private static final ObjectMapper JSON = new ObjectMapper();

    private final RestClient client;
    private final String baseUrl;

    public SearchProxyClient(@Qualifier("nodeRestClient") RestClient client, SearchProperties properties) {
        this.client = client;
        String configured = properties.nodeSearchBase();
        if (configured == null || configured.isBlank()) configured = "http://127.0.0.1:3001/v1/search";
        // base 已含 /v1/search；后续 get("/query") / post("/admin/...") 直接拼在后面，
        // 得到完整路径 /v1/search/query。切勿在这里 strip 掉 /v1/search，否则路径会错。
        this.baseUrl = configured.endsWith("/") ? configured.substring(0, configured.length() - 1) : configured;
    }

    public JsonNode get(String path, Map<String, String> query, String token) {
        return call(HttpMethod.GET, path + encodeQuery(query), null, token);
    }

    public JsonNode post(String path, String token) {
        return call(HttpMethod.POST, path, "{}", token);
    }

    private JsonNode call(HttpMethod method, String path, String bodyJson, String token) {
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("X-Requested-With", "XMLHttpRequest");
        if (token != null && !token.isBlank()) headers.put("Authorization", "Bearer " + token);

        try {
            URI target = URI.create(baseUrl + path);
            RestClient.RequestBodySpec spec = client.method(method).uri(target)
                    .headers(h -> headers.forEach(h::set));
            if (bodyJson != null) spec = spec.contentType(MediaType.APPLICATION_JSON).body(bodyJson);
            return spec.exchange((request, response) -> {
                String text = readBody(response.getBody());
                int status = response.getStatusCode().value();
                if (text == null || text.isBlank()) {
                    if (status >= 200 && status < 300) return JSON.createObjectNode();
                    throw new NodeUnavailableException("搜索服务返回空响应（HTTP " + status + "）", null);
                }
                JsonNode envelope;
                try {
                    envelope = JSON.readTree(text);
                } catch (JsonProcessingException e) {
                    throw new NodeUnavailableException("搜索服务响应不是合法 JSON", e);
                }
                JsonNode codeNode = envelope.get("code");
                if (codeNode != null && codeNode.asInt() != 0) {
                    throw new NodeApiException(status, codeNode.asInt(),
                            envelope.path("message").asText("搜索失败"),
                            envelope.path("trace_id").asText(null));
                }
                if (status >= 400) throw new NodeApiException(status, status, "搜索服务异常（HTTP " + status + "）", null);
                return envelope.has("data") ? envelope.get("data") : envelope;
            });
        } catch (ResourceAccessException e) {
            throw new NodeUnavailableException("无法连接搜索服务：" + method + " " + path, e);
        }
    }

    private static String encodeQuery(Map<String, String> query) {
        if (query == null || query.isEmpty()) return "";
        StringBuilder builder = new StringBuilder("?");
        boolean first = true;
        for (Map.Entry<String, String> entry : query.entrySet()) {
            if (entry.getValue() == null || entry.getValue().isBlank()) continue;
            if (!first) builder.append('&');
            builder.append(URLEncoder.encode(entry.getKey(), StandardCharsets.UTF_8))
                    .append('=')
                    .append(URLEncoder.encode(entry.getValue(), StandardCharsets.UTF_8));
            first = false;
        }
        return builder.length() > 1 ? builder.toString() : "";
    }

    private static String readBody(InputStream stream) {
        try {
            return stream == null ? null : new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new NodeUnavailableException("读取搜索服务响应失败", e);
        }
    }
}
