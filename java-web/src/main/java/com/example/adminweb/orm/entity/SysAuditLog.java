package com.example.adminweb.orm.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

/**
 * 审计日志（sys_audit_log）。棒2 的 ORM 层主要读方之一：
 * 平台端「日志中心」按操作人、动作、时间检索，全部落在这里。
 *
 * @author admin-web
 */
@Data
@TableName("sys_audit_log")
public class SysAuditLog {

    @TableId(type = IdType.AUTO)
    private Long id;

    /** 操作人 sys_user.id，逻辑外键（不做物理 FK，见表设计规范文档） */
    @TableField("actor_id")
    private Long actorId;

    /** 动作码，如 ORDER_REFUND_APPROVE */
    private String action;

    @TableField("resource_type")
    private String resourceType;

    @TableField("resource_id")
    private String resourceId;

    @TableField("request_method")
    private String requestMethod;

    @TableField("request_path")
    private String requestPath;

    /** 变更前快照，MySQL JSON 列；ORM 侧按字符串透传，不在这里做二次解析 */
    @TableField("before_data")
    private String beforeData;

    @TableField("after_data")
    private String afterData;

    /** 全链路追踪号，与 Node / Java 两侧日志串联用 */
    @TableField("trace_id")
    private String traceId;

    @TableField("created_at")
    private LocalDateTime createdAt;

    @TableField("client_ip")
    private String clientIp;

    private String ua;

    /** SUCCESS / FAILURE */
    private String result;
}
