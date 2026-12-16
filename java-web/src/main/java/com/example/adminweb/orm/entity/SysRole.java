package com.example.adminweb.orm.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/** 角色（sys_role）。与用户是多对多，关联表 sys_user_role。 *
 * @author admin-web
 */
@Data
@TableName("sys_role")
public class SysRole {

    @TableId(type = IdType.AUTO)
    private Long id;

    private String name;

    /** 角色码，平台端权限判断用（如 SUPER_ADMIN / AGENCY_ADMIN） */
    private String code;

    private String description;

    /** ENABLED / DISABLED */
    private String status;

    @TableField("created_at")
    private LocalDateTime createdAt;

    @TableField("updated_at")
    private LocalDateTime updatedAt;
}
