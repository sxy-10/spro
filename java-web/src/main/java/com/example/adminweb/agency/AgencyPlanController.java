package com.example.adminweb.agency;

import com.example.adminweb.api.NodeApiClient;
import com.example.adminweb.web.ApiResult;
import com.example.adminweb.web.Sessions;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * B 端 AI 行程规划 BFF（S3，分工外补做）。
 *
 * <p>Node 侧 /v1/plans 已有完整能力（planner.ts + DeepSeek），本控制器只透传，
 * 不复制任何规划算法。权限由 Node 的 requirePermission('itinerary:plan:*') 把关；
 * AGENCY_ADMIN 的授权由 database/28_agency_plan_permission.sql 提供。
 *
 * <p>注意：行程数据按「当前登录用户」隔离（Node 用 res.locals.user.id），
 * B 端管理员生成的方案归属自己，这是复用 C 端接口的自然结果，不是缺陷。
 */
@RestController
public class AgencyPlanController {

    private final NodeApiClient node;

    public AgencyPlanController(NodeApiClient node) {
        this.node = node;
    }

    /** 与 Node planInput 对齐；start_date/end_date 必须是 ISO datetime（无时区偏移）。 */
    public record PlanCreate(
            String destination,
            String startDate,
            String endDate,
            String budget,
            java.util.List<String> tags,
            String prompt
    ) {
    }

    public record PlanPatch(String title, String instruction) {
    }

    @GetMapping("/api/agency/plans")
    public ApiResult<JsonNode> list(@RequestParam(defaultValue = "1") int page,
                                    @RequestParam(defaultValue = "20") int size,
                                    @RequestParam(defaultValue = "-created_at") String sort,
                                    @RequestParam(required = false) String status,
                                    HttpServletRequest request) {
        Map<String, Object> params = AgencySupport.params();
        params.put("page", page);
        params.put("size", size);
        params.put("sort", sort);
        params.put("status", status);
        return ApiResult.ok(node.get("/v1/plans" + AgencySupport.query(params), Sessions.requireToken(request)));
    }

    @GetMapping("/api/agency/plans/{id}")
    public ApiResult<JsonNode> detail(@PathVariable String id, HttpServletRequest request) {
        return ApiResult.ok(node.get("/v1/plans/" + id, Sessions.requireToken(request)));
    }

    @PostMapping("/api/agency/plans")
    public ApiResult<JsonNode> create(@RequestBody PlanCreate body, HttpServletRequest request) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("destination", body.destination());
        payload.put("start_date", body.startDate());
        payload.put("end_date", body.endDate());
        payload.put("budget", body.budget());
        payload.put("tags", body.tags());
        payload.put("prompt", body.prompt());
        payload.entrySet().removeIf((entry) -> entry.getValue() == null
                || (entry.getValue() instanceof String s && s.isBlank()));
        // 生成要等 DeepSeek 出完整行程，可能几十秒，必须走放宽读超时的长链路。
        return ApiResult.ok(node.postLong("/v1/plans", payload, Sessions.requireToken(request)));
    }

    @PatchMapping("/api/agency/plans/{id}")
    public ApiResult<JsonNode> patch(@PathVariable String id,
                                     @RequestBody PlanPatch body,
                                     HttpServletRequest request) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("title", body.title());
        payload.put("instruction", body.instruction());
        payload.entrySet().removeIf((entry) -> entry.getValue() == null
                || (entry.getValue() instanceof String s && s.isBlank()));
        // 优化同样会调 DeepSeek 重新生成，走长超时链路。
        return ApiResult.ok(node.patchLong("/v1/plans/" + id, payload, Sessions.requireToken(request)));
    }

    @DeleteMapping("/api/agency/plans/{id}")
    public ApiResult<JsonNode> delete(@PathVariable String id, HttpServletRequest request) {
        // Node 的 DELETE 走写管道（要签名 + 幂等键），返回 204 空体；NodeApiClient 会解成 null。
        return ApiResult.ok(node.delete("/v1/plans/" + id, Sessions.requireToken(request)));
    }

    /** 导出落库：body 是完整的 appItinerary（大嵌套对象），原样透传交给 Node 的 zod 校验。 */
    @PostMapping("/api/agency/plans/snapshot")
    public ApiResult<JsonNode> snapshot(@RequestBody JsonNode body, HttpServletRequest request) {
        return ApiResult.ok(node.post("/v1/plans/snapshot", body, Sessions.requireToken(request)));
    }
}
