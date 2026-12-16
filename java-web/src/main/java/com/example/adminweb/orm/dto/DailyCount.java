package com.example.adminweb.orm.dto;

import lombok.Data;

import java.math.BigDecimal;

/**
 * 按天聚合结果。审计日志趋势与订单金额趋势共用。
 *
 * @author admin-web
 */
@Data
public class DailyCount {

    /** 日期，格式 yyyy-MM-dd，由 SQL 的 DATE_FORMAT 产出 */
    private String day;

    /** 条数或笔数 */
    private Long cnt;

    /** 金额合计（仅订单趋势使用，其余场景为 null） */
    private BigDecimal amount;
}
