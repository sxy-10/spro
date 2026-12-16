package com.example.adminweb.orm.mapper;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import com.example.adminweb.orm.entity.SysRole;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

import java.util.List;

/**
 * 角色查询。用户与角色是多对多，联表走 sys_user_role。
 *
 * @author admin-web
 */
@SuppressWarnings("PMD.AbstractMethodOrInterfaceMethodMustUseJavadocRule")
public interface SysRoleMapper extends BaseMapper<SysRole> {

    /** 某用户持有的角色（逻辑外键 user_id / role_id） */
    @Select("""
            SELECT r.* FROM sys_role r
            JOIN sys_user_role ur ON ur.role_id = r.id
            WHERE ur.user_id = #{userId}
            ORDER BY r.id
            """)
    List<SysRole> selectByUserId(@Param("userId") Long userId);

    /** 启用的角色，下拉框用 */
    @Select("SELECT * FROM sys_role WHERE status = 'ENABLED' ORDER BY id")
    List<SysRole> selectEnabled();
}
