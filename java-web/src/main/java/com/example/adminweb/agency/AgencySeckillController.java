package com.example.adminweb.agency;

import com.example.adminweb.api.NodeApiClient;
import com.example.adminweb.web.ApiResult;
import com.example.adminweb.web.Sessions;
import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * B 端秒杀活动页的 BFF。
 *
 * <p>面板只读场次与状态，写操作一次提交名额/价格/时间窗/开关/每人限购；
 * 真正的限购与库存扣减在 Node 的 Redis Lua 里，Java 不复制业务规则。
 */
@RestController
public class AgencySeckillController {

    private final NodeApiClient node;

    public AgencySeckillController(NodeApiClient node) {
        this.node = node;
    }

    public record SeckillUpdate(
            Integer seckillTotalSeats,
            BigDecimal seckillPriceRmb,
            String seckillStartAt,
            String seckillEndAt,
            Boolean seckillEnabled,
            Integer seckillPerUserLimit,
            String seckillTitle
    ) {
    }

    @GetMapping("/api/agency/seckill/sessions")
    public ApiResult<JsonNode> list(@RequestParam(required = false) String routeId,
                                    @RequestParam(required = false) String date,
                                    @RequestParam(required = false) String status,
                                    HttpServletRequest request) {
        Map<String, Object> params = AgencySupport.params();
        params.put("route_id", routeId);
        params.put("date", date);
        params.put("status", status);
        return ApiResult.ok(node.get("/v1/admin/seckill/sessions" + AgencySupport.query(params),
                Sessions.requireToken(request)));
    }

    @PutMapping("/api/agency/seckill/sessions/{routeId}/{date}")
    public ApiResult<JsonNode> update(@PathVariable String routeId,
                                      @PathVariable String date,
                                      @RequestBody SeckillUpdate body,
                                      HttpServletRequest request) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("seckill_total_seats", body.seckillTotalSeats());
        payload.put("seckill_price_rmb", AgencySupport.money(body.seckillPriceRmb()));
        payload.put("seckill_start_at", body.seckillStartAt());
        payload.put("seckill_end_at", body.seckillEndAt());
        payload.put("seckill_enabled", body.seckillEnabled());
        payload.put("seckill_per_user_limit", body.seckillPerUserLimit());
        payload.put("seckill_title", body.seckillTitle());
        return ApiResult.ok(node.put("/v1/admin/seckill/sessions/" + routeId + "/" + date,
                payload, Sessions.requireToken(request)));
    }
}
