package com.example.adminweb.orm.service;

import com.baomidou.mybatisplus.core.metadata.IPage;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.example.adminweb.orm.dto.ActorCount;
import com.example.adminweb.orm.dto.DailyCount;
import com.example.adminweb.orm.dto.ProductRank;
import com.example.adminweb.orm.dto.StatusCount;
import com.example.adminweb.orm.entity.SysAuditLog;
import com.example.adminweb.orm.entity.TourOrder;
import com.example.adminweb.orm.mapper.SysAuditLogMapper;
import com.example.adminweb.orm.mapper.SysPermissionMapper;
import com.example.adminweb.orm.mapper.SysUserMapper;
import com.example.adminweb.orm.mapper.TourOrderMapper;
import com.example.adminweb.orm.mapper.TravelProductMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 运营视图的查询编排。所有数据来自 ORM 层直连 MySQL，不经 Node 转发。
 *
 * <p>这些口径原先分散在 Node 的多个 /v1 接口里，大屏每刷新一次要发 6~10 次
 * 跨进程请求；收敛到本类后，一次页面加载对应一次 SQL 批查询。
 *
 * @author admin-web
 */
@Service
@RequiredArgsConstructor
public class OpsQueryService {

    private final SysUserMapper sysUserMapper;

    private final TourOrderMapper tourOrderMapper;

    private final TravelProductMapper travelProductMapper;

    private final SysAuditLogMapper sysAuditLogMapper;

    private final SysPermissionMapper sysPermissionMapper;

    public TourOrder orderContact(long orderId) {
        return tourOrderMapper.selectContact(orderId);
    }

    /**
     * 平台总览：一次返回大屏需要的全部聚合块。
     *
     * @return 各聚合块，键为 snake_case，直接给前端消费
     */
    public Map<String, Object> overview() {
        Map<String, Object> result = new LinkedHashMap<>(16);
        result.put("user_by_status", sysUserMapper.countByStatus());
        result.put("user_by_role", sysUserMapper.countByRole());
        result.put("order_by_status", tourOrderMapper.countByStatus());
        result.put("order_by_source", tourOrderMapper.countBySource());
        result.put("gmv", tourOrderMapper.sumPaidAmount());
        result.put("product_audit", travelProductMapper.countByAuditStatus());
        result.put("permission_enabled", sysPermissionMapper.countEnabled());
        result.put("recent_orders", tourOrderMapper.selectRecent(5));
        return result;
    }

    /**
     * 用户状态与角色分布。
     *
     * @return 两个维度的计数
     */
    public Map<String, List<StatusCount>> userStats() {
        Map<String, List<StatusCount>> result = new LinkedHashMap<>(4);
        result.put("by_status", sysUserMapper.countByStatus());
        result.put("by_role", sysUserMapper.countByRole());
        return result;
    }

    /**
     * 注册趋势。
     *
     * @param days 回溯天数
     * @return 按天计数
     */
    public List<DailyCount> userTrend(int days) {
        return sysUserMapper.countDailyNew(clampDays(days));
    }

    /**
     * 订单状态、来源构成与交易额。
     *
     * @return 聚合结果
     */
    public Map<String, Object> orderStats() {
        Map<String, Object> result = new LinkedHashMap<>(8);
        result.put("by_status", tourOrderMapper.countByStatus());
        result.put("by_source", tourOrderMapper.countBySource());
        BigDecimal gmv = tourOrderMapper.sumPaidAmount();
        result.put("gmv", gmv);
        return result;
    }

    /**
     * 订单趋势。
     *
     * @param days 回溯天数
     * @return 按天笔数与金额
     */
    public List<DailyCount> orderTrend(int days) {
        return tourOrderMapper.dailyTrend(clampDays(days));
    }

    /**
     * 审计日志趋势。
     *
     * @param days 回溯天数
     * @return 按天条数
     */
    public List<DailyCount> auditTrend(int days) {
        return sysAuditLogMapper.countDaily(clampDays(days));
    }

    /**
     * 审计日志分页检索。
     *
     * @param page   页码，从 1 开始
     * @param size   每页条数
     * @param kw     关键字，命中动作/路径/资源号
     * @param result 结果过滤，SUCCESS / FAILURE
     * @return 分页结果
     */
    public IPage<SysAuditLog> auditPage(long page, long size, String kw, String result) {
        long safePage = Math.max(page, 1L);
        long safeSize = Math.min(Math.max(size, 1L), 100L);
        return sysAuditLogMapper.selectPageByKeyword(new Page<>(safePage, safeSize), kw, result);
    }

    /**
     * 操作人排行。
     *
     * @param limit 取前 N 名
     * @return 排行
     */
    public List<ActorCount> topActors(int limit) {
        return sysAuditLogMapper.topActors(clampLimit(limit));
    }

    /**
     * 产品下单榜。
     *
     * @param n 取前 N 名
     * @return 排行
     */
    public List<ProductRank> productTop(int n) {
        return travelProductMapper.topByOrderCount(clampLimit(n));
    }

    /**
     * 天数兜底：前端传 0 或负数时按默认 7 天，上限 365 天。
     *
     * @param days 原始天数
     * @return 修正后的天数
     */
    private int clampDays(int days) {
        if (days <= 0) {
            return 7;
        }
        return Math.min(days, 365);
    }

    /**
     * Top N 兜底：上限 50，防止一次拉全表。
     *
     * @param n 原始 N
     * @return 修正后的 N
     */
    private int clampLimit(int n) {
        if (n <= 0) {
            return 10;
        }
        return Math.min(n, 50);
    }
}
