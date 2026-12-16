package com.example.adminweb.orm.dto;

import lombok.Data;

/**
 * 状态维度计数，用于订单/用户/产品的分组统计。
 *
 * @author admin-web
 */
@Data
public class StatusCount {

    /** 状态值，如 PAID / ACTIVE */
    private String status;

    /** 该状态下的行数 */
    private Long cnt;
}
