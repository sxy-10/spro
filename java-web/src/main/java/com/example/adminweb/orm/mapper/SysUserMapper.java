package com.example.adminweb.orm.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.example.adminweb.orm.dto.DailyCount;
import com.example.adminweb.orm.dto.StatusCount;
import com.example.adminweb.orm.entity.SysUser;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;

/**
 * 用户查询。BaseMapper 提供按主键/条件 CRUD，聚合与联表才写 SQL。
 *
 * @author admin-web
 */
@SuppressWarnings("PMD.AbstractMethodOrInterfaceMethodMustUseJavadocRule")
public interface SysUserMapper extends BaseMapper<SysUser> {

    /** 按启用状态分组计数，替代原先"拉全表在前端 reduce"的写法 */
    @Select("SELECT status, COUNT(*) AS cnt FROM sys_user GROUP BY status")
    List<StatusCount> countByStatus();

    /** 按角色分组计数 */
    @Select("SELECT role AS status, COUNT(*) AS cnt FROM sys_user GROUP BY role")
    List<StatusCount> countByRole();

    /** 近 N 天新增用户，注册趋势用 */
    @Select("""
            SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS day, COUNT(*) AS cnt
            FROM sys_user
            WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL #{days} DAY)
            GROUP BY day
            ORDER BY day
            """)
    List<DailyCount> countDailyNew(@Param("days") int days);

    /** 某机构下的账号（逻辑外键 agency_id → travel_agency.id） */
    @Select("SELECT * FROM sys_user WHERE agency_id = #{agencyId} ORDER BY id")
    List<SysUser> selectByAgency(@Param("agencyId") Long agencyId);
}
