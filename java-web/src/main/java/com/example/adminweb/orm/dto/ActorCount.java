package com.example.adminweb.orm.dto;

import lombok.Data;

/**
 * 操作人维度计数，审计日志「谁动得最多」用它。
 *
 * @author admin-web
 */
@Data
public class ActorCount {

    private Long actorId;

    /** 昵称，来自 sys_user 左连接；用户已删除时为「已注销」 */
    private String actorName;

    private Long cnt;
}
