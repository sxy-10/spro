package com.example.adminweb.orm.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.example.adminweb.orm.entity.SysPermission;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;

/**
 * 权限点查询。三级关联：用户 → 角色 → 权限，全部靠逻辑外键串起。
 *
 * @author admin-web
 */
@SuppressWarnings("PMD.AbstractMethodOrInterfaceMethodMustUseJavadocRule")
public interface SysPermissionMapper extends BaseMapper<SysPermission> {

    /** 某用户最终生效的权限码集合（去重），与 Node 侧下发口径一致 */
    @Select("""
            SELECT DISTINCT p.code FROM sys_permission p
            JOIN sys_role_permission rp ON rp.permission_id = p.id
            JOIN sys_user_role ur ON ur.role_id = rp.role_id
            WHERE ur.user_id = #{userId} AND p.status = 'ENABLED'
            ORDER BY p.code
            """)
    List<String> selectCodesByUserId(@Param("userId") Long userId);

    /** 菜单项（侧栏渲染用），按 sort 排序 */
    @Select("""
            SELECT * FROM sys_permission
            WHERE resource_type = 'MENU' AND status = 'ENABLED'
            ORDER BY sort, id
            """)
    List<SysPermission> selectMenus();

    /** 权限点总数与启用数，巡检页展示 */
    @Select("SELECT COUNT(*) FROM sys_permission WHERE status = 'ENABLED'")
    long countEnabled();
}
