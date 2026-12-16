package com.example.adminweb.orm.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import com.fasterxml.jackson.annotation.JsonIgnore;
import com.example.adminweb.security.DecryptField;
import lombok.Data;
import lombok.ToString;

import java.time.LocalDateTime;

/**
 * 平台用户（sys_user）。字段名刻意与列名保持 camelCase ↔ snake_case 的可逆映射，
 * 不在实体上堆 @TableField 注解 —— 口径统一由 map-underscore-to-camel-case 负责。
 *
 * @author admin-web
 */
@Data
@TableName("sys_user")
public class SysUser {

    @TableId(type = IdType.AUTO)
    private Long id;

    /** 所属机构（travel_agency.id），逻辑外键；0 或 null 表示平台自身 */
    @TableField("agency_id")
    private Long agencyId;

    private String username;

    /** 口令摘要只用于校验，任何接口都不得回显 */
    @JsonIgnore
    @TableField("password_hash")
    private String passwordHash;

    private String nickname;

    @DecryptField
    @ToString.Exclude
    private String phone;

    @TableField("avatar_url")
    private String avatarUrl;

    /** 枚举列，取值 TOURIST / ADMIN；ORM 侧保留字符串，避免枚举增删时要改实体 */
    private String role;

    @TableField("default_departure_city")
    private String defaultDepartureCity;

    /** 枚举列，取值 ACTIVE / DISABLED */
    private String status;

    @TableField("last_login_at")
    private LocalDateTime lastLoginAt;

    @TableField("created_at")
    private LocalDateTime createdAt;

    @TableField("updated_at")
    private LocalDateTime updatedAt;
}
