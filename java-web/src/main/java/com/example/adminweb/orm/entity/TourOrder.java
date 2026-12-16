package com.example.adminweb.orm.entity;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableField;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import com.example.adminweb.security.DecryptField;
import lombok.Data;
import lombok.ToString;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;

/**
 * 订单（tour_order）。只在 ORM 层做读与统计；状态流转（含退款审批、超时关单）
 * 仍由 Node 与 Quartz 定时任务驱动，BFF 不直接改状态。
 *
 * @author admin-web
 */
@Data
@TableName("tour_order")
public class TourOrder {

    @TableId(type = IdType.AUTO)
    private Long id;

    @TableField("order_no")
    private String orderNo;

    /** 下单用户 sys_user.id，逻辑外键 */
    @TableField("user_id")
    private Long userId;

    /** 产品 travel_product.id，逻辑外键 */
    @TableField("product_id")
    private Long productId;

    @TableField("traveler_count")
    private Integer travelerCount;

    @TableField("total_amount")
    private BigDecimal totalAmount;

    /** NORMAL / SECKILL */
    @TableField("order_source")
    private String orderSource;

    @TableField("unit_price_rmb")
    private BigDecimal unitPriceRmb;

    /** PENDING/PAID/REFUNDING/CONFIRMED/CANCELLED/COMPLETED/REFUNDED */
    private String status;

    @TableField("contact_name")
    private String contactName;

    @TableField("contact_phone")
    @DecryptField
    @ToString.Exclude
    private String contactPhone;

    @TableField("created_at")
    private LocalDateTime createdAt;

    @TableField("paid_at")
    private LocalDateTime paidAt;

    @TableField("cancelled_at")
    private LocalDateTime cancelledAt;

    @TableField("expires_at")
    private LocalDateTime expiresAt;

    @TableField("travel_date")
    private LocalDate travelDate;

    @TableField("confirmed_at")
    private LocalDateTime confirmedAt;

    @TableField("refunded_at")
    private LocalDateTime refundedAt;

    @TableField("refund_reason")
    private String refundReason;

    @TableField("settlement_id")
    private Long settlementId;
}
