package com.example.adminweb.orm.dto;

import lombok.Data;

import java.math.BigDecimal;

/**
 * 产品排行：下单量与转化率。
 *
 * @author admin-web
 */
@Data
public class ProductRank {

    private Long id;

    private String title;

    private Integer orderCount;

    private BigDecimal conversionRate;
}
