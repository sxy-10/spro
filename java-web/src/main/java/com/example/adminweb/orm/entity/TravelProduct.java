package com.example.adminweb.orm.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.math.BigDecimal;
import java.time.LocalDateTime;

/** 旅游产品（travel_product）。平台端审核与转化率排行都以它为读方。 *
 * @author admin-web
 */
@Data
@TableName("travel_product")
public class TravelProduct {

    @TableId(type = IdType.AUTO)
    private Long id;

    @TableField("product_no")
    private String productNo;

    /** 所属旅行社 travel_agency.id，逻辑外键 */
    @TableField("agency_id")
    private Long agencyId;

    private String title;

    private String destination;

    @TableField("default_days")
    private Integer defaultDays;

    @TableField("style_tag")
    private String styleTag;

    @TableField("base_price_rmb")
    private BigDecimal basePriceRmb;

    @TableField("cover_image_url")
    private String coverImageUrl;

    /** DRAFT / ON_SALE / OFF_SALE */
    private String status;

    @TableField("is_active")
    private Boolean isActive;

    @TableField("visitor_count")
    private Integer visitorCount;

    @TableField("plans_generated_count")
    private Integer plansGeneratedCount;

    @TableField("order_count")
    private Integer orderCount;

    /** 下单转化率，0~1 的小数，产物侧已算好，这里不做二次计算 */
    @TableField("conversion_rate")
    private BigDecimal conversionRate;

    /** NONE / PENDING / APPROVED / REJECTED */
    @TableField("audit_status")
    private String auditStatus;

    @TableField("audit_remark")
    private String auditRemark;

    @TableField("created_at")
    private LocalDateTime createdAt;

    @TableField("updated_at")
    private LocalDateTime updatedAt;
}
