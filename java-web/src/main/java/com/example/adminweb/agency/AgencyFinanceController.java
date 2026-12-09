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
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * B 端财务对账：KPI 汇总、收支流水、退款待审批（通过 / 驳回）。
 *
 * <p>全部转发到 Node 的 admin 域（{@code /v1/admin/finance/*}、{@code /v1/admin/orders/{id}/refund/*}），
 * 权限码 {@code finance:agency:query} / {@code order:manage:update} 由 Node 侧 requireAction 校验，
 * BFF 只负责带上 Java 签发的会话令牌。
 */
@RestController
public class AgencyFinanceController {

    private final NodeApiClient node;

    public AgencyFinanceController(NodeApiClient node) {
        this.node = node;
    }

    /** 退款审批备注（通过/驳回共用，200 字以内，Node 侧 zod 再校验）。 */
    public record RefundRemark(String remark) {
    }

    @GetMapping("/api/agency/finance/summary")
    public ApiResult<JsonNode> summary(HttpServletRequest request) {
        return ApiResult.ok(node.get("/v1/admin/finance/summary", Sessions.requireToken(request)));
    }

    @GetMapping("/api/agency/finance/flows")
    public ApiResult<JsonNode> flows(@RequestParam(defaultValue = "1") int page,
                                     @RequestParam(defaultValue = "20") int size,
                                     @RequestParam(defaultValue = "-created_at") String sort,
                                     @RequestParam(required = false) String status,
                                     HttpServletRequest request) {
        Map<String, Object> params = AgencySupport.params();
        params.put("page", page);
        params.put("size", size);
        params.put("sort", sort);
        params.put("status", status);
        return ApiResult.ok(node.get("/v1/admin/finance/flows" + AgencySupport.query(params),
                Sessions.requireToken(request)));
    }

    @GetMapping("/api/agency/finance/refund-requests")
    public ApiResult<JsonNode> refundRequests(@RequestParam(required = false) String limit,
                                              HttpServletRequest request) {
        Map<String, Object> params = AgencySupport.params();
        params.put("limit", limit);
        return ApiResult.ok(node.get("/v1/admin/finance/refund-requests" + AgencySupport.query(params),
                Sessions.requireToken(request)));
    }

    @PostMapping("/api/agency/orders/{id}/refund/approve")
    public ApiResult<JsonNode> approve(@PathVariable String id,
                                       @RequestBody(required = false) RefundRemark body,
                                       HttpServletRequest request) {
        return ApiResult.ok(node.post("/v1/admin/orders/" + id + "/refund/approve",
                remark(body), Sessions.requireToken(request)));
    }

    @PostMapping("/api/agency/orders/{id}/refund/reject")
    public ApiResult<JsonNode> reject(@PathVariable String id,
                                      @RequestBody(required = false) RefundRemark body,
                                      HttpServletRequest request) {
        return ApiResult.ok(node.post("/v1/admin/orders/" + id + "/refund/reject",
                remark(body), Sessions.requireToken(request)));
    }

    private static Map<String, Object> remark(RefundRemark body) {
        Map<String, Object> payload = new LinkedHashMap<>();
        if (body != null && body.remark() != null && !body.remark().isBlank()) {
            payload.put("remark", body.remark().trim());
        }
        return payload;
    }
}
