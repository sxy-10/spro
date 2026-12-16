package com.example.adminweb.orm.web;

import com.baomidou.mybatisplus.core.metadata.IPage;
import com.example.adminweb.aspect.RequirePermission;
import com.example.adminweb.orm.dto.ActorCount;
import com.example.adminweb.orm.dto.DailyCount;
import com.example.adminweb.orm.dto.ProductRank;
import com.example.adminweb.orm.dto.StatusCount;
import com.example.adminweb.orm.entity.SysAuditLog;
import com.example.adminweb.security.DecryptField;
import com.example.adminweb.orm.service.OpsQueryService;
import com.example.adminweb.web.ApiResult;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Map;

/**
 * ORM 查询接口。统一挂在 /api/orm 下，走既有会话鉴权（SecurityConfig 的
 * anyRequest().authenticated()），不额外开白名单。
 *
 * @author admin-web
 */
@RestController
@RequestMapping("/api/orm")
@RequiredArgsConstructor
@RequirePermission("analytics:platform:query")
public class OrmQueryController {

    private final OpsQueryService opsQueryService;

    public record OrderContact(long orderId, @DecryptField String contactPhone) {}

    /** 为平台运营人员返回指定订单的脱敏联系方式。 */
    @GetMapping("/orders/{orderId}/contact")
    public ApiResult<OrderContact> orderContact(@PathVariable long orderId) {
        var order = opsQueryService.orderContact(orderId);
        if (order == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "订单不存在");
        }
        return ApiResult.ok(new OrderContact(order.getId(), order.getContactPhone()));
    }

    /**
     * 平台总览聚合。
     *
     * @return 用户/订单/产品/权限的聚合块
     */
    @GetMapping("/overview")
    public ApiResult<Map<String, Object>> overview() {
        return ApiResult.ok(opsQueryService.overview());
    }

    /**
     * 用户状态与角色分布。
     *
     * @return 两维计数
     */
    @GetMapping("/users/stats")
    public ApiResult<Map<String, List<StatusCount>>> userStats() {
        return ApiResult.ok(opsQueryService.userStats());
    }

    /**
     * 注册趋势。
     *
     * @param days 回溯天数，默认 7
     * @return 按天计数
     */
    @GetMapping("/users/trend")
    public ApiResult<List<DailyCount>> userTrend(@RequestParam(defaultValue = "7") int days) {
        return ApiResult.ok(opsQueryService.userTrend(days));
    }

    /**
     * 订单构成与交易额。
     *
     * @return 聚合结果
     */
    @GetMapping("/orders/stats")
    public ApiResult<Map<String, Object>> orderStats() {
        return ApiResult.ok(opsQueryService.orderStats());
    }

    /**
     * 订单趋势。
     *
     * @param days 回溯天数，默认 7
     * @return 按天笔数与金额
     */
    @GetMapping("/orders/trend")
    public ApiResult<List<DailyCount>> orderTrend(@RequestParam(defaultValue = "7") int days) {
        return ApiResult.ok(opsQueryService.orderTrend(days));
    }

    /**
     * 审计日志趋势。
     *
     * @param days 回溯天数，默认 7
     * @return 按天条数
     */
    @GetMapping("/audit/trend")
    public ApiResult<List<DailyCount>> auditTrend(@RequestParam(defaultValue = "7") int days) {
        return ApiResult.ok(opsQueryService.auditTrend(days));
    }

    /**
     * 审计日志分页检索。
     *
     * @param page   页码
     * @param size   每页条数
     * @param kw     关键字
     * @param result 结果过滤
     * @return 分页对象
     */
    @GetMapping("/audit/page")
    public ApiResult<IPage<SysAuditLog>> auditPage(@RequestParam(defaultValue = "1") long page,
                                                   @RequestParam(defaultValue = "20") long size,
                                                   @RequestParam(required = false) String kw,
                                                   @RequestParam(required = false) String result) {
        return ApiResult.ok(opsQueryService.auditPage(page, size, kw, result));
    }

    /**
     * 操作人排行。
     *
     * @param limit 取前 N
     * @return 排行
     */
    @GetMapping("/audit/top-actors")
    public ApiResult<List<ActorCount>> topActors(@RequestParam(defaultValue = "10") int limit) {
        return ApiResult.ok(opsQueryService.topActors(limit));
    }

    /**
     * 产品下单榜。
     *
     * @param n 取前 N
     * @return 排行
     */
    @GetMapping("/products/top")
    public ApiResult<List<ProductRank>> productTop(@RequestParam(defaultValue = "10") int n) {
        return ApiResult.ok(opsQueryService.productTop(n));
    }
}
