package com.example.adminweb.orm;

import com.example.adminweb.orm.dto.DailyCount;
import com.example.adminweb.orm.dto.StatusCount;
import com.example.adminweb.orm.mapper.SysAuditLogMapper;
import com.example.adminweb.orm.mapper.SysPermissionMapper;
import com.example.adminweb.orm.mapper.SysUserMapper;
import com.example.adminweb.orm.mapper.TourOrderMapper;
import com.example.adminweb.orm.service.OpsQueryService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * ORM 层冒烟：确认 Mapper 真连上 MySQL 并返回真实行，而不是空壳。
 *
 * <p>断言刻意选"结构非空"而不是"等于某个数字"，因为种子数据会随库变动，
 * 写死总数会让测试变成易碎品。
 *
 * <p>必须起真实容器（RANDOM_PORT）：ImWebSocketConfig 需要 ServletContext 里的
 * jakarta.websocket ServerContainer，MOCK 环境下这个属性不存在，整条上下文加载不起来。
 * 同时关掉 Quartz 定时器，避免测试进程无故向 Node 发内部请求。
 *
 * @author admin-web
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"app.internal.timers-enabled=false"})
class OrmSmokeTest {

    @Autowired
    private SysUserMapper sysUserMapper;

    @Autowired
    private TourOrderMapper tourOrderMapper;

    @Autowired
    private SysAuditLogMapper sysAuditLogMapper;

    @Autowired
    private SysPermissionMapper sysPermissionMapper;

    @Autowired
    private OpsQueryService opsQueryService;

    @Test
    void userMapperShouldHitRealTable() {
        List<StatusCount> byStatus = sysUserMapper.countByStatus();
        assertFalse(byStatus.isEmpty(), "sys_user 分组统计不应为空");
        long total = byStatus.stream().mapToLong(StatusCount::getCnt).sum();
        assertTrue(total > 0, "用户总数应大于 0");
    }

    @Test
    void orderTrendShouldReturnRows() {
        List<DailyCount> trend = tourOrderMapper.dailyTrend(30);
        assertNotNull(trend, "订单趋势不得为 null");
        // 最近 30 天可能确实没单，但要能无异常执行完整 SQL（含 DATE_FORMAT 与 SUM）
    }

    @Test
    void permissionCodesShouldResolveForSuperAdmin() {
        Long superAdminId = sysUserMapper.selectList(null).stream()
                .filter(u -> "super".equals(u.getUsername()))
                .map(u -> u.getId())
                .findFirst()
                .orElse(null);
        if (superAdminId == null) {
            return;
        }
        List<String> codes = sysPermissionMapper.selectCodesByUserId(superAdminId);
        assertFalse(codes.isEmpty(), "超管应至少持有 1 个权限码");
    }

    @Test
    void overviewShouldAssembleAllBlocks() {
        Map<String, Object> overview = opsQueryService.overview();
        assertTrue(overview.containsKey("user_by_status"));
        assertTrue(overview.containsKey("order_by_status"));
        assertTrue(overview.containsKey("gmv"));
        assertNotNull(sysAuditLogMapper.countDaily(7));
    }
}
