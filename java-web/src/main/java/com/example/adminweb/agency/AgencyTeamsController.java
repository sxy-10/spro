package com.example.adminweb.agency;

import com.example.adminweb.api.NodeApiClient;
import com.example.adminweb.web.ApiResult;
import com.example.adminweb.web.Sessions;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * B 端团队管理 BFF（S3）。
 *
 * <p>只做透传：权限由 Node 的 requireAction('team:team', ...) 统一把关。
 * 创建团队时「自动收编已支付订单」是 Node 侧的事务逻辑，Java 不复制。
 */
@RestController
public class AgencyTeamsController {

    private final NodeApiClient node;

    public AgencyTeamsController(NodeApiClient node) {
        this.node = node;
    }

    public record TeamCreate(
            String routeId,
            String travelDate,
            Integer maxMembers,
            String remark
    ) {
    }

    /** 指派导游 / 状态流转 / 改人数；字段都可空，Node 只更新显式传入的项。 */
    public record TeamUpdate(
            String guideId,
            String status,
            Integer maxMembers
    ) {
    }

    @GetMapping("/api/agency/teams")
    public ApiResult<JsonNode> list(@RequestParam(defaultValue = "1") int page,
                                    @RequestParam(defaultValue = "20") int size,
                                    @RequestParam(defaultValue = "-travel_date") String sort,
                                    @RequestParam(required = false) String status,
                                    @RequestParam(required = false) String routeId,
                                    HttpServletRequest request) {
        Map<String, Object> params = AgencySupport.params();
        params.put("page", page);
        params.put("size", size);
        params.put("sort", sort);
        params.put("status", status);
        params.put("route_id", routeId);
        return ApiResult.ok(node.get("/v1/admin/teams" + AgencySupport.query(params),
                Sessions.requireToken(request)));
    }

    @GetMapping("/api/agency/teams/{no}/members")
    public ApiResult<JsonNode> members(@PathVariable String no, HttpServletRequest request) {
        return ApiResult.ok(node.get("/v1/admin/teams/" + no + "/members", Sessions.requireToken(request)));
    }

    @PostMapping("/api/agency/teams")
    public ApiResult<JsonNode> create(@RequestBody TeamCreate body, HttpServletRequest request) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("route_id", body.routeId());
        payload.put("travel_date", body.travelDate());
        payload.put("max_members", body.maxMembers());
        payload.put("remark", body.remark());
        return ApiResult.ok(node.post("/v1/admin/teams", payload, Sessions.requireToken(request)));
    }

    @PutMapping("/api/agency/teams/{no}")
    public ApiResult<JsonNode> update(@PathVariable String no,
                                      @RequestBody TeamUpdate body,
                                      HttpServletRequest request) {
        Map<String, Object> payload = new LinkedHashMap<>();
        // 只发前端显式传入的字段；null/空串一律视为「未传」，由 Node 保留原值。
        // 本页只用「指派导游」，不提供取消指派（Node 虽支持 guide_id=null，B 端不需要）。
        if (body.guideId() != null && !body.guideId().isBlank()) {
            payload.put("guide_id", body.guideId());
        }
        if (body.status() != null && !body.status().isBlank()) {
            payload.put("status", body.status());
        }
        if (body.maxMembers() != null) {
            payload.put("max_members", body.maxMembers());
        }
        return ApiResult.ok(node.put("/v1/admin/teams/" + no, payload, Sessions.requireToken(request)));
    }
}
