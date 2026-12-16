package com.example.adminweb.orm.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.baomidou.mybatisplus.core.metadata.IPage;
import com.example.adminweb.orm.dto.ActorCount;
import com.example.adminweb.orm.dto.DailyCount;
import com.example.adminweb.orm.entity.SysAuditLog;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;

/**
 * 审计日志查询。平台端「日志中心」的检索与趋势都走这里。
 *
 * @author admin-web
 */
@SuppressWarnings("PMD.AbstractMethodOrInterfaceMethodMustUseJavadocRule")
public interface SysAuditLogMapper extends BaseMapper<SysAuditLog> {

    /** 近 N 天日志量趋势 */
    @Select("""
            SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS day, COUNT(*) AS cnt
            FROM sys_audit_log
            WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL #{days} DAY)
            GROUP BY day
            ORDER BY day
            """)
    List<DailyCount> countDaily(@Param("days") int days);

    /** 操作人排行：审计里"谁改动最多" */
    @Select("""
            SELECT a.actor_id AS actorId, COALESCE(u.nickname, '已注销') AS actorName, COUNT(*) AS cnt
            FROM sys_audit_log a
            LEFT JOIN sys_user u ON u.id = a.actor_id
            GROUP BY a.actor_id, u.nickname
            ORDER BY cnt DESC
            LIMIT #{limit}
            """)
    List<ActorCount> topActors(@Param("limit") int limit);

    /**
     * 关键字分页检索。分页由 MyBatis-Plus 的分页插件在 SQL 外层拼 LIMIT，
     * 这里不手写 offset —— 手写 offset 在跨方言和 count 优化上都会踩坑。
     */
    @Select("""
            <script>
            SELECT * FROM sys_audit_log
            <where>
              <if test="kw != null and kw != ''">
                AND (action LIKE CONCAT('%', #{kw}, '%')
                  OR request_path LIKE CONCAT('%', #{kw}, '%')
                  OR resource_id LIKE CONCAT('%', #{kw}, '%'))
              </if>
              <if test="result != null and result != ''">
                AND result = #{result}
              </if>
            </where>
            ORDER BY id DESC
            </script>
            """)
    IPage<SysAuditLog> selectPageByKeyword(IPage<SysAuditLog> page,
                                           @Param("kw") String kw,
                                           @Param("result") String result);
}
