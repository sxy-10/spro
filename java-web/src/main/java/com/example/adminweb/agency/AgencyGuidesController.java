package com.example.adminweb.agency;

import com.example.adminweb.api.NodeApiClient;
import com.example.adminweb.web.ApiResult;
import com.example.adminweb.web.Sessions;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * B 端导游管理 BFF（S3）。
 *
 * <p>只做透传：权限由 Node 的 requireAction('guide:guide', ...) 统一把关，
 * 这里不写任何权限判断；手机号脱敏也在 Node 完成，Java 不碰原始数据。
 */
@RestController
public class AgencyGuidesController {

    private final NodeApiClient node;

    public AgencyGuidesController(NodeApiClient node) {
        this.node = node;
    }

    /** 与 Node guideInput 对齐：status 走单独的 PATCH，不在新增/编辑里。 */
    public record GuideInput(
            String name,
            String gender,
            String phone,
            String licenseNo,
            String specialty,
            String bio
    ) {
    }

    public record GuideStatus(String status) {
    }

    @GetMapping("/api/agency/guides")
    public ApiResult<JsonNode> list(@RequestParam(defaultValue = "1") int page,
                                    @RequestParam(defaultValue = "20") int size,
                                    @RequestParam(defaultValue = "-created_at") String sort,
                                    @RequestParam(required = false) String keyword,
                                    @RequestParam(required = false) String status,
                                    HttpServletRequest request) {
        Map<String, Object> params = AgencySupport.params();
        params.put("page", page);
        params.put("size", size);
        params.put("sort", sort);
        params.put("keyword", keyword);
        params.put("status", status);
        return ApiResult.ok(node.get("/v1/admin/guides" + AgencySupport.query(params),
                Sessions.requireToken(request)));
    }

    @PostMapping("/api/agency/guides")
    public ApiResult<JsonNode> create(@RequestBody GuideInput body, HttpServletRequest request) {
        Map<String, Object> payload = toPayload(body);
        return ApiResult.ok(node.post("/v1/admin/guides", payload, Sessions.requireToken(request)));
    }

    @PutMapping("/api/agency/guides/{id}")
    public ApiResult<JsonNode> update(@PathVariable String id,
                                      @RequestBody GuideInput body,
                                      HttpServletRequest request) {
        return ApiResult.ok(node.put("/v1/admin/guides/" + id, toPayload(body), Sessions.requireToken(request)));
    }

    @PatchMapping("/api/agency/guides/{id}")
    public ApiResult<JsonNode> changeStatus(@PathVariable String id,
                                            @RequestBody GuideStatus body,
                                            HttpServletRequest request) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("status", body.status());
        return ApiResult.ok(node.patch("/v1/admin/guides/" + id, payload, Sessions.requireToken(request)));
    }

    /** record 用驼峰，Node 要 snake_case；只放非空字段，避免 partial 校验把 undefined 当改动。 */
    private static Map<String, Object> toPayload(GuideInput body) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("name", body.name());
        payload.put("gender", body.gender());
        payload.put("phone", body.phone());
        payload.put("license_no", body.licenseNo());
        payload.put("specialty", body.specialty());
        payload.put("bio", body.bio());
        payload.entrySet().removeIf((entry) -> entry.getValue() == null
                || (entry.getValue() instanceof String s && s.isBlank()));
        return payload;
    }
}
