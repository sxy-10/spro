package com.example.adminweb.orm.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/** 权限点（sys_permission）。菜单与按钮同表，靠 resource_type 区分。 *
 * @author admin-web
 */
@Data
@TableName("sys_permission")
public class SysPermission {

    @TableId(type = IdType.AUTO)
    private Long id;

    /** 父权限，逻辑外键自关联；0 表示顶层 */
    @TableField("parent_id")
    private Long parentId;

    private String name;

    /** 权限码，如 system:permission:query；前端与后端共用同一串 */
    private String code;

    /** MENU / BUTTON */
    @TableField("resource_type")
    private String resourceType;

    /** 路由路径，MENU 才有 */
    private String path;

    private String icon;

    private Integer sort;

    /** ENABLED / DISABLED */
    private String status;

    @TableField("created_at")
    private LocalDateTime createdAt;

    @TableField("updated_at")
    private LocalDateTime updatedAt;
}
